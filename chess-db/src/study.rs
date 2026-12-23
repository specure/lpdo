//! The Study board: one's own games taken through an analysis — added to the
//! board, analysed by oneself, scheduled for a training (a date and a
//! trainer), its comments added after it, done.
//!
//! One row per game on the board (`game_study`), its steps' dates kept; the
//! column a card is in is worked out from them, not stored:
//!
//! - **analyse**: added, nothing more;
//! - **analysed**: analysed by oneself;
//! - **scheduled**: a training ahead (today's counts as ahead no longer);
//! - **comments**: its training's day come — the training's comments to add;
//! - **done**: finished. The board shows the last 30 days of these; the game
//!   keeps its row, for its Details and the game lists' *Analysed*.
//!
//! Dates are kept as ISO text (`2026-12-23`), compared as text.

use anyhow::{bail, Context, Result};
use duckdb::Connection;
use serde::{Deserialize, Serialize};

/// How long a finished card stays on the board, in days.
pub const DONE_DAYS: i64 = 30;

pub fn init(conn: &Connection) -> Result<()> {
    // No key or index: a game's row is replaced by a delete and an insert
    // (DuckDB's ART indexes and updates of indexed rows have bitten before,
    // #244); the table holds a few hundred rows at most.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS game_study (
            game_id        UINTEGER NOT NULL,
            added_at       VARCHAR NOT NULL,
            analysed_at    VARCHAR,
            training_date  VARCHAR,
            trainer        VARCHAR,
            done_at        VARCHAR
        );",
    )?;
    Ok(())
}

/// Today, as the server's clock has it.
pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// A game's place on the board.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Study {
    pub added_at: String,
    pub analysed_at: Option<String>,
    pub training_date: Option<String>,
    pub trainer: Option<String>,
    pub done_at: Option<String>,
}

impl Study {
    /// Its column, today being `today`.
    pub fn stage(&self, today: &str) -> &'static str {
        if self.done_at.is_some() {
            "done"
        } else if let Some(d) = &self.training_date {
            if d.as_str() <= today { "comments" } else { "scheduled" }
        } else if self.analysed_at.is_some() {
            "analysed"
        } else {
            "analyse"
        }
    }
}

/// The SQL behind `stage`, for the game lists' filter (`s` the row).
const DONE_SQL: &str = "s.done_at IS NOT NULL";

/// The game lists' study filter: "analysed" — the games done — or
/// "progress" — those on the board, not done yet. Anything else: none.
pub fn games_filter(which: Option<&str>) -> &'static str {
    match which {
        Some("analysed") => "AND g.id IN (SELECT s.game_id FROM game_study s WHERE s.done_at IS NOT NULL)",
        Some("progress") => "AND g.id IN (SELECT s.game_id FROM game_study s WHERE s.done_at IS NULL)",
        Some("any") => "AND g.id IN (SELECT s.game_id FROM game_study s)",
        _ => "",
    }
}

const COLS: &str = "s.added_at, s.analysed_at, s.training_date, s.trainer, s.done_at";

fn row_study(r: &duckdb::Row, at: usize) -> duckdb::Result<Study> {
    Ok(Study {
        added_at: r.get(at)?,
        analysed_at: r.get(at + 1)?,
        training_date: r.get(at + 2)?,
        trainer: r.get(at + 3)?,
        done_at: r.get(at + 4)?,
    })
}

/// A game's study, if it has been on the board.
pub fn of_game(conn: &Connection, id: u32) -> Result<Option<Study>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM game_study s WHERE s.game_id = ?"))?;
    let mut rows = stmt.query(duckdb::params![id])?;
    Ok(match rows.next()? {
        Some(r) => Some(row_study(r, 0)?),
        None => None,
    })
}

fn write(conn: &Connection, id: u32, s: &Study) -> Result<()> {
    conn.execute("DELETE FROM game_study WHERE game_id = ?", duckdb::params![id])?;
    conn.execute(
        "INSERT INTO game_study (game_id, added_at, analysed_at, training_date, trainer, done_at)
         VALUES (?, ?, ?, ?, ?, ?)",
        duckdb::params![id, s.added_at, s.analysed_at, s.training_date, s.trainer, s.done_at],
    )?;
    Ok(())
}

/// Where a card is put: a column, with the training's date and trainer when
/// it is scheduled.
#[derive(Deserialize, Debug, Default)]
pub struct Move {
    pub stage: String,
    pub training_date: Option<String>,
    pub trainer: Option<String>,
}

fn clean_date(d: &str) -> Result<String> {
    let d = d.trim();
    chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d")
        .with_context(|| format!("not a date: {d:?} (YYYY-MM-DD)"))?;
    Ok(d.to_string())
}

