//! Drill progress (#327): every answer of the drill, on the desktop or the
//! phone, kept as an event — a card's key, when, and what happened — and
//! each card's schedule worked out from its events. The events only ever
//! grow, so devices that drilled apart merge by adding theirs: a card is
//! replayed from its events in time order, whatever order they arrived in.
//! The schedule is the trainer's (`review` and `introduce` in
//! chess-client/src/trainer/drill.ts) — kept the same here, tested against
//! the same cases.
//!
//! A card is one of one's own moves: the position's hash (as the practice
//! package has it, 16 hex digits) and the move in UCI, `"<hash>:<uci>"` — the
//! same card in every chapter and book that has the move there.
//!
//! Also here: the moves the drill asks, by chapter (each chapter's main
//! moves of one's own, as the drill takes them); what is due today; and the
//! positions where one's active books disagree on one's move.

use std::collections::{BTreeMap, HashMap, HashSet};

use anyhow::{bail, Result};
use duckdb::Connection;
use serde::{Deserialize, Serialize};

/// Days to the next review, by box (`INTERVAL_DAYS` in the trainer).
pub const INTERVAL_DAYS: [i64; 7] = [0, 1, 3, 7, 14, 30, 60];
/// Misses after learning (a miss with the card at box 1 or more) that put a
/// move in the backlog of difficult moves — counted since it was learnt.
pub const HARD_LAPSES: i64 = 3;
/// A move cleared from the backlog keeps this many of its lapses: two more
/// misses put it back.
pub const CLEARED_LAPSES: i64 = HARD_LAPSES - 2;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A card's schedule, as the trainer has it. Times in ms since the epoch.
/// `lapses`: misses after learning; `hard`: a difficult move, in the
/// backlog — looked at and tested first in the Study, whether due or not,
/// until cleared; `since`: when it went in (0: not in it).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Card {
    #[serde(rename = "box")]
    pub level: i64,
    pub due: i64,
    pub right: i64,
    pub wrong: i64,
    pub last: i64,
    #[serde(default)]
    pub lapses: i64,
    #[serde(default)]
    pub hard: bool,
    #[serde(default)]
    pub since: i64,
}

/// What happened to a card.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// A new move shown for the first time: due again at once.
    Shown,
    Right,
    Wrong,
    /// A difficult move looked at, then right at the first answer of its
    /// test: out of the backlog, learnt again (box 1).
    Cleared,
    /// A card brought from before the server kept events: its schedule as
    /// it stood (`card`).
    Import,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self { Kind::Shown => "shown", Kind::Right => "right", Kind::Wrong => "wrong", Kind::Cleared => "cleared", Kind::Import => "import" }
    }
    fn parse(s: &str) -> Option<Kind> {
        Some(match s { "shown" => Kind::Shown, "right" => Kind::Right, "wrong" => Kind::Wrong, "cleared" => Kind::Cleared, "import" => Kind::Import, _ => return None })
    }
}

/// One event, as a device sends it. `id` is the device's own, unique: an
/// event sent twice counts once.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    pub card: String,
    pub at: i64,
    pub kind: Kind,
    #[serde(default)]
    pub device: Option<String>,
    /// A miss: the move played instead, in SAN.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub played: Option<String>,
    /// For an import: the card as it stood.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Card>,
}

/// A card after an answer (`review` in the trainer). A right answer to a
/// card not yet due — met on the way to one that is — keeps its schedule; a
/// wrong one always sends it back. A miss after learning (at box 1 or more)
/// is a lapse; the third puts the move in the backlog of difficult moves,
/// where it stays, whatever its answers, until cleared (`clear`).
pub fn review(card: Option<Card>, correct: bool, now: i64) -> Card {
    let c = card.unwrap_or(Card { due: now, last: now, ..Card::default() });
    if !correct {
        let lapses = if c.level >= 1 { c.lapses + 1 } else { c.lapses };
        let hard = c.hard || lapses >= HARD_LAPSES;
        let since = if hard && !c.hard { now } else { c.since };
        return Card { level: 0, due: now, wrong: c.wrong + 1, last: now, lapses, hard, since, ..c };
    }
    if card.is_some_and(|k| k.due > now) { return Card { right: c.right + 1, last: now, ..c }; }
    let up = if card.is_some() { c.level } else { 0 } + 1;
    let level = up.min(INTERVAL_DAYS.len() as i64 - 1);
    Card { level, due: now + INTERVAL_DAYS[level as usize] * DAY_MS, right: c.right + 1, last: now, ..c }
}

