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
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A card's schedule, as the trainer has it. Times in ms since the epoch.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Card {
    #[serde(rename = "box")]
    pub level: i64,
    pub due: i64,
    pub right: i64,
    pub wrong: i64,
    pub last: i64,
}

/// What happened to a card.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// A new move shown for the first time: due again at once.
    Shown,
    Right,
    Wrong,
    /// A card brought from before the server kept events: its schedule as
    /// it stood (`card`).
    Import,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self { Kind::Shown => "shown", Kind::Right => "right", Kind::Wrong => "wrong", Kind::Import => "import" }
    }
    fn parse(s: &str) -> Option<Kind> {
        Some(match s { "shown" => Kind::Shown, "right" => Kind::Right, "wrong" => Kind::Wrong, "import" => Kind::Import, _ => return None })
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
    /// For an import: the card as it stood.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Card>,
}

/// A card after an answer (`review` in the trainer). A right answer to a
/// card not yet due — met on the way to one that is — keeps its schedule; a
/// wrong one always sends it back.
pub fn review(card: Option<Card>, correct: bool, now: i64) -> Card {
    let c = card.unwrap_or(Card { level: 0, due: now, right: 0, wrong: 0, last: now });
    if !correct { return Card { level: 0, due: now, wrong: c.wrong + 1, last: now, ..c }; }
    if card.is_some_and(|k| k.due > now) { return Card { right: c.right + 1, last: now, ..c }; }
    let level = (if card.is_some() { c.level } else { 0 } + 1).min(INTERVAL_DAYS.len() as i64 - 1);
    Card { level, due: now + INTERVAL_DAYS[level as usize] * DAY_MS, right: c.right + 1, last: now, ..c }
}

/// A card after an event. A move shown that was met before keeps its card.
pub fn apply(card: Option<Card>, kind: Kind, at: i64, state: Option<Card>) -> Option<Card> {
    match kind {
        Kind::Shown => Some(card.unwrap_or(Card { level: 0, due: at, right: 0, wrong: 0, last: at })),
        Kind::Right => Some(review(card, true, at)),
        Kind::Wrong => Some(review(card, false, at)),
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
            "INSERT INTO drill_events (id, card, at_ms, kind, device, box, due, right_n, wrong_n, last)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
            duckdb::params![e.id, e.card, e.at, e.kind.as_str(), e.device,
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
            (Some(level), Some(due), Some(right), Some(wrong), Some(last)) => Some(Card { level, due, right, wrong, last }),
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
    if let Some(c) = card {
        conn.execute(
            "INSERT INTO drill_cards (card, box, due, right_n, wrong_n, last) VALUES (?, ?, ?, ?, ?, ?)",
            duckdb::params![key, c.level, c.due, c.right, c.wrong, c.last],
        )?;
    }
    Ok(card)
}

/// Every card.
pub fn cards(conn: &Connection) -> Result<BTreeMap<String, Card>> {
    let mut st = conn.prepare("SELECT card, box, due, right_n, wrong_n, last FROM drill_cards")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, Card { level: r.get(1)?, due: r.get(2)?, right: r.get(3)?, wrong: r.get(4)?, last: r.get(5)? })))?;
    let out: BTreeMap<String, Card> = rows.collect::<duckdb::Result<_>>()?;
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
        device: device.map(str::to_string), state: Some(*c),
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
    /// One's moves drilled here whose card is due now.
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
    /// is one card).
    pub due: usize,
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
        let mut chapters = Vec::new();
        for (c, moves) in &b.chapters {
            let (mut due, mut fresh) = (0, 0);
            for m in moves {
                match cards.get(&m.card) {
                    Some(k) if k.due <= now => { due += 1; due_cards.insert(m.card.clone()); }
                    Some(_) => {}
                    None => fresh += 1,
                }
            }
            chapters.push(ChapterToday { chapter_id: c.id, name: c.name.clone(), due, fresh, total: moves.len() });
        }
        // A learning chapter that is no longer the book's (moved, deleted) is none.
        let learning = b.book.learning_chapter_id.filter(|id| b.chapters.iter().any(|(c, _)| c.id == *id));
        books.push(BookToday { book_id: b.book.id, name: b.book.name.clone(), color: b.book.color.clone(), due: due_cards.len(), learning_chapter_id: learning, chapters });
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
        Event { id: id.into(), card: card.into(), at, kind, device: None, state: None }
    }

    // The trainer's rules (drill.ts `review`, `introduce`).
    #[test]
    fn the_schedule_is_the_trainers() {
        let c = review(None, true, T);
        assert_eq!(c, Card { level: 1, due: T + DAY_MS, right: 1, wrong: 0, last: T });
        // Right before due: the schedule kept, the answer counted.
        let early = review(Some(c), true, T + 1000);
        assert_eq!(early, Card { right: 2, last: T + 1000, ..c });
        // Right when due: a box up.
        let on = review(Some(c), true, T + DAY_MS);
        assert_eq!((on.level, on.due), (2, T + DAY_MS + 3 * DAY_MS));
        // Wrong: back to box 0, due at once.
        let miss = review(Some(on), false, T + 2 * DAY_MS);
        assert_eq!(miss, Card { level: 0, due: T + 2 * DAY_MS, right: 2, wrong: 1, last: T + 2 * DAY_MS });
        // The top box stays the top.
        let mut k = Card { level: 6, due: T, right: 9, wrong: 0, last: T };
        k = review(Some(k), true, T);
        assert_eq!((k.level, k.due), (6, T + 60 * DAY_MS));
        // Shown: due at once; shown again, kept.
        let s = apply(None, Kind::Shown, T, None).unwrap();
        assert_eq!(s, Card { level: 0, due: T, right: 0, wrong: 0, last: T });
        assert_eq!(apply(Some(on), Kind::Shown, T + 5, None), Some(on));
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
    fn an_import_is_the_cards_start_and_history_wins_over_it() {
        let conn = db();
        let old = Card { level: 3, due: T + 5 * DAY_MS, right: 4, wrong: 1, last: T };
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