/// A game put on the board, or moved on it. A step back clears the steps
/// after it; a step forward keeps the ones before (or leaves them out — a
/// game can go to a training without being analysed first).
pub fn set(conn: &Connection, id: u32, m: &Move, today: &str) -> Result<Study> {
    let alive: i64 = conn.query_row(
        "SELECT COUNT(*) FROM games WHERE id = ? AND deleted_at IS NULL",
        duckdb::params![id],
        |r| r.get(0),
    )?;
    if alive == 0 {
        bail!("game {id} not found");
    }
    let mut s = of_game(conn, id)?.unwrap_or_else(|| Study { added_at: today.to_string(), ..Study::default() });
    match m.stage.as_str() {
        "analyse" => {
            s.analysed_at = None;
            s.training_date = None;
            s.trainer = None;
            s.done_at = None;
        }
        "analysed" => {
            s.analysed_at = s.analysed_at.or_else(|| Some(today.to_string()));
            s.training_date = None;
            s.trainer = None;
            s.done_at = None;
        }
        "scheduled" => {
            let date = m.training_date.as_deref().map(clean_date).transpose()?.or(s.training_date.take());
            let trainer = m.trainer.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string).or(s.trainer.take());
            let (Some(date), Some(trainer)) = (date, trainer) else {
                bail!("a training needs its date and the trainer");
            };
            s.training_date = Some(date);
            s.trainer = Some(trainer);
            s.done_at = None;
        }
        "done" => {
            s.done_at = s.done_at.or_else(|| Some(today.to_string()));
        }
        other => bail!("no such column: {other:?}"),
    }
    write(conn, id, &s)?;
    Ok(s)
}

/// A game taken off the board: its study forgotten.
pub fn remove(conn: &Connection, id: u32) -> Result<()> {
    conn.execute("DELETE FROM game_study WHERE game_id = ?", duckdb::params![id])?;
    Ok(())
}

/// A card: the game, and its study.
#[derive(Serialize, Debug)]
pub struct Card {
    pub id: u32,
    pub white: String,
    pub black: String,
    pub white_id: u32,
    pub black_id: u32,
    pub white_fide_id: Option<u32>,
    pub black_fide_id: Option<u32>,
    pub white_elo: Option<i16>,
    pub black_elo: Option<i16>,
    pub event: Option<String>,
    pub date: Option<String>,
    pub result: Option<String>,
    pub eco: Option<String>,
    pub opening_line: Option<String>,
    pub stage: &'static str,
    #[serde(flatten)]
    pub study: Study,
}

/// The board: every card not done, and those done in the last 30 days —
/// or, `all`, every game ever on it.
pub fn board(conn: &Connection, all: bool, today: &str) -> Result<Vec<Card>> {
    let cutoff = chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map(|d| (d - chrono::Duration::days(DONE_DAYS)).format("%Y-%m-%d").to_string())
        .unwrap_or_default();
    let window = if all { String::new() } else { format!("AND (NOT ({DONE_SQL}) OR s.done_at >= ?)") };
    let mut stmt = conn.prepare(&format!(
        "SELECT g.id, pw.name, pb.name, g.white_id, g.black_id, pw.fide_id, pb.fide_id,
                g.white_elo, g.black_elo, g.event, g.date, g.result, g.eco, g.opening_line,
                {COLS}
         FROM game_study s
         JOIN games g ON g.id = s.game_id
         JOIN players pw ON pw.id = g.white_id
         JOIN players pb ON pb.id = g.black_id
         WHERE g.deleted_at IS NULL {window}
         ORDER BY s.added_at, g.id"
    ))?;
    let map = |r: &duckdb::Row| -> duckdb::Result<Card> {
        let study = row_study(r, 14)?;
        Ok(Card {
            id: r.get(0)?, white: r.get(1)?, black: r.get(2)?,
            white_id: r.get(3)?, black_id: r.get(4)?,
            white_fide_id: r.get(5)?, black_fide_id: r.get(6)?,
            white_elo: r.get(7)?, black_elo: r.get(8)?,
            event: r.get(9)?, date: r.get(10)?, result: r.get(11)?,
            eco: r.get(12)?, opening_line: r.get(13)?,
            stage: study.stage(today),
            study,
        })
    };
    let cards = if all {
        stmt.query_map([], map)?.collect::<duckdb::Result<Vec<_>>>()?
    } else {
        stmt.query_map(duckdb::params![cutoff], map)?.collect::<duckdb::Result<Vec<_>>>()?
    };
    Ok(cards)
}

/// The trainers named so far, the latest training's first — offered when a
/// game is scheduled.
pub fn trainers(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT trainer FROM game_study WHERE trainer IS NOT NULL
         GROUP BY trainer ORDER BY max(training_date) DESC, trainer",
    )?;
    let names = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<duckdb::Result<Vec<_>>>()?;
    Ok(names)
}