/// A difficult move cleared (`clear` in the trainer): learnt again — box 1,
/// due tomorrow — with `CLEARED_LAPSES` lapses kept. A move not in the
/// backlog (cleared already, on another device): a right answer.
pub fn clear(card: Option<Card>, now: i64) -> Card {
    match card {
        Some(c) if c.hard => Card { level: 1, due: now + INTERVAL_DAYS[1] * DAY_MS, right: c.right + 1, last: now, lapses: CLEARED_LAPSES, hard: false, since: 0, ..c },
        _ => review(card, true, now),
    }
}

/// A card after an event. A move shown that was met before keeps its card.
pub fn apply(card: Option<Card>, kind: Kind, at: i64, state: Option<Card>) -> Option<Card> {
    match kind {
        Kind::Shown => Some(card.unwrap_or(Card { due: at, last: at, ..Card::default() })),
        Kind::Right => Some(review(card, true, at)),
        Kind::Wrong => Some(review(card, false, at)),
        Kind::Cleared => Some(clear(card, at)),
        Kind::Import => state.or(card),
    }
}

// ── The events and the cards ─────────────────────────────────────────────────

/// Keep events (those already kept, by id, left out), then replay the cards
/// they touch from all their events. Returns those cards as they now stand.
pub fn record(conn: &Connection, events: &[Event]) -> Result<BTreeMap<String, Card>> {
    for e in events {
        if e.id.trim().is_empty() || e.card.trim().is_empty() { bail!("an event needs an id and a card"); }
        if e.kind == Kind::Import && e.state.is_none() { bail!("an import carries the card's state"); }
    }
    let mut touched: Vec<String> = Vec::new();
    for e in events {
        let s = e.state;
        let n = conn.execute(
            "INSERT INTO drill_events (id, card, at_ms, kind, device, played, box, due, right_n, wrong_n, last)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
            duckdb::params![e.id, e.card, e.at, e.kind.as_str(), e.device, e.played.as_deref().map(|p| p.chars().take(12).collect::<String>()),
                s.map(|c| c.level), s.map(|c| c.due), s.map(|c| c.right), s.map(|c| c.wrong), s.map(|c| c.last)],
        )?;
        if n > 0 && !touched.contains(&e.card) { touched.push(e.card.clone()); }
    }
    let mut out = BTreeMap::new();
    for key in touched {
        if let Some(card) = replay(conn, &key)? { out.insert(key, card); }
    }
    Ok(out)
}

/// A card worked out again from its events, in time order (ties by id), and
/// kept in `drill_cards`.
fn replay(conn: &Connection, key: &str) -> Result<Option<Card>> {
    let mut st = conn.prepare("SELECT kind, at_ms, box, due, right_n, wrong_n, last FROM drill_events WHERE card = ? ORDER BY at_ms, id")?;
    let rows = st.query_map(duckdb::params![key], |r| {
        let state = match (r.get::<_, Option<i64>>(2)?, r.get::<_, Option<i64>>(3)?, r.get::<_, Option<i64>>(4)?, r.get::<_, Option<i64>>(5)?, r.get::<_, Option<i64>>(6)?) {
            (Some(level), Some(due), Some(right), Some(wrong), Some(last)) => Some(Card { level, due, right, wrong, last, ..Card::default() }),
            _ => None,
        };
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, state))
    })?;
    let mut card: Option<Card> = None;
    for row in rows {
        let (kind, at, state) = row?;
        let Some(kind) = Kind::parse(&kind) else { continue };
        card = apply(card, kind, at, state);
    }
    conn.execute("DELETE FROM drill_cards WHERE card = ?", duckdb::params![key])?;
    if let Some(c) = card { keep_card(conn, key, &c)?; }
    Ok(card)
}

fn keep_card(conn: &Connection, key: &str, c: &Card) -> Result<()> {
    conn.execute(
        "INSERT INTO drill_cards (card, box, due, right_n, wrong_n, last, lapses, hard, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        duckdb::params![key, c.level, c.due, c.right, c.wrong, c.last, c.lapses, c.hard, c.since],
    )?;
    Ok(())
}

