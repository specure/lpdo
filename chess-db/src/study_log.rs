//! The study log, kept for good (#327): what the phone trainer studied each
//! day — its sessions, as the phone keeps them (chess-client
//! src/trainer/studyLog.ts `LogEntry`). The phone keeps the last 30 days and
//! sends its sessions on each sync; a phone whose storage was cleared gets
//! them back. The server keeps every one: the body as the phone sent it, by
//! its id, the latest (by its last answer) winning.
//!
//! No key: DuckDB's ART index has trouble with a key's row updated (#244), so
//! a session sent again is deleted and inserted.

use anyhow::{bail, Result};
use duckdb::{params, Connection};
use serde::{Deserialize, Serialize};

pub fn init(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS study_log (
            id      VARCHAR NOT NULL,   -- the session's own id (the phone's)
            day     VARCHAR NOT NULL,   -- its local day, YYYY-MM-DD
            end_ms  BIGINT NOT NULL,    -- its last answer, ms since the epoch
            body    VARCHAR NOT NULL    -- the session, JSON, as sent
        );",
    )?;
    Ok(())
}

/// A session as sent: only what the server reads; the rest kept as it came.
#[derive(Deserialize)]
struct Head {
    id: String,
    day: String,
    end: i64,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Saved {
    pub kept: usize,
}

/// The sessions sent kept: new ones added, those with later answers replacing
/// theirs; an older copy of one already kept left out.
pub fn put(conn: &Connection, entries: &[serde_json::Value]) -> Result<Saved> {
    let mut kept = 0;
    conn.execute_batch("BEGIN TRANSACTION")?;
    let r = (|| -> Result<()> {
        for e in entries {
            let h: Head = serde_json::from_value(e.clone())?;
            if h.id.is_empty() || h.id.len() > 100 {
                bail!("a session without a proper id");
            }
            if h.day.len() != 10 || chrono::NaiveDate::parse_from_str(&h.day, "%Y-%m-%d").is_err() {
                bail!("a session's day is not YYYY-MM-DD: {}", h.day);
            }
            let have: Option<i64> = conn
                .query_row("SELECT max(end_ms) FROM study_log WHERE id = ?", params![h.id], |r| r.get(0))?;
            if have.is_some_and(|t| t >= h.end) {
                continue;
            }
            conn.execute("DELETE FROM study_log WHERE id = ?", params![h.id])?;
            conn.execute(
                "INSERT INTO study_log (id, day, end_ms, body) VALUES (?, ?, ?, ?)",
                params![h.id, h.day, h.end, e.to_string()],
            )?;
            kept += 1;
        }
        Ok(())
    })();
    match r {
        Ok(()) => conn.execute_batch("COMMIT")?,
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(e);
        }
    }
    Ok(Saved { kept })
}

/// The sessions from a day on (all, without one), the oldest first.
pub fn since(conn: &Connection, day: Option<&str>) -> Result<Vec<serde_json::Value>> {
    let mut st = conn.prepare("SELECT body FROM study_log WHERE ? IS NULL OR day >= ? ORDER BY day, end_ms")?;
    let rows = st.query_map(params![day, day], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for b in rows {
        out.push(serde_json::from_str(&b?)?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init(&c).unwrap();
        c
    }

    #[test]
    fn a_session_is_kept_once_the_latest_winning() {
        let c = db();
        let a = json!({ "id": "a", "day": "2026-12-20", "end": 100, "reviewed": 3, "keys": ["x"] });
        let b = json!({ "id": "b", "day": "2026-12-22", "end": 50, "reviewed": 1 });
        assert_eq!(put(&c, &[a.clone(), b.clone()]).unwrap(), Saved { kept: 2 });
        // The same again: nothing new.
        assert_eq!(put(&c, &[a.clone()]).unwrap(), Saved { kept: 0 });
        // Later answers: replaces it.
        let a2 = json!({ "id": "a", "day": "2026-12-20", "end": 200, "reviewed": 5 });
        assert_eq!(put(&c, &[a2.clone()]).unwrap(), Saved { kept: 1 });
        // An older copy (a phone behind): left out.
        assert_eq!(put(&c, &[a]).unwrap(), Saved { kept: 0 });
        assert_eq!(since(&c, None).unwrap(), vec![a2, b.clone()]);
        assert_eq!(since(&c, Some("2026-12-21")).unwrap(), vec![b]);
    }

    #[test]
    fn a_bad_session_keeps_nothing_sent_with_it() {
        let c = db();
        let ok = json!({ "id": "a", "day": "2026-12-20", "end": 1 });
        let bad = json!({ "id": "b", "day": "yesterday", "end": 2 });
        assert!(put(&c, &[ok, bad]).is_err());
        assert!(since(&c, None).unwrap().is_empty());
    }
}