// ── Kept in PGN ────────────────────────────────────────────────────────────
//
// A backup writes a game's study as tags of its own, and an import of such a
// file takes them back — a restore brings the board back with the games.

const TAGS: [&str; 5] = ["LpdoStudyAdded", "LpdoStudyAnalysed", "LpdoTraining", "LpdoTrainer", "LpdoStudyDone"];

/// The game's PGN with its study's tags, after its own.
pub fn with_tags(pgn: &str, s: &Study) -> String {
    let esc = |v: &str| v.replace('\\', "\\\\").replace('"', "\\\"");
    let mut tags = String::new();
    let values = [Some(&s.added_at), s.analysed_at.as_ref(), s.training_date.as_ref(), s.trainer.as_ref(), s.done_at.as_ref()];
    for (name, v) in TAGS.iter().zip(values) {
        if let Some(v) = v {
            tags.push_str(&format!("[{name} \"{}\"]\n", esc(v)));
        }
    }
    // The tags end at the first blank line; a PGN without tags gets them on top.
    let trimmed = pgn.trim_start();
    if !trimmed.starts_with('[') {
        return format!("{tags}\n{trimmed}");
    }
    match trimmed.find("\n\n").or_else(|| trimmed.find("\r\n\r\n")) {
        Some(end) => format!("{}\n{}{}", &trimmed[..end], tags.trim_end(), &trimmed[end..]),
        None => format!("{}\n{}", trimmed.trim_end(), tags.trim_end()),
    }
}

/// The study tags read from the games imported (ids above `after`): each
/// game's study kept — unless it has one already — and the tags taken out of
/// its PGN. Returns how many games came with one.
pub fn adopt_tags(conn: &Connection, after: u32) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT id, pgn FROM games WHERE id > ? AND pgn LIKE '%[LpdoStudyAdded %'",
    )?;
    let found = stmt
        .query_map(duckdb::params![after], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?)))?
        .collect::<duckdb::Result<Vec<_>>>()?;
    let mut n = 0;
    for (id, pgn) in found {
        let mut values: [Option<String>; 5] = Default::default();
        let mut kept = Vec::new();
        for line in pgn.lines() {
            let t = line.trim();
            let tag = TAGS.iter().position(|name| t.starts_with(&format!("[{name} \"")));
            match tag {
                Some(i) => {
                    let v = t[TAGS[i].len() + 3..].trim_end_matches(']').trim_end_matches('"');
                    values[i] = Some(v.replace("\\\"", "\"").replace("\\\\", "\\"));
                }
                None => kept.push(line),
            }
        }
        let [added, analysed, training, trainer, done] = values;
        let Some(added) = added else { continue };
        if of_game(conn, id)?.is_none() {
            let s = Study { added_at: added, analysed_at: analysed, training_date: training, trainer, done_at: done };
            write(conn, id, &s)?;
            n += 1;
        }
        let mut clean = kept.join("\n");
        if pgn.ends_with('\n') {
            clean.push('\n');
        }
        conn.execute("UPDATE games SET pgn = ? WHERE id = ?", duckdb::params![clean, id])?;
    }
    Ok(n)
}