/// Every card worked out again from all the events — once, when the rules
/// changed (the difficult moves, #327; their backlog): the cards table made anew.
pub fn rebuild_all(conn: &Connection) -> Result<usize> {
    let mut st = conn.prepare("SELECT card, kind, at_ms, box, due, right_n, wrong_n, last FROM drill_events ORDER BY card, at_ms, id")?;
    let rows = st.query_map([], |r| {
        let state = match (r.get::<_, Option<i64>>(3)?, r.get::<_, Option<i64>>(4)?, r.get::<_, Option<i64>>(5)?, r.get::<_, Option<i64>>(6)?, r.get::<_, Option<i64>>(7)?) {
            (Some(level), Some(due), Some(right), Some(wrong), Some(last)) => Some(Card { level, due, right, wrong, last, ..Card::default() }),
            _ => None,
        };
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, state))
    })?;
    let mut out: BTreeMap<String, Card> = BTreeMap::new();
    let mut at: Option<(String, Option<Card>)> = None;
    for row in rows {
        let (key, kind, t, state) = row?;
        let Some(kind) = Kind::parse(&kind) else { continue };
        if at.as_ref().is_some_and(|(k, _)| *k != key) {
            if let Some((k, Some(c))) = at.take() { out.insert(k, c); }
        }
        let prev = at.take().filter(|(k, _)| *k == key).and_then(|(_, c)| c);
        at = Some((key, apply(prev, kind, t, state)));
    }
    if let Some((k, Some(c))) = at { out.insert(k, c); }
    drop(st);
    conn.execute_batch("DELETE FROM drill_cards")?;
    for (k, c) in &out { keep_card(conn, k, c)?; }
    Ok(out.len())
}

/// Every card.
pub fn cards(conn: &Connection) -> Result<BTreeMap<String, Card>> {
    let mut st = conn.prepare("SELECT card, box, due, right_n, wrong_n, last, lapses, hard, since FROM drill_cards")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, Card {
        level: r.get(1)?, due: r.get(2)?, right: r.get(3)?, wrong: r.get(4)?, last: r.get(5)?, lapses: r.get(6)?, hard: r.get(7)?, since: r.get(8)?,
    })))?;
    let out: BTreeMap<String, Card> = rows.collect::<duckdb::Result<_>>()?;
    Ok(out)
}

/// The moves played instead at a miss, by card: each move and how often —
/// the misses since the trainer kept them.
pub fn played(conn: &Connection) -> Result<BTreeMap<String, BTreeMap<String, i64>>> {
    let mut st = conn.prepare("SELECT card, played, COUNT(*) FROM drill_events WHERE kind = 'wrong' AND played IS NOT NULL GROUP BY card, played")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?;
    let mut out: BTreeMap<String, BTreeMap<String, i64>> = BTreeMap::new();
    for row in rows {
        let (card, san, n) = row?;
        out.entry(card).or_default().insert(san, n);
    }
    Ok(out)
}

/// Cards kept on a device before the server kept them: each brought in as
/// it stood, unless the server already has events for it (those win — they
/// are the history). Returns how many were brought in.
pub fn import(conn: &Connection, cards: &BTreeMap<String, Card>, device: Option<&str>) -> Result<usize> {
    let mut st = conn.prepare("SELECT DISTINCT card FROM drill_events")?;
    let known: HashSet<String> = st.query_map([], |r| r.get::<_, String>(0))?.collect::<duckdb::Result<_>>()?;
    drop(st);
    let events: Vec<Event> = cards.iter().filter(|(k, _)| !known.contains(*k)).map(|(k, c)| Event {
        id: format!("import:{}:{k}", device.unwrap_or("?")), card: k.clone(), at: c.last, kind: Kind::Import,
        device: device.map(str::to_string), played: None, state: Some(*c),
    }).collect();
    let n = events.len();
    record(conn, &events)?;
    Ok(n)
}

/// How many moves were met for the first time since `since` (ms) — the
/// day's new moves, the device saying when its day began. A card brought in
/// by an import is history, not the day's learning.
pub fn new_since(conn: &Connection, since: i64) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM (
             SELECT card FROM drill_events GROUP BY card
             HAVING MIN(at_ms) >= ? AND NOT BOOL_OR(kind = 'import'))",
        duckdb::params![since], |r| r.get(0),
    )?)
}

// ── Settings ─────────────────────────────────────────────────────────────────

/// The drill's settings, one for every device: the share of the games the
/// session's lines take in, whether their rare ends are cut, and the new
/// moves a day (0: no limit) — the trainer's defaults until set.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    pub coverage: f64,
    pub cut: bool,
    pub new_per_day: i64,
}

impl Default for Settings {
    fn default() -> Self { Settings { coverage: 0.8, cut: true, new_per_day: 15 } }
}

pub fn settings(conn: &Connection) -> Result<Settings> {
    let body: Option<String> = conn.query_row("SELECT body FROM drill_settings WHERE id = 1", [], |r| r.get(0)).ok();
    Ok(body.and_then(|b| serde_json::from_str(&b).ok()).unwrap_or_default())
}

pub fn set_settings(conn: &Connection, s: Settings) -> Result<Settings> {
    if !(s.coverage > 0.0 && s.coverage <= 1.0) { bail!("coverage is a share of the games, above 0 and at most 1"); }
    if s.new_per_day < 0 { bail!("new moves a day is 0 (no limit) or more"); }
    conn.execute("DELETE FROM drill_settings WHERE id = 1", [])?;
    conn.execute("INSERT INTO drill_settings (id, body) VALUES (1, ?)", duckdb::params![serde_json::to_string(&s)?])?;
    Ok(s)
}

// ── The moves the drill asks ─────────────────────────────────────────────────

/// One of one's own moves the drill asks in a chapter: its card, the move,
/// and how to get there.
#[derive(Clone, Debug, Serialize)]
pub struct Drilled {
    pub book_id: i64,
    pub chapter_id: i64,
    pub card: String,
    pub san: String,
    pub uci: String,
    /// The position's hash, as in the card.
    pub position: String,
    /// The position as the client names it (`position_key`).
    pub key: String,
    /// The moves to the position, in SAN.
    pub path: Vec<String>,
}

/// A book of the active repertoire, with its active chapters' drilled moves.
pub struct BookMoves {
    pub book: crate::repertoire::Book,
    pub chapters: Vec<(crate::repertoire::ChapterSummary, Vec<Drilled>)>,
}

pub fn card_key(zobrist: i64, uci: &str) -> String { format!("{:016x}:{uci}", zobrist as u64) }

/// The active books and their active chapters (model games left out), each
/// chapter with the moves the drill asks there: its main moves of one's own
/// (`main_moves`), not switched off.
pub fn active_books(conn: &Connection) -> Result<Vec<BookMoves>> {
    let mut st = conn.prepare("SELECT id, pgn FROM repertoire_chapters WHERE active AND NOT COALESCE(model, FALSE)")?;
    let mut pgns: HashMap<i64, String> = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?.collect::<duckdb::Result<_>>()?;
    drop(st);
    let mut out = Vec::new();
    for b in crate::repertoire::list(conn)? {
        if !b.book.active { continue; }
        let mut chapters = Vec::new();
        for c in b.chapters {
            let Some(pgn) = pgns.remove(&c.id) else { continue };
            let moves = drilled_in(b.book.id, c.id, &b.book.color, &pgn).unwrap_or_default();
            chapters.push((c, moves));
        }
        out.push(BookMoves { book: b.book, chapters });
    }
    Ok(out)
}

/// A chapter's drilled moves (one's own main moves, on), with the path to each.
fn drilled_in(book_id: i64, chapter_id: i64, color: &str, pgn: &str) -> Result<Vec<Drilled>> {
    let w = crate::repertoire::walk_with_paths(&crate::repertoire::movetext_of(pgn))?;
    let main = crate::repertoire::main_moves(&w.walk.rows);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (i, r) in w.walk.rows.iter().enumerate() {
        if r.mover != color || !main[i] { continue; }
        let card = card_key(r.zobrist, &r.uci);
        if !seen.insert(card.clone()) { continue; }
        out.push(Drilled {
            book_id, chapter_id, card, san: r.next_move.clone(), uci: r.uci.clone(),
            position: format!("{:016x}", r.zobrist as u64), key: r.key.clone(), path: w.paths[i].clone(),
        });
    }
    Ok(out)
}

// ── Today ────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ChapterToday {
    pub chapter_id: i64,
    pub name: String,
    /// One's moves drilled here whose card is due now (difficult ones apart).
    pub due: usize,
    /// One's moves drilled here never met yet.
    pub fresh: usize,
    pub total: usize,
}

#[derive(Debug, Serialize)]
pub struct BookToday {
    pub book_id: i64,
    pub name: String,
    pub color: String,
    /// Due cards across the book, each counted once (a move in two chapters
    /// is one card), the difficult ones apart.
    pub due: usize,
    /// Difficult cards across the book (each once): the backlog.
    pub hard: usize,
    pub learning_chapter_id: Option<i64>,
    pub chapters: Vec<ChapterToday>,
}

#[derive(Debug, Serialize)]
pub struct Today {
    /// New moves met since the day began.
    pub new_today: i64,
    pub books: Vec<BookToday>,
}