/// The duplicates' studies passed to the games kept (unless one has its
/// own), from the dedup's `dedup_map (loser, winner)`; the duplicates' dropped.
pub fn pass_on(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "INSERT INTO game_study (game_id, added_at, analysed_at, training_date, trainer, done_at)
             SELECT m.winner, s.added_at, s.analysed_at, s.training_date, s.trainer, s.done_at
             FROM game_study s JOIN dedup_map m ON s.game_id = m.loser
             WHERE NOT EXISTS (SELECT 1 FROM game_study x WHERE x.game_id = m.winner)
             QUALIFY row_number() OVER (PARTITION BY m.winner ORDER BY s.added_at, s.game_id) = 1;
         DELETE FROM game_study WHERE game_id IN (SELECT loser FROM dedup_map);",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO players (id, name, name_normalized) VALUES (1, 'Me', 'me'), (2, 'Them', 'them');
             INSERT INTO games (id, white_id, black_id, date, result, pgn) VALUES
               (1, 1, 2, '2026-12-01', '1-0', '[White \"Me\"]\n[Black \"Them\"]\n\n1. e4 e5 1-0\n'),
               (2, 2, 1, '2026-12-02', '0-1', '[White \"Them\"]\n[Black \"Me\"]\n\n1. d4 d5 0-1\n');",
        )
        .unwrap();
        conn
    }

    fn mv(stage: &str) -> Move {
        Move { stage: stage.into(), ..Move::default() }
    }

    #[test]
    fn a_card_goes_through_the_columns() {
        let conn = setup();
        let s = set(&conn, 1, &mv("analyse"), "2026-12-10").unwrap();
        assert_eq!(s.stage("2026-12-10"), "analyse");
        let s = set(&conn, 1, &mv("analysed"), "2026-12-11").unwrap();
        assert_eq!(s.analysed_at.as_deref(), Some("2026-12-11"));
        // A training needs its date and trainer.
        assert!(set(&conn, 1, &mv("scheduled"), "2026-12-11").is_err());
        let s = set(&conn, 1, &Move { stage: "scheduled".into(), training_date: Some("2026-12-20".into()), trainer: Some(" IM Coach ".into()) }, "2026-12-12").unwrap();
        assert_eq!(s.trainer.as_deref(), Some("IM Coach"));
        assert_eq!(s.stage("2026-12-19"), "scheduled");
        // The training's day come: its comments to add.
        assert_eq!(s.stage("2026-12-20"), "comments");
        let s = set(&conn, 1, &mv("done"), "2026-12-21").unwrap();
        assert_eq!(s.stage("2026-12-21"), "done");
        assert_eq!((s.added_at.as_str(), s.analysed_at.as_deref()), ("2026-12-10", Some("2026-12-11")));
        // Back from done to the training: the date and trainer kept.
        let s = set(&conn, 1, &mv("scheduled"), "2026-12-21").unwrap();
        assert_eq!((s.done_at, s.training_date.as_deref()), (None, Some("2026-12-20")));
        // Back to the start: the steps after it cleared.
        let s = set(&conn, 1, &mv("analyse"), "2026-12-22").unwrap();
        assert_eq!(s, Study { added_at: "2026-12-10".into(), ..Study::default() });
        assert!(set(&conn, 99, &mv("analyse"), "2026-12-22").is_err());
        assert!(set(&conn, 1, &mv("nowhere"), "2026-12-22").is_err());
    }

    #[test]
    fn done_stays_on_the_board_for_30_days() {
        let conn = setup();
        set(&conn, 1, &mv("done"), "2026-11-01").unwrap();
        set(&conn, 2, &mv("done"), "2026-12-01").unwrap();
        let ids = |all| board(&conn, all, "2026-12-15").unwrap().iter().map(|c| c.id).collect::<Vec<_>>();
        assert_eq!(ids(false), vec![2]);
        assert_eq!(ids(true), vec![1, 2]);
        remove(&conn, 2).unwrap();
        assert_eq!(ids(true), vec![1]);
    }

    #[test]
    fn trainers_latest_first() {
        let conn = setup();
        let sched = |d: &str, t: &str| Move { stage: "scheduled".into(), training_date: Some(d.into()), trainer: Some(t.into()) };
        set(&conn, 1, &sched("2026-12-01", "IM Old"), "2026-11-20").unwrap();
        set(&conn, 2, &sched("2026-12-20", "IM New"), "2026-11-20").unwrap();
        assert_eq!(trainers(&conn).unwrap(), vec!["IM New", "IM Old"]);
    }

    #[test]
    fn the_tags_round_trip() {
        let conn = setup();
        let s = Study {
            added_at: "2026-12-10".into(),
            analysed_at: Some("2026-12-11".into()),
            training_date: Some("2026-12-20".into()),
            trainer: Some("IM \"The\" Coach".into()),
            done_at: None,
        };
        let pgn = "[White \"Me\"]\n[Black \"Them\"]\n\n1. e4 e5 1-0\n";
        let tagged = with_tags(pgn, &s);
        assert!(tagged.starts_with("[White \"Me\"]\n[Black \"Them\"]\n[LpdoStudyAdded \"2026-12-10\"]\n"));
        assert!(tagged.ends_with("[LpdoTrainer \"IM \\\"The\\\" Coach\"]\n\n1. e4 e5 1-0\n"));
        // An imported game with them: its study taken in, the tags out.
        conn.execute("UPDATE games SET pgn = ? WHERE id = 2", duckdb::params![tagged]).unwrap();
        assert_eq!(adopt_tags(&conn, 1).unwrap(), 1);
        assert_eq!(of_game(&conn, 2).unwrap(), Some(s));
        let back: String = conn.query_row("SELECT pgn FROM games WHERE id = 2", [], |r| r.get(0)).unwrap();
        assert_eq!(back, pgn);
        // Games up to `after` are not looked at.
        assert_eq!(adopt_tags(&conn, 2).unwrap(), 0);
    }

    #[test]
    fn a_duplicates_study_passes_on() {
        let conn = setup();
        set(&conn, 2, &mv("analysed"), "2026-12-11").unwrap();
        conn.execute_batch("CREATE TEMP TABLE dedup_map (loser UINTEGER, winner UINTEGER); INSERT INTO dedup_map VALUES (2, 1);").unwrap();
        pass_on(&conn).unwrap();
        assert!(of_game(&conn, 2).unwrap().is_none());
        assert_eq!(of_game(&conn, 1).unwrap().unwrap().stage("2026-12-12"), "analysed");
    }
}