/// What is due `now` in each active book and chapter, and the day's new
/// moves so far (since `since`).
pub fn today(conn: &Connection, now: i64, since: i64) -> Result<Today> {
    let cards = cards(conn)?;
    let mut books = Vec::new();
    for b in active_books(conn)? {
        let mut due_cards = HashSet::new();
        let mut hard_cards = HashSet::new();
        let mut chapters = Vec::new();
        for (c, moves) in &b.chapters {
            let (mut due, mut fresh) = (0, 0);
            for m in moves {
                if cards.get(&m.card).is_some_and(|k| k.hard) { hard_cards.insert(m.card.clone()); }
                match cards.get(&m.card) {
                    // A difficult move is in the backlog, not among those due.
                    Some(k) if k.due <= now && !k.hard => { due += 1; due_cards.insert(m.card.clone()); }
                    Some(_) => {}
                    None => fresh += 1,
                }
            }
            chapters.push(ChapterToday { chapter_id: c.id, name: c.name.clone(), due, fresh, total: moves.len() });
        }
        // A learning chapter that is no longer the book's (moved, deleted) is none.
        let learning = b.book.learning_chapter_id.filter(|id| b.chapters.iter().any(|(c, _)| c.id == *id));
        books.push(BookToday { book_id: b.book.id, name: b.book.name.clone(), color: b.book.color.clone(), due: due_cards.len(), hard: hard_cards.len(), learning_chapter_id: learning, chapters });
    }
    Ok(Today { new_today: new_since(conn, since)?, books })
}

// ── Where one's books disagree ───────────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
pub struct ConflictSource {
    pub book_id: i64,
    pub book: String,
    pub chapter_id: i64,
    pub chapter: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ConflictMove {
    pub san: String,
    pub uci: String,
    pub card: String,
    pub sources: Vec<ConflictSource>,
}

/// A position where one's active chapters of one colour — of one book or of
/// several — have different main moves of one's own.
#[derive(Clone, Debug, Serialize)]
pub struct Conflict {
    pub color: String,
    pub position: String,
    pub key: String,
    /// The moves to the position, as the first chapter met reaches it.
    pub path: Vec<String>,
    pub moves: Vec<ConflictMove>,
}

pub fn conflicts(conn: &Connection) -> Result<Vec<Conflict>> {
    // (colour, position) → the moves there, in the order met (books, chapters, moves in order).
    let mut found: Vec<Conflict> = Vec::new();
    let mut at: HashMap<(String, String), usize> = HashMap::new();
    for b in active_books(conn)? {
        for (c, moves) in &b.chapters {
            for m in moves {
                let source = ConflictSource { book_id: b.book.id, book: b.book.name.clone(), chapter_id: c.id, chapter: c.name.clone() };
                let i = *at.entry((b.book.color.clone(), m.position.clone())).or_insert_with(|| {
                    found.push(Conflict { color: b.book.color.clone(), position: m.position.clone(), key: m.key.clone(), path: m.path.clone(), moves: Vec::new() });
                    found.len() - 1
                });
                let here = &mut found[i].moves;
                match here.iter_mut().find(|x| x.uci == m.uci) {
                    Some(x) => { if !x.sources.iter().any(|s| s.chapter_id == c.id) { x.sources.push(source); } }
                    None => here.push(ConflictMove { san: m.san.clone(), uci: m.uci.clone(), card: m.card.clone(), sources: vec![source] }),
                }
            }
        }
    }
    found.retain(|c| c.moves.len() > 1);
    // The shallowest first: the earlier a choice, the more it matters.
    found.sort_by_key(|c| c.path.len());
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_700_000_000_000;

    fn ev(id: &str, card: &str, at: i64, kind: Kind) -> Event {
        Event { id: id.into(), card: card.into(), at, kind, device: None, played: None, state: None }
    }

    // The trainer's rules (drill.ts `review`, `introduce`).
    #[test]
    fn the_schedule_is_the_trainers() {
        let c = review(None, true, T);
        assert_eq!(c, Card { level: 1, due: T + DAY_MS, right: 1, wrong: 0, last: T, ..Card::default() });
        // Right before due: the schedule kept, the answer counted.
        let early = review(Some(c), true, T + 1000);
        assert_eq!(early, Card { right: 2, last: T + 1000, ..c });
        // Right when due: a box up.
        let on = review(Some(c), true, T + DAY_MS);
        assert_eq!((on.level, on.due), (2, T + DAY_MS + 3 * DAY_MS));
        // Wrong: back to box 0, due at once.
        let miss = review(Some(on), false, T + 2 * DAY_MS);
        assert_eq!(miss, Card { level: 0, due: T + 2 * DAY_MS, right: 2, wrong: 1, last: T + 2 * DAY_MS, lapses: 1, ..Card::default() });
        // The top box stays the top.
        let mut k = Card { level: 6, due: T, right: 9, wrong: 0, last: T, ..Card::default() };
        k = review(Some(k), true, T);
        assert_eq!((k.level, k.due), (6, T + 60 * DAY_MS));
        // Shown: due at once; shown again, kept.
        let s = apply(None, Kind::Shown, T, None).unwrap();
        assert_eq!(s, Card { level: 0, due: T, right: 0, wrong: 0, last: T, ..Card::default() });
        assert_eq!(apply(Some(on), Kind::Shown, T + 5, None), Some(on));
    }

    // The difficult moves (drill.ts, the same cases).
    #[test]
    fn a_move_missed_three_times_after_learning_waits_in_the_backlog_until_cleared() {
        let d = DAY_MS;
        // Learnt: shown, right (box 1, tomorrow).
        let mut c = apply(None, Kind::Shown, T, None).unwrap();
        c = review(Some(c), true, T);
        assert_eq!((c.level, c.lapses, c.hard), (1, 0, false));
        // Missed the next day: a lapse; again in the same session (box 0): not another.
        c = review(Some(c), false, T + d);
        c = review(Some(c), false, T + d + 1);
        assert_eq!((c.level, c.lapses, c.hard), (0, 1, false));
        // Right at once (due): box 1, the normal ladder.
        c = review(Some(c), true, T + d + 2);
        assert_eq!((c.level, c.due), (1, T + d + 2 + d));
        // Missed again the next day: two lapses, not yet difficult.
        c = review(Some(c), false, T + 2 * d);
        assert_eq!((c.lapses, c.hard), (2, false));
        c = review(Some(c), true, T + 2 * d + 1);
        // The third: in the backlog, since then.
        c = review(Some(c), false, T + 3 * d);
        assert_eq!((c.lapses, c.hard, c.since), (3, true, T + 3 * d));
        // Answered in a chapter's drill meanwhile: still in the backlog, since the same time.
        c = review(Some(c), true, T + 3 * d + 1);
        c = review(Some(c), false, T + 5 * d);
        assert_eq!((c.hard, c.since), (true, T + 3 * d));
        // Cleared: box 1, due tomorrow, one lapse kept.
        let t = T + 6 * d;
        c = apply(Some(c), Kind::Cleared, t, None).unwrap();
        assert_eq!((c.level, c.due, c.lapses, c.hard, c.since), (1, t + d, CLEARED_LAPSES, false, 0));
        // Then the normal ladder: 3 days.
        c = review(Some(c), true, t + d);
        assert_eq!(c.due - (t + d), 3 * d);
        // Cleared, one miss: the normal start; a second: difficult again.
        c = review(Some(c), false, t + 4 * d);
        assert_eq!((c.lapses, c.hard), (2, false));
        c = review(Some(c), true, t + 4 * d + 1);
        c = review(Some(c), false, t + 5 * d);
        assert!(c.hard);
        // Cleared on a card not in the backlog (cleared already elsewhere): a right answer.
        let k = review(None, true, T);
        assert_eq!(clear(Some(k), T + d), review(Some(k), true, T + d));
        // A miss while new (box 0) is no lapse.
        let n = review(Some(apply(None, Kind::Shown, T, None).unwrap()), false, T);
        assert_eq!(n.lapses, 0);
    }

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        conn
    }

    #[test]
    fn events_merge_in_time_order_whatever_order_they_arrive_in() {
        let conn = db();
        // The desktop drills on day 1 and 3; the phone's day-2 answer arrives last.
        record(&conn, &[ev("d1", "k", T, Kind::Shown), ev("d2", "k", T + 10, Kind::Right)]).unwrap();
        record(&conn, &[ev("d3", "k", T + 4 * DAY_MS, Kind::Right)]).unwrap();
        let late = record(&conn, &[ev("p1", "k", T + 2 * DAY_MS, Kind::Wrong)]).unwrap();
        // As if answered in order: shown, right (box 1), wrong (box 0), right (box 1).
        let want = [(Kind::Shown, T), (Kind::Right, T + 10), (Kind::Wrong, T + 2 * DAY_MS), (Kind::Right, T + 4 * DAY_MS)]
            .iter().fold(None, |c, (k, at)| apply(c, *k, *at, None)).unwrap();
        assert_eq!(late["k"], want);
        assert_eq!(cards(&conn).unwrap()["k"], want);
        // Sent again: counted once.
        assert!(record(&conn, &[ev("p1", "k", T + 2 * DAY_MS, Kind::Wrong)]).unwrap().is_empty());
        assert_eq!(cards(&conn).unwrap()["k"].wrong, 1);
    }

    #[test]
    fn the_cards_are_worked_out_again_from_old_tables_and_the_misses_kept() {
        let conn = Connection::open_in_memory().unwrap();
        // A database from before: the cards table without lapses or hard.
        conn.execute_batch("CREATE TABLE drill_cards (card VARCHAR PRIMARY KEY, box BIGINT NOT NULL, due BIGINT NOT NULL, right_n BIGINT NOT NULL, wrong_n BIGINT NOT NULL, last BIGINT NOT NULL);
            CREATE TABLE drill_events (id VARCHAR PRIMARY KEY, card VARCHAR NOT NULL, at_ms BIGINT NOT NULL, kind VARCHAR NOT NULL, device VARCHAR, box BIGINT, due BIGINT, right_n BIGINT, wrong_n BIGINT, last BIGINT);").unwrap();
        let d = DAY_MS;
        for (i, (k, at)) in [("shown", T), ("right", T + 1), ("wrong", T + d), ("right", T + d + 1), ("wrong", T + 2 * d), ("right", T + 2 * d + 1), ("wrong", T + 3 * d)].iter().enumerate() {
            conn.execute("INSERT INTO drill_events (id, card, at_ms, kind) VALUES (?, 'k', ?, ?)", duckdb::params![format!("e{i}"), at, k]).unwrap();
        }
        conn.execute("INSERT INTO drill_events (id, card, at_ms, kind) VALUES ('o', 'other', ?, 'shown')", duckdb::params![T]).unwrap();
        crate::db::schema::init(&conn).unwrap();
        let cs = cards(&conn).unwrap();
        assert_eq!(cs.len(), 2);
        assert!(cs["k"].hard);
        assert_eq!(cs["k"].since, T + 3 * d);
        // A miss with the move played: counted by move.
        let mut e = ev("m1", "k", T + 3 * d, Kind::Wrong);
        e.played = Some("Bc4".into());
        let mut e2 = ev("m2", "k", T + 4 * d, Kind::Wrong);
        e2.played = Some("Bc4".into());
        record(&conn, &[e, e2]).unwrap();
        assert_eq!(played(&conn).unwrap()["k"]["Bc4"], 2);
    }

    #[test]
    fn an_import_is_the_cards_start_and_history_wins_over_it() {
        let conn = db();
        let old = Card { level: 3, due: T + 5 * DAY_MS, right: 4, wrong: 1, last: T, ..Card::default() };
        let mut cs = BTreeMap::new();
        cs.insert("a".to_string(), old);
        cs.insert("b".to_string(), old);
        record(&conn, &[ev("x", "b", T, Kind::Shown)]).unwrap();
        // "b" has events already: not imported.
        assert_eq!(import(&conn, &cs, Some("desktop")).unwrap(), 1);
        assert_eq!(cards(&conn).unwrap()["a"], old);
        // Imported again: nothing new.
        assert_eq!(import(&conn, &cs, Some("desktop")).unwrap(), 0);
        // Answers go on from it.
        let after = record(&conn, &[ev("y", "a", T + 6 * DAY_MS, Kind::Right)]).unwrap();
        assert_eq!(after["a"].level, 4);
        // Imports are not today's new moves; a first showing is.
        assert_eq!(new_since(&conn, T - 1).unwrap(), 1);
    }

    fn book(conn: &Connection, name: &str, color: &str, movetext: &str) -> (i64, i64) {
        let b = crate::repertoire::create_book(conn, name, color, None, None, None).unwrap();
        let c = crate::repertoire::add_chapters(conn, b.id, Some("Main"), Some(movetext), None).unwrap();
        (b.id, c[0].id)
    }

    #[test]
    fn the_drilled_moves_are_ones_own_main_moves() {
        let conn = db();
        // White: 1.c4 e5 2.Nc3 (2.g3) Nf6 3.Nf3 — 2.g3 an alternative, not drilled.
        let (_, cid) = book(&conn, "English", "white", "1. c4 e5 2. Nc3 (2. g3 d5) Nf6 3. Nf3 *");
        let books = active_books(&conn).unwrap();
        let (_, moves) = books[0].chapters.iter().find(|(c, _)| c.id == cid).unwrap();
        let sans: Vec<&str> = moves.iter().map(|m| m.san.as_str()).collect();
        assert_eq!(sans, ["c4", "Nc3", "Nf3"]);
        assert_eq!(moves[2].path, ["c4", "e5", "Nc3", "Nf6"]);
        assert!(moves[0].card.ends_with(":c2c4") && moves[0].card.len() == 16 + 1 + 4);
    }

    #[test]
    fn a_main_move_switched_off_leaves_the_alternative_main() {
        let conn = db();
        let (_, cid) = book(&conn, "English", "white", "1. c4 e5 2. Nc3 {[%rep off]} (2. g3 d5) Nf6 *");
        let books = active_books(&conn).unwrap();
        let (_, moves) = books[0].chapters.iter().find(|(c, _)| c.id == cid).unwrap();
        let sans: Vec<&str> = moves.iter().map(|m| m.san.as_str()).collect();
        assert_eq!(sans, ["c4", "g3"]);
    }

    #[test]
    fn books_disagreeing_on_ones_move_are_a_conflict() {
        let conn = db();
        book(&conn, "Classical", "white", "1. c4 e5 2. Nc3 Nf6 3. Nf3 *");
        book(&conn, "Other", "white", "1. c4 e5 2. Nc3 Nf6 3. g3 *");
        // Black's book has no say in White's moves.
        book(&conn, "Black", "black", "1. c4 e5 2. Nc3 Nf6 3. e4 *");
        let cs = conflicts(&conn).unwrap();
        assert_eq!(cs.len(), 1);
        let c = &cs[0];
        assert_eq!(c.path, ["c4", "e5", "Nc3", "Nf6"]);
        let moves: Vec<(&str, &str)> = c.moves.iter().map(|m| (m.san.as_str(), m.sources[0].book.as_str())).collect();
        assert_eq!(moves, [("Nf3", "Classical"), ("g3", "Other")]);
        // The other book switched off: no conflict.
        let other = crate::repertoire::list(&conn).unwrap().into_iter().find(|b| b.book.name == "Other").unwrap();
        crate::repertoire::update_book(&conn, other.book.id, crate::repertoire::BookPatch { active: Some(false), ..Default::default() }).unwrap();
        assert!(conflicts(&conn).unwrap().is_empty());
    }

    #[test]
    fn the_settings_are_kept_and_checked() {
        let conn = db();
        assert_eq!(settings(&conn).unwrap(), Settings::default());
        let s = Settings { coverage: 0.95, cut: false, new_per_day: 25 };
        set_settings(&conn, s).unwrap();
        assert_eq!(settings(&conn).unwrap(), s);
        assert!(set_settings(&conn, Settings { coverage: 0.0, ..s }).is_err());
        assert!(set_settings(&conn, Settings { new_per_day: -1, ..s }).is_err());
    }

    #[test]
    fn today_counts_due_and_new_moves_by_chapter() {
        let conn = db();
        let (bid, cid) = book(&conn, "English", "white", "1. c4 e5 2. Nc3 Nf6 3. Nf3 *");
        let moves = active_books(&conn).unwrap().remove(0).chapters.remove(0).1;
        // c4 new today and due; Nc3 met yesterday, answered today, due
        // tomorrow; Nf3 never met.
        record(&conn, &[
            ev("0", &moves[1].card, T - DAY_MS, Kind::Shown),
            ev("1", &moves[0].card, T, Kind::Shown),
            ev("2", &moves[1].card, T, Kind::Right),
        ]).unwrap();
        let t = today(&conn, T + 1, T - 1).unwrap();
        let b = t.books.iter().find(|b| b.book_id == bid).unwrap();
        let c = b.chapters.iter().find(|c| c.chapter_id == cid).unwrap();
        assert_eq!((c.due, c.fresh, c.total, b.due), (1, 1, 3, 1));
        // c4 met for the first time today, Nc3 yesterday; counted from
        // after both, none.
        assert_eq!(t.new_today, 1);
        assert_eq!(today(&conn, T + 1, T + 1).unwrap().new_today, 0);
        // The learning chapter: set, and dropped once it is no longer the book's.
        crate::repertoire::update_book(&conn, bid, crate::repertoire::BookPatch { learning_chapter_id: Some(Some(cid)), ..Default::default() }).unwrap();
        assert_eq!(today(&conn, T, T).unwrap().books[0].learning_chapter_id, Some(cid));
        crate::repertoire::delete_chapter(&conn, cid).unwrap();
        assert_eq!(today(&conn, T, T).unwrap().books[0].learning_chapter_id, None);
    }
}
