pub mod visitor;
mod merge;

use crate::importer::visitor::GameVisitor;
use anyhow::Result;
use rayon::prelude::*;
use duckdb::Connection;
use indicatif::{MultiProgress, ProgressBar};
use crate::progress;
use crate::reporter::Reporter;
use pgn_reader::Reader;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

const BATCH_SIZE: usize = 10_000;
const INDEX_READ_BATCH: usize = 50_000;
// Parse/flush/report indexing in sub-chunks of this many games so the progress
// bar advances smoothly even when the whole DB fits in one read batch.
const INDEX_REPORT_CHUNK: usize = 2_000;
const LARGE_FILE_THRESHOLD: u64 = 100 * 1024 * 1024; // 100 MB
/// Fixed-point progress units each issue occupies in the overall import bar. A
/// multi-file bulk import (Ajedrez's parts) reports byte progress within its
/// issue's slice, so one continuous 0→100% bar spans all files instead of the
/// bar freezing between per-file steps.
const PROGRESS_UNITS_PER_ISSUE: u64 = 10_000;

/// Context for the live progress *message* during a multi-file import: which file
/// of how many is importing, and how many games earlier files already imported —
/// so the message reads "File 1 of 2 — N games imported…" with a *cumulative*
/// count that doesn't reset at each file boundary. A single-file import passes
/// `{ file_index: 1, file_count: 1, games_base: 0 }` and reads "Imported N games…".
#[derive(Clone, Copy)]
struct ProgressLabel {
    file_index: usize,
    file_count: usize,
    games_base: u64,
}

impl ProgressLabel {
    fn message(&self, games_this_file: usize) -> String {
        let total = crate::progress::thousands((self.games_base + games_this_file as u64) as i64);
        if self.file_count > 1 {
            format!("File {} of {} — {} games imported…", self.file_index, self.file_count, total)
        } else {
            format!("Imported {total} games…")
        }
    }
}

/// Total download size above which an import switches to *bulk mode* (drop the
/// games indexes, defer position indexing to a single pass) instead of indexing
/// inline per game. Sizing on bytes (≈ games) makes the decision self-adjust
/// across sources with different per-item volume: a Lichess *monthly* package is
/// ~4× a TWIC *weekly* one, so the old item-count threshold under-triggered for
/// Lichess and left a large sync grinding on the slow inline path (#145).
const BULK_MODE_BYTES: u64 = 12 * 1024 * 1024; // ~12 MB (compressed feed or raw PGN)

/// Choose bulk mode from the combined size of the files being imported. A
/// `force_threshold` of 0 forces bulk (the scheduled `update` job passes 0); any
/// other value defers entirely to the size estimate, so per-source item cadence
/// no longer skews the decision (#145).
fn bulk_mode_for_size(total_bytes: u64, force_threshold: usize) -> bool {
    force_threshold == 0 || total_bytes >= BULK_MODE_BYTES
}

/// Whether an upload of this many bytes should be treated as a bulk load — i.e.
/// skip inline dedup (defer it to one background `dedup_games` pass) and use the
/// fast path — matching `bulk_mode_for_size`'s size estimate. The upload handler
/// uses this to pick `skip_dedup` from the spooled file size (#154).
pub fn is_bulk_size(total_bytes: u64) -> bool {
    total_bytes >= BULK_MODE_BYTES
}

/// Imports up to this size are *small*: what they cost follows the games they
/// bring, not the size of the database. They look for the duplicates of each
/// game as it arrives — one indexed query per white player, and one per
/// ChessBase GameId — rather than first loading the fingerprint and the GameId
/// of every recent game, and afterwards recount only the players of their own
/// games. Both steps used to read the whole games
/// table: on a 14-million-game database, adding a single game took ~10 s and
/// over 2 GB, enough to get a server already near its memory budget killed.
/// A file this small holds a few thousand games at most, so the per-player
/// queries stay under the cost of that load.
const SMALL_IMPORT_BYTES: u64 = 256 * 1024;

/// Whether an import of this size is small (see `SMALL_IMPORT_BYTES`). Never in
/// bulk mode: its indexes are dropped, so every per-player query would scan
/// the whole table.
fn is_small_import(total_bytes: u64, bulk_mode: bool) -> bool {
    !bulk_mode && total_bytes <= SMALL_IMPORT_BYTES
}

/// The games an import checks new ones against, with the columns their
/// fingerprint is made of: everything imported in the last year, less the
/// leftovers of an interrupted import. Callers narrow it with a further `AND`.
/// (`LazyDedup` applies the same rule a player at a time.)
const KNOWN_GAMES_SQL: &str =
    "SELECT id, white_id, black_id, date, result, opening_line, move_count FROM games
     WHERE issue_id NOT IN (
         SELECT id FROM source_items WHERE downloaded = TRUE AND imported = FALSE
     )
     AND issue_id IN (
         SELECT id FROM source_items
         WHERE imported = TRUE
         AND imported_at > CAST(NOW() AS TIMESTAMP) - INTERVAL '1 year'
     )
     AND deleted_at IS NULL";

/// How many game ids one query of the up-front fingerprint load covers. The
/// result of a query is held whole until it is read, so loading the table in
/// one go kept every game's row in memory at once.
const KNOWN_GAMES_ID_SLICE: u64 = 1_000_000;

/// A small import's way of finding duplicates: the earlier games of each white
/// player are fetched the first time that player turns up.
struct LazyDedup {
    /// White players whose earlier games are already in `seen_this_run`.
    whites: std::collections::HashSet<u32>,
    /// The source items whose games count as known — those `KNOWN_GAMES_SQL`
    /// selects by (an imported item is never a leftover of an interrupted run).
    items: std::collections::HashSet<i32>,
}

impl LazyDedup {
    fn new(conn: &Connection) -> Result<Self> {
        let mut stmt = conn.prepare(
            "SELECT id FROM source_items
             WHERE imported = TRUE
             AND imported_at > CAST(NOW() AS TIMESTAMP) - INTERVAL '1 year'",
        )?;
        let items = stmt.query_map([], |r| r.get::<_, i32>(0))?.flatten().collect();
        Ok(Self { whites: std::collections::HashSet::new(), items })
    }
}

/// User-facing knobs for `import-pgn`: grouping + visibility + duplicate policy.
pub struct ImportSpec {
    pub collection: String,
    /// "public" | "private". Sets visibility on newly inserted games and acts
    /// as a one-way ratchet on dedup-skipped existing games (public always
    /// wins; private never auto-downgrades).
    pub visibility: String,
    pub on_duplicate: String,      // "skip" | "replace" | "always"
    /// Games synced from an online account (#90): "lichess" / "chesscom".
    /// The games carry it (`games.platform`) and their players are the
    /// platform's handles — found and made apart from every other player
    /// (`players.platform`), so a handle never lands on a real name.
    pub platform: Option<String>,
}

/// A game's time class from its TimeControl tag, Lichess's bounds on the
/// estimated length (base + 40 × increment, seconds): under 3 minutes
/// bullet, under 8 blitz, under 25 rapid, else classical; a daily game
/// ("1/86400") correspondence; "-" and the unreadable nothing.
pub fn time_class(tc: &str) -> Option<&'static str> {
    let tc = tc.trim();
    if tc.is_empty() || tc == "-" || tc == "?" { return None; }
    // "N/seconds": moves in a period — correspondence when a day or more
    // per move, else a classical control ("40/7200:3600").
    if let Some((moves, secs)) = tc.split_once('/') {
        let secs: u64 = secs.split(':').next()?.parse().ok()?;
        return Some(if moves.trim() == "1" && secs >= 86_400 { "correspondence" } else { "classical" });
    }
    let (base, inc) = match tc.split_once('+') {
        Some((b, i)) => (b.parse::<u64>().ok()?, i.parse::<u64>().ok()?),
        None => (tc.parse::<u64>().ok()?, 0),
    };
    let estimated = base + 40 * inc;
    Some(if estimated < 180 { "bullet" } else if estimated < 480 { "blitz" } else if estimated < 1500 { "rapid" } else { "classical" })
}

/// A player to insert: id, name, normalised name, FIDE id, platform (a handle's).
type NewPlayer = (u32, String, String, Option<u32>, Option<String>);

/// The key the importer finds a player by: the normalised name — and, for a
/// platform's handle, the platform before it, so "Carlsen" on Lichess is
/// not Carlsen, Magnus (nor "Carlsen" on Chess.com).
fn player_key(platform: Option<&str>, normalized: &str) -> String {
    match platform { Some(p) => format!("{p}\u{0}{normalized}"), None => normalized.to_string() }
}

pub fn upsert_collection(conn: &Connection, name: &str) -> Result<i32> {
    if let Ok(id) = conn.query_row(
        "SELECT id FROM collections WHERE name = ?",
        duckdb::params![name],
        |r| r.get::<_, i32>(0),
    ) {
        return Ok(id);
    }
    let next_id = crate::db::ids::next_id(conn, "collections")? as i32;
    conn.execute(
        "INSERT INTO collections (id, name, created_at) VALUES (?, ?, CAST(NOW() AS TIMESTAMP))",
        duckdb::params![next_id, name],
    )?;
    crate::db::ids::raise_high_water(conn, "collections", next_id as u32)?;
    Ok(next_id)
}

/// On a dedup-skip event: tag the existing game with the current import's
/// collection (idempotent), and apply the visibility ratchet — public always
/// wins. Private imports never modify visibility (no auto-downgrade).
fn tag_existing_match(conn: &Connection, existing_id: u32, collection_id: i32, visibility: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO game_collections (game_id, collection_id) VALUES (?, ?)
         ON CONFLICT (game_id, collection_id) DO NOTHING",
        duckdb::params![existing_id, collection_id],
    )?;
    if visibility == "public" {
        conn.execute(
            "UPDATE games SET visibility = 'public' WHERE id = ? AND visibility != 'public'",
            duckdb::params![existing_id],
        )?;
    }
    Ok(())
}

/// A stored PGN's tag section — up to and including the blank line after it —
/// and its movetext.
fn split_pgn(pgn: &str) -> (&str, &str) {
    let mut at = 0;
    for line in pgn.split_inclusive('\n') {
        let t = line.trim();
        if !t.is_empty() && !t.starts_with('[') {
            break;
        }
        at += line.len();
    }
    pgn.split_at(at)
}

/// On a dedup-skip event, when the incoming copy has the very same moves: the
/// existing game takes the comments, NAGs and variations it lacks from it
/// (merge::merge_movetext) — the owner's notes join a broadcast's clock times
/// rather than replace them, and a bare game gets them all. Everything else
/// stays the existing game's own: its id, its headers (they may have been
/// edited since), its visibility and collections. Games imported before
/// comments and variations were kept (#3) get them back this way.
fn upgrade_existing_movetext(conn: &Connection, existing_id: u32, incoming_pgn: &str) -> Result<bool> {
    // A match from earlier in this run may not be written yet: nothing to do.
    let existing: Option<String> = match conn.query_row(
        "SELECT pgn FROM games WHERE id = ?",
        duckdb::params![existing_id],
        |r| r.get(0),
    ) {
        Ok(pgn) => pgn,
        Err(duckdb::Error::QueryReturnedNoRows) => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    let Some(existing) = existing else { return Ok(false) };
    // The same main line, move for move: then the positions, move count and
    // fingerprints all stay as they are.
    if crate::dedup::move_fingerprints(&existing).0 != crate::dedup::move_fingerprints(incoming_pgn).0 {
        return Ok(false);
    }
    let (headers, old_moves) = split_pgn(&existing);
    let (_, new_moves) = split_pgn(incoming_pgn);
    let Some(merged) = merge::merge_movetext(old_moves, new_moves) else { return Ok(false) };
    let headers = headers.trim_end();
    let pgn = if headers.is_empty() { merged } else { format!("{headers}\n\n{merged}") };
    conn.execute("UPDATE games SET pgn = ? WHERE id = ?", duckdb::params![pgn, existing_id])?;
    Ok(true)
}

/// A game imported over a year ago is not in the run's in-memory dedup maps.
/// A ChessBase GameId still finds it — one indexed lookup, for the games that
/// carry one — when it is the same two players' game.
fn existing_by_chessbase_id(conn: &Connection, cbid: i64, white_id: u32, black_id: u32) -> Result<Option<u32>> {
    match conn.query_row(
        "SELECT id FROM games
         WHERE chessbase_id = ? AND white_id = ? AND black_id = ? AND deleted_at IS NULL
         ORDER BY id LIMIT 1",
        duckdb::params![cbid, white_id, black_id],
        |r| r.get(0),
    ) {
        Ok(id) => Ok(Some(id)),
        Err(duckdb::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Add every game belonging to `issue_id` to `collection_id` (idempotent).
fn add_issue_to_collection(conn: &Connection, issue_id: i32, collection_id: i32) -> Result<()> {
    conn.execute(
        "INSERT INTO game_collections (game_id, collection_id)
         SELECT g.id, ?
         FROM games g
         LEFT JOIN game_collections gc
                ON gc.game_id = g.id AND gc.collection_id = ?
         WHERE g.issue_id = ? AND gc.game_id IS NULL",
        duckdb::params![collection_id, collection_id, issue_id],
    )?;
    Ok(())
}

/// Expand a path into a list of .pgn files. A file path returns just that file;
/// a directory is read non-recursively (matches existing behaviour). Accepts
/// plain `.pgn`, the compressed forms the importer can decompress
/// (`.zip`, `.zst`/`.zstd`, `.7z`), and a `.pdf` this app exported, which
/// carries its game in the document's metadata (#265).
fn collect_pgn_files(path: &Path) -> Result<Vec<std::path::PathBuf>> {
    if path.is_file() {
        if is_supported_input(path) {
            Ok(vec![path.to_path_buf()])
        } else {
            anyhow::bail!("not a .pgn/.zip/.zst/.7z/.pdf file: {}", path.display());
        }
    } else if path.is_dir() {
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(path)?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| is_supported_input(p))
            .collect();
        files.sort();
        Ok(files)
    } else {
        anyhow::bail!("not a file or directory: {}", path.display());
    }
}

/// True for file types `import-pgn` can ingest: plain `.pgn` or a compressed
/// archive the importer decompresses (`.zip`, `.zst`/`.zstd`, `.7z`).
fn is_supported_input(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("pgn") | Some("zip") | Some("zst") | Some("zstd") | Some("7z") | Some("pdf")
    )
}

/// A temporary path removed on drop — used to stage a decompressed `.pgn` for
/// archive inputs (`.zip`/`.7z`) so the streaming importer reads it in bounded
/// memory without holding the whole decompressed file in RAM.
struct TempPgn {
    path: std::path::PathBuf,
    is_dir: bool,
}

impl Drop for TempPgn {
    fn drop(&mut self) {
        if self.is_dir {
            let _ = std::fs::remove_dir_all(&self.path);
        } else {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Open `path` as a streaming PGN byte source, transparently decompressing by
/// extension. Returns the reader, an optional temp guard the caller must keep
/// alive until the import finishes (cleaned up on drop), and the number of
/// bytes a progress bar should track.
///
/// - `.pgn` — streamed directly.
/// - `.zst`/`.zstd` — streamed through a zstd decoder (bounded memory).
/// - `.zip`/`.7z` — the first `.pgn` entry is streamed out to a sibling temp
///   file first (archives don't offer a cheap owned streaming reader), then
///   that temp file is streamed; the guard removes it afterwards.
///
/// Wraps a reader and tallies the bytes pulled through it into a shared counter,
/// so the importer can report byte-based progress (a real % + ETA) without the
/// parser knowing about the job reporter. `open_import_reader` places it at the
/// level whose size it returns as `prog_size` — the compressed file for `.zst`,
/// the decompressed stream for `.pgn`/`.zip`/`.7z` — so `count / prog_size` is a
/// valid 0..1 fraction in every case.
struct CountingReader<R> {
    inner: R,
    count: Arc<AtomicU64>,
}

impl<R: Read> Read for CountingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.count.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// What `open_import_reader` yields: the decompressing reader, an optional
/// temp-file drop guard, the byte total the progress bar measures against, and
/// the shared byte counter the caller passes to `process_pgn_stream`.
type ImportReader = (Box<dyn Read>, Option<TempPgn>, u64, Arc<AtomicU64>);

/// Returns the decompressing reader, an optional temp-file drop guard, the byte
/// total the progress bar measures against, and the shared byte counter the
/// caller passes to `process_pgn_stream` for a real progress bar.
/// The PGN inside a PDF this app exported: it lives in the document's XMP
/// metadata, which is written as plain (uncompressed) XML, so it can be lifted
/// out by reading the bytes — no PDF parser, and nothing to go wrong on a file
/// that simply has no such metadata.
fn pgn_from_pdf(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    let start = text.find("<lpdo:pgn>")? + "<lpdo:pgn>".len();
    let end = text[start..].find("</lpdo:pgn>")? + start;
    let pgn = text[start..end]
        .replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&amp;", "&");
    (!pgn.trim().is_empty()).then_some(pgn)
}

fn open_import_reader(path: &Path) -> Result<ImportReader> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let count = Arc::new(AtomicU64::new(0));
    match ext.as_str() {
        "pgn" | "" => {
            let f = std::fs::File::open(path)?;
            let sz = f.metadata().map(|m| m.len()).unwrap_or(0);
            let r = CountingReader { inner: std::io::BufReader::new(f), count: count.clone() };
            Ok((Box::new(r), None, sz, count))
        }
        "zst" | "zstd" => {
            let f = std::fs::File::open(path)?;
            // Progress tracks compressed bytes consumed (uncompressed size is
            // not cheaply known): count the file *before* the decoder so the
            // tally matches the compressed size reported here.
            let sz = f.metadata().map(|m| m.len()).unwrap_or(0);
            let counted = CountingReader { inner: std::io::BufReader::new(f), count: count.clone() };
            let dec = zstd::stream::read::Decoder::new(counted)
                .map_err(|e| anyhow::anyhow!("zstd open {}: {}", path.display(), e))?;
            Ok((Box::new(dec), None, sz, count))
        }
        "zip" => {
            let tmp = path.with_extension("import-tmp.pgn");
            let _ = std::fs::remove_file(&tmp);
            {
                let f = std::fs::File::open(path)?;
                let mut archive = zip::ZipArchive::new(f)?;
                let mut idx = None;
                for i in 0..archive.len() {
                    if archive.by_index(i)?.name()?.to_ascii_lowercase().ends_with(".pgn") {
                        idx = Some(i);
                        break;
                    }
                }
                let idx = idx
                    .ok_or_else(|| anyhow::anyhow!("no .pgn entry inside {}", path.display()))?;
                let mut entry = archive.by_index(idx)?;
                let mut out = std::fs::File::create(&tmp)?;
                std::io::copy(&mut entry, &mut out)?; // streaming, bounded memory
            }
            let f = std::fs::File::open(&tmp)?;
            let sz = f.metadata().map(|m| m.len()).unwrap_or(0);
            let r = CountingReader { inner: std::io::BufReader::new(f), count: count.clone() };
            Ok((
                Box::new(r),
                Some(TempPgn { path: tmp, is_dir: false }),
                sz,
                count,
            ))
        }
        "7z" => {
            let dir = path.with_extension("7z-import-tmp");
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir)?;
            sevenz_rust2::decompress_file(path, &dir)
                .map_err(|e| anyhow::anyhow!("7z extract {}: {}", path.display(), e))?;
            let pgn = first_pgn_in_dir(&dir)
                .ok_or_else(|| anyhow::anyhow!("no .pgn file inside {}", path.display()))?;
            let f = std::fs::File::open(&pgn)?;
            let sz = f.metadata().map(|m| m.len()).unwrap_or(0);
            let r = CountingReader { inner: std::io::BufReader::new(f), count: count.clone() };
            Ok((
                Box::new(r),
                Some(TempPgn { path: dir, is_dir: true }),
                sz,
                count,
            ))
        }
        // A PDF exported by LPDO carries the game in its XMP metadata (#265), so
        // the printed page can be read back as a game. Any other PDF — a
        // scanned bulletin, a ChessBase printout — holds no movetext we can
        // read, and says so rather than importing nothing.
        "pdf" => {
            let bytes = std::fs::read(path)?;
            let pgn = pgn_from_pdf(&bytes).ok_or_else(|| {
                anyhow::anyhow!(
                    "no game found in {}: only a PDF exported by LPDO carries its PGN",
                    path.display()
                )
            })?;
            let sz = pgn.len() as u64;
            count.store(sz, Ordering::Relaxed);
            Ok((Box::new(std::io::Cursor::new(pgn.into_bytes())), None, sz, count))
        }
        other => anyhow::bail!("unsupported file type '.{}': {}", other, path.display()),
    }
}

/// Wraps any `Read` impl and counts newlines as they stream past, so a parse
/// error can be reported with an approximate line number WITHOUT holding the
/// whole file in memory (the parser reads game-by-game; see #95). The count
/// tracks bytes actually pulled from the underlying reader, so it may run a
/// little ahead of the exact error position when the parser buffers — good
/// enough for a diagnostic.
struct LineCountingReader<R> {
    inner: R,
    lines: usize,
}

impl<R: Read> LineCountingReader<R> {
    fn new(inner: R) -> Self {
        Self { inner, lines: 1 }
    }
    fn line(&self) -> usize {
        self.lines
    }
}

impl<R: Read> Read for LineCountingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.lines += buf[..n].iter().filter(|&&b| b == b'\n').count();
        Ok(n)
    }
}

/// Drop all indexes that would be maintained live during a bulk import.
/// Safe to call even if the indexes do not exist yet.
///
/// The players indexes are included deliberately (#82): they are ART indexes, and
/// maintaining them live while the Appender bulk-inserts players can leave the
/// index inconsistent with the table — a later `DELETE FROM players` (dedup /
/// merge) then hits "Failed to delete all rows from index", a *fatal* error that
/// invalidates the whole writer connection. Dropping them during the bulk window
/// and rebuilding cleanly afterwards avoids that state entirely.
fn drop_bulk_indexes(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "DROP INDEX IF EXISTS idx_games_white;
         DROP INDEX IF EXISTS idx_games_black;
         DROP INDEX IF EXISTS idx_games_date;
         DROP INDEX IF EXISTS idx_games_eco;
         DROP INDEX IF EXISTS idx_players_name;
         DROP INDEX IF EXISTS idx_players_fide_id;",
    )?;
    Ok(())
}

/// Recreate the games + players indexes after a bulk import (mirrors
/// `drop_bulk_indexes`). Position index is intentionally excluded — use
/// `chess-db index-positions` after the import completes, which runs in a clean
/// memory state. Must match the index definitions in `db::schema`.
fn recreate_bulk_indexes(conn: &Connection) -> Result<()> {
    // Use single-threaded builds to avoid memory pressure on large tables
    conn.execute_batch("SET threads=1;")?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_games_white ON games(white_id);
         CREATE INDEX IF NOT EXISTS idx_games_black ON games(black_id);
         CREATE INDEX IF NOT EXISTS idx_games_date  ON games(date);
         CREATE INDEX IF NOT EXISTS idx_games_eco   ON games(eco);
         CREATE INDEX IF NOT EXISTS idx_players_name    ON players(name_normalized);
         CREATE INDEX IF NOT EXISTS idx_players_fide_id ON players(fide_id);",
    )?;
    conn.execute_batch("SET threads=4;")?;
    Ok(())
}

/// How many games an `index_positions(rebuild)` pass would process: every game
/// for a rebuild, else only those not yet in `positions`. Callers use this to
/// decide whether a fast index is large enough to warrant a safety snapshot (#139).
pub fn pending_position_count(conn: &Connection, rebuild: bool) -> Result<i64> {
    let n = if rebuild {
        conn.query_row("SELECT COUNT(*) FROM games", [], |r| r.get(0))?
    } else {
        conn.query_row(
            "SELECT COUNT(*) FROM games g
             WHERE NOT EXISTS (SELECT 1 FROM positions p WHERE p.game_id = g.id)",
            [],
            |r| r.get(0),
        )?
    };
    Ok(n)
}

/// Build or extend the positions table from PGN already stored in `games`.
///
/// - `rebuild = false` (default): only processes games with no existing positions rows.
/// - `rebuild = true`: clears the table first, then reprocesses every game.
pub fn index_positions(
    conn: &Connection,
    max_position_depth: Option<i16>,
    rebuild: bool,
    fast: bool,
    reporter: &Reporter,
) -> Result<()> {
    if max_position_depth.is_none() {
        // Unmeasured DELETE over a possibly-huge table — indeterminate bar.
        reporter.progress(0, 0, "Clearing positions table…");
        conn.execute_batch("DELETE FROM positions;")?;
        reporter.done("Positions table cleared.");
        return Ok(());
    }

    if rebuild {
        // Dropping the positions table is unmeasured; reset to an indeterminate
        // bar until the measured indexing loop below starts reporting.
        reporter.progress(0, 0, "Rebuilding positions table from scratch…");
        // No `REFERENCES games(id)`: DuckDB implements UPDATE as delete+insert,
        // so an incoming FK breaks `UPDATE games` at scale (player merge,
        // soft-delete). positions is derived data — referential integrity is
        // kept by the import/delete code. Matches the initial schema (schema.rs).
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_positions_hash;
             DROP TABLE IF EXISTS positions;
             CREATE TABLE positions (
                 game_id      UINTEGER,
                 move_number  SMALLINT,
                 zobrist_hash BIGINT,
                 next_move    VARCHAR
             );",
        )?;
    }

    // Count how many games need processing
    let pending: i64 = pending_position_count(conn, rebuild)?;

    if pending == 0 {
        reporter.done("All games are already indexed. Use --rebuild to reprocess with a different depth.");
        return Ok(());
    }

    let depth = max_position_depth.unwrap();
    reporter.log(format!(
        "Indexing positions for {} game(s) (depth: {} half-moves)...",
        pending, depth
    ));

    // No hash index — DuckDB's CREATE INDEX on this column triggers a heap
    // corruption bug in the bundled version regardless of memory or thread
    // settings. DuckDB's vectorized columnar scan handles position lookups
    // fast enough without an index (~0.3s for 30M rows on modern hardware).
    conn.execute_batch("DROP INDEX IF EXISTS idx_positions_hash;")?;

    let pb = reporter.bar_with_eta(pending as u64);

    // Time the fill alone. A guarded run may spend minutes on the safety
    // snapshot first, and the activity panel only shows one "took X" for the
    // whole job — so state the indexing time explicitly (the snapshot reports
    // its own; together they account for the total).
    let started = std::time::Instant::now();
    let insert_result = fill_positions(conn, &pb, reporter, pending as u64, rebuild, max_position_depth, fast);
    let elapsed = started.elapsed();

    pb.finish_and_clear();
    if insert_result.is_ok() && reporter.is_cancelled() {
        reporter.cancelled("Position indexing cancelled — resumes on the next run.");
    } else if insert_result.is_ok() {
        reporter.done(format!(
            "Indexing complete. {} games indexed in {}.",
            crate::progress::thousands(pending),
            crate::progress::short_duration(elapsed),
        ));
    }
    insert_result
}

fn fill_positions(
    conn: &Connection,
    pb: &indicatif::ProgressBar,
    reporter: &Reporter,
    total: u64,
    rebuild: bool,
    max_position_depth: Option<i16>,
    fast: bool,
) -> Result<()> {
    // Incremental runs must skip games already in `positions`. Doing that as a
    // correlated `NOT EXISTS` in *every* read batch re-scans the whole (unindexed,
    // multi-million-row) positions table each time — pathologically slower than a
    // full rebuild, and a single slow batch SELECT also blocks the between-batch
    // cancel check, so the job appears uncancellable (#212). Instead resolve the
    // pending game ids ONCE into a temp table (a single anti-join) and page through
    // it joined to `games` for the PGN — turning N anti-joins into one.
    let select_sql = if rebuild {
        "SELECT id, pgn FROM games WHERE id > ? AND id <= ?"
    } else {
        conn.execute_batch(
            "DROP TABLE IF EXISTS pending_index;
             CREATE TEMP TABLE pending_index AS
                 SELECT g.id FROM games g
                 WHERE NOT EXISTS (SELECT 1 FROM positions p WHERE p.game_id = g.id);",
        )?;
        "SELECT g.id, g.pgn FROM games g JOIN pending_index pi ON pi.id = g.id
         WHERE g.id > ? AND g.id <= ?"
    };

    // Page by FIXED id-windows, not `id > last ORDER BY id LIMIT n` (#245): the
    // old form top-N-scanned the tail of the multi-GB, PGN-bearing games table on
    // EVERY batch (~140 re-scans per full run). A closed window needs no sort and
    // lets DuckDB's id zone maps prune to just that window — one effective pass
    // over the table for the whole run. Sparse windows (dedup-deleted ids,
    // already-indexed games) simply return few/no rows and cost almost nothing.
    let max_id: i64 = conn.query_row("SELECT COALESCE(MAX(id), 0) FROM games", [], |r| r.get(0))?;

    // Parse one 2k-game chunk in parallel — each task gets its own GameVisitor
    // (cheap: just holds max_position_depth).
    let parse_chunk = |chunk: &[(u32, String)]| -> Vec<PositionRow> {
        chunk
            .par_iter()
            .flat_map(|(game_id, pgn)| {
                let repaired = repair_pgn_header_quotes(pgn);
                let mut visitor = GameVisitor::new(max_position_depth);
                let mut reader = Reader::new(std::io::Cursor::new(repaired.as_bytes()));
                match reader.read_game(&mut visitor) {
                    Ok(Some(Some(game))) => game.positions.into_iter().map(|(move_num, hash, next_move)| {
                        PositionRow {
                            game_id: *game_id,
                            move_number: move_num,
                            zobrist_hash: hash,
                            next_move,
                        }
                    }).collect(),
                    _ => vec![],
                }
            })
            .collect()
    };

    let mut lo: i64 = 0;
    'windows: while lo < max_id {
        let hi = lo + INDEX_READ_BATCH as i64;
        let rows: Vec<(u32, String)> = {
            let mut stmt = conn.prepare(select_sql)?;
            stmt.query_map(duckdb::params![lo, hi], |r| {
                Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?))
            })?
            .filter_map(|r| r.ok())
            .collect()
        };
        lo = hi;

        // Cooperative cancellation (#140): stop between windows. Positions
        // already committed stay committed and are simply resumed on the next
        // run (the pending-id set is rebuilt smaller each time).
        if reporter.is_cancelled() {
            break;
        }
        if rows.is_empty() {
            continue;
        }

        // ONE transaction per window (#245) — the fill used to commit per
        // 2k-game chunk (~3,550 commits per full run), and every commit is a WAL
        // flush, which is brutally expensive on Windows. Parsing/progress still
        // happens per chunk so the bar stays smooth; a cancel between chunks
        // commits the chunks appended so far (always whole games), which the
        // next run's pending-set skips.
        if fast {
            let mut app = conn.appender("positions")?;
            for chunk in rows.chunks(INDEX_REPORT_CHUNK) {
                if reporter.is_cancelled() {
                    break;
                }
                for p in parse_chunk(chunk) {
                    app.append_row(duckdb::params![p.game_id, p.move_number, p.zobrist_hash, p.next_move])?;
                }
                pb.inc(chunk.len() as u64);
                reporter.progress(pb.position(), total, format!("Indexed {} / {} games", pb.position(), total));
            }
            app.flush()?;
        } else {
            crate::db::with_tx(conn, || {
                let mut stmt = conn.prepare(
                    "INSERT INTO positions (game_id, move_number, zobrist_hash, next_move) VALUES (?, ?, ?, ?)",
                )?;
                for chunk in rows.chunks(INDEX_REPORT_CHUNK) {
                    if reporter.is_cancelled() {
                        break;
                    }
                    for p in parse_chunk(chunk) {
                        stmt.execute(duckdb::params![p.game_id, p.move_number, p.zobrist_hash, p.next_move])?;
                    }
                    pb.inc(chunk.len() as u64);
                    reporter.progress(pb.position(), total, format!("Indexed {} / {} games", pb.position(), total));
                }
                Ok(())
            })?;
        }
        if reporter.is_cancelled() {
            break 'windows;
        }
    }

    // Free the pending-id temp table (per-connection, and the ConnActor reuses the
    // connection across jobs). Harmless if the run was cancelled mid-way.
    if !rebuild {
        conn.execute_batch("DROP TABLE IF EXISTS pending_index;")?;
    }
    Ok(())
}

/// `max_position_depth` — None = skip position indexing,
/// Some(n) = index positions up to half-move n.
/// `reindex_threshold` — bulk-mode override: `0` forces bulk (drop the games
/// indexes + defer position indexing); any other value lets bulk mode be chosen
/// automatically from the total download size (`BULK_MODE_BYTES`), so the
/// decision self-adjusts to a source's per-item volume instead of a raw item
/// count (#145).
/// Whether a pending source import will run in bulk mode (large enough that
/// `import` drops indexes + uses the Appender). Mirrors the size logic below so
/// the daemon can snapshot-guard a bulk import (#82) before calling `import`.
/// `false` when nothing is pending.
pub fn source_import_is_bulk(
    conn: &Connection,
    dir: &Path,
    source_key: &str,
    reindex_threshold: usize,
) -> Result<bool> {
    let mut stmt = conn.prepare(
        "SELECT filename FROM source_items
         WHERE source_key = ? AND downloaded = TRUE AND imported = FALSE",
    )?;
    let total_bytes: u64 = stmt
        .query_map(duckdb::params![source_key], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .map(|f| std::fs::metadata(dir.join(&f)).map(|m| m.len()).unwrap_or(0))
        .sum();
    Ok(bulk_mode_for_size(total_bytes, reindex_threshold))
}

pub fn import(
    conn: &Connection,
    dir: &Path,
    source_key: &str,
    collection: &str,
    max_position_depth: Option<i16>,
    reindex_threshold: usize,
    fast: bool,
    skip_dedup: bool,
    reporter: &Reporter,
) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT id, filename FROM source_items
         WHERE source_key = ? AND downloaded = TRUE AND imported = FALSE ORDER BY id",
    )?;

    let issues: Vec<(i32, String)> = stmt
        .query_map(duckdb::params![source_key], |row| Ok((row.get(0)?, row.get(1)?)))?
        .filter_map(|r| r.ok())
        .collect();

    if issues.is_empty() {
        reporter.done("No new issues to import.");
        return Ok(0);
    }

    // Decide bulk vs inline by total download size (≈ games), not item count, so a
    // few large Lichess monthly packages defer like many small TWIC weekly ones (#145).
    let total_bytes: u64 = issues
        .iter()
        .map(|(_, f)| std::fs::metadata(dir.join(f)).map(|m| m.len()).unwrap_or(0))
        .sum();
    let bulk_mode = bulk_mode_for_size(total_bytes, reindex_threshold);
    // A size-triggered bulk import always uses the fast Appender path: for large
    // databases (10M+ games) the transactional prepared-INSERT path is far too
    // slow. Couple it to bulk_mode so every large import gets it regardless of
    // the `fast` flag the caller passed (#154).
    let fast = fast || bulk_mode;

    reporter.log(format!("Importing {} issue(s)...", issues.len()));
    // The init below (dropping indexes on a large DB, opening/decompressing a bulk
    // archive) runs before the first byte-progress arrives. Without this the bar
    // would sit at the previous stage's final value — e.g. a download that ended
    // at 100% — reading as "stuck at 100%". Emitting total=0 switches the GUI to
    // its indeterminate (animated) bar until real progress starts (#—).
    reporter.progress(0, 0, format!("Preparing to import {} file(s)…", issues.len()));
    if bulk_mode {
        reporter.log("Bulk mode: indexes dropped for faster import. Positions skipped.");
        drop_bulk_indexes(conn)?;
    } else if let Some(depth) = max_position_depth {
        reporter.log(format!("Position indexing enabled (depth: {} half-moves).", depth));
    }

    let total = issues.len() as u64;
    // Overall progress in fixed-point units so within-issue byte progress and the
    // per-issue count share one monotonic bar (see PROGRESS_UNITS_PER_ISSUE).
    let total_units = total * PROGRESS_UNITS_PER_ISSUE;
    let pb = reporter.bar(total);
    let mut completed = 0u64;
    // Grand totals across all issues, for a meaningful final `done` message
    // (e.g. "12,748 games imported into Ajedrez OTB") instead of "Import complete".
    let (mut tot_imported, mut tot_dups, mut tot_ns, mut tot_window) = (0usize, 0usize, 0usize, 0usize);

    let small = is_small_import(total_bytes, bulk_mode);
    let mut ctx = ImportContext::new(conn, skip_dedup, small)?;
    let collection_id = upsert_collection(conn, collection)?;
    let window = crate::sources::window(conn, source_key)?;
    if let Some(desc) = window.describe() {
        reporter.log(format!("Importing {desc}."));
    }

    // Per-issue failures (e.g. a corrupt/truncated archive) are collected and
    // warned about, not treated as terminal — the run continues and reports what
    // to retry (#133).
    let mut failed: Vec<i32> = Vec::new();
    let import_result = (|| -> Result<()> {
        for (issue_id, filename) in &issues {
            // Cooperative cancellation (#157): stop between issues. Each issue is
            // committed on its own, so a partial run leaves a consistent database
            // (imported issues stay marked; the rest re-import on the next sync).
            if reporter.is_cancelled() {
                reporter.log("Import cancelled.");
                break;
            }
            pb.set_message(format!("issue {}", issue_id));

            let zip_path = dir.join(filename);
            if !zip_path.exists() {
                let msg = format!("  Zip not found: {}", zip_path.display());
                pb.println(&msg);
                reporter.log(&msg);
                pb.inc(1);
                completed += 1;
                continue;
            }

            // A monthly archive names its month, and most of its games may carry
            // no date of their own (Lichess broadcasts) — see
            // `ImportContext::fallback_date`.
            ctx.fallback_date = month_from_filename(filename).map(|m| format!("{m}-??"));

            let effective_depth = if bulk_mode { None } else { max_position_depth };
            let progress_base = completed * PROGRESS_UNITS_PER_ISSUE;
            // "File i of n" (1-based) with the games from earlier files as the
            // base, so the live count is cumulative across files, not per-file.
            let label = ProgressLabel {
                file_index: completed as usize + 1,
                file_count: issues.len(),
                games_base: tot_imported as u64,
            };
            match import_issue(conn, *issue_id, collection_id, "public", &zip_path, effective_depth, &mut ctx, fast, &window, progress_base, total_units, label, reporter) {
                // A single huge issue (one Ajedrez .7z is the whole database) can be
                // cancelled mid-stream — `import_issue` then returns partial counts.
                // Do NOT mark it imported: leave imported=FALSE so a re-sync
                // re-imports it, and its opening `DELETE FROM games WHERE issue_id`
                // clears the partial rows. Marking it here would record a truncated
                // import as complete (#157).
                Ok(_) if reporter.is_cancelled() => {
                    let msg = format!("  Issue {}: cancelled mid-import — left unimported, will re-import on next sync.", issue_id);
                    pb.println(&msg);
                    reporter.log(&msg);
                    break;
                }
                Ok((imported, skipped_dups, skipped_ns, skipped_window)) => {
                    conn.execute(
                        "UPDATE source_items SET imported = TRUE, imported_at = NOW(), game_count = ? WHERE id = ?",
                        duckdb::params![imported as i32, issue_id],
                    )?;
                    add_issue_to_collection(conn, *issue_id, collection_id)?;
                    tot_imported += imported; tot_dups += skipped_dups; tot_ns += skipped_ns; tot_window += skipped_window;
                    let msg = format!("  Issue {}: {}", issue_id, import_summary(imported, skipped_dups, skipped_ns, skipped_window));
                    pb.println(&msg);
                    reporter.log(&msg);
                }
                Err(e) => {
                    // A single bad issue (corrupt/truncated archive, parse error)
                    // must not abort the run or emit a terminal `error` event: an
                    // `error` event flips the job status to failed, so streaming
                    // clients (the CLI, the activity dashboard) bail even though
                    // the rest imports fine. Warn and continue; the issue stays
                    // imported=FALSE so a re-sync (with a fresh download) retries
                    // it. (#133 — mirrors the download loop's warn-don't-error.)
                    failed.push(*issue_id);
                    let msg = format!("  Issue {}: skipped — {}", issue_id, e);
                    pb.println(&msg);
                    reporter.log(&msg);
                }
            }

            pb.inc(1);
            completed += 1;
            // Report on the same units frame as the within-issue byte progress so
            // the bar stays monotonic, and reuse the same message style (cumulative
            // count, "file i of n") so the boundary doesn't flip to a different
            // format for a frame.
            let boundary = ProgressLabel {
                file_index: completed as usize,
                file_count: total as usize,
                games_base: tot_imported as u64,
            };
            reporter.progress(completed * PROGRESS_UNITS_PER_ISSUE, total_units, boundary.message(0));
        }
        Ok(())
    })();

    if !failed.is_empty() {
        let ids = failed.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ");
        let msg = format!(
            "{} issue(s) skipped due to errors, left unimported — re-run to retry: {}",
            failed.len(),
            ids
        );
        pb.println(&msg);
        reporter.log(&msg);
    }

    if bulk_mode {
        // These post-import steps are unmeasured and can run for a while on a
        // large DB. Emit an indeterminate-progress event (total=0) so the activity
        // panel shows "Rebuilding…"/"Updating…" with a working pulse instead of a
        // frozen "100%" until the job finally emits `done` (#147-style).
        reporter.progress(0, 0, "Rebuilding database indexes…".to_string());
        pb.set_message("Rebuilding indexes…");
        recreate_bulk_indexes(conn)?;
        let msg = "  Run:  chess-db index-positions  to build the positions index.";
        pb.println(msg);
        reporter.log(msg);
    }

    reporter.progress(0, 0, "Updating player game counts…".to_string());
    pb.set_message("Updating player game counts…");
    if small {
        let items: Vec<i32> = issues.iter().map(|(id, _)| *id).collect();
        crate::db::queries::recalculate_game_counts_for_items(conn, &items)?;
    } else {
        crate::db::queries::recalculate_game_counts(conn)?;
    }

    pb.finish_and_clear();
    let done_msg = format!(
        "{} into {}.",
        import_summary(tot_imported, tot_dups, tot_ns, tot_window),
        collection,
    );
    reporter.done(&done_msg);
    import_result.map(|()| tot_imported)
}

/// Import arbitrary PGN files from a single file or a directory of `.pgn` files,
/// skipping files already recorded in the issues table.
///
/// Games are added to `spec.collection` (created if missing) and inserted with
/// `spec.visibility`. Dedup-skipped existing games are also tagged into the
/// collection; if `spec.visibility == 'public'` they are also ratcheted up.
/// `spec.on_duplicate` controls duplicate handling: "skip" (default;
/// fingerprint check), "always" (insert all), "replace" (not yet implemented).
pub fn import_pgn(
    conn: &Connection,
    path: &Path,
    max_position_depth: Option<i16>,
    reindex_threshold: usize,
    fast: bool,
    skip_dedup: bool,
    spec: &ImportSpec,
    reporter: &Reporter,
) -> Result<()> {
    let effective_skip_dedup = match spec.on_duplicate.as_str() {
        "skip" => skip_dedup,
        "always" => true,
        "replace" => anyhow::bail!("--on-duplicate=replace is not implemented yet"),
        other => anyhow::bail!("invalid --on-duplicate value: {}", other),
    };
    let visibility: &'static str = match spec.visibility.as_str() {
        "public" => "public",
        "private" => "private",
        other => anyhow::bail!("invalid visibility: {}", other),
    };

    let collection_id = upsert_collection(conn, &spec.collection)?;
    // The games imported get ids above this one: their Study tags (a
    // backup's) are looked for among them only.
    let last_id: u32 = conn.query_row("SELECT COALESCE(MAX(id), 0) FROM games", [], |r| r.get(0))?;

    let pgn_files = collect_pgn_files(path)?;

    if pgn_files.is_empty() {
        reporter.done(format!("No PGN files found in {}.", path.display()));
        return Ok(());
    }

    // Load already-imported filenames
    let imported_filenames: std::collections::HashSet<String> = {
        let mut stmt = conn.prepare(
            "SELECT filename FROM source_items WHERE imported = TRUE AND filename IS NOT NULL",
        )?;
        stmt.query_map([], |r| r.get(0))?
            .filter_map(|r| r.ok())
            .collect()
    };

    let pending: Vec<_> = pgn_files
        .into_iter()
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| !imported_filenames.contains(n))
                .unwrap_or(false)
        })
        .collect();

    if pending.is_empty() {
        reporter.done(format!("All PGN files at {} are already imported.", path.display()));
        return Ok(());
    }

    // Size-based bulk decision (#145): a single multi-GB PGN (1 file, so never
    // over an item-count threshold) now correctly defers instead of indexing inline.
    let total_bytes: u64 = pending
        .iter()
        .map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))
        .sum();
    let bulk_mode = bulk_mode_for_size(total_bytes, reindex_threshold);
    // Large imports always use the fast Appender path (see `import` above): the
    // transactional INSERT path can't keep up with a multi-million-game file.
    let fast = fast || bulk_mode;

    reporter.log(format!("Importing {} PGN file(s)...", pending.len()));
    if bulk_mode {
        reporter.log("Bulk mode: indexes dropped for faster import. Positions skipped.");
        drop_bulk_indexes(conn)?;
    } else if let Some(depth) = max_position_depth {
        reporter.log(format!("Position indexing enabled (depth: {} half-moves).", depth));
    }

    let total = pending.len() as u64;
    let mp = if reporter.is_json() { None } else { Some(MultiProgress::new()) };
    let pb = if let Some(ref mp) = mp {
        mp.add(reporter.bar(total))
    } else {
        reporter.bar(total)
    };
    let mut completed = 0u64;
    // Grand totals across all files, for the final `done` message.
    let (mut tot_imported, mut tot_dups, mut tot_ns, mut tot_window) = (0usize, 0usize, 0usize, 0usize);

    // Allocate issue IDs above the TWIC range (TWIC issues are ~1–1500)
    let mut next_issue_id: i32 = {
        let max_id: Option<i64> = conn
            .query_row("SELECT MAX(id) FROM source_items", [], |r| r.get(0))
            .unwrap_or(None);
        (max_id.unwrap_or(0) as i32).max(1_000_000) + 1
    };

    let small = is_small_import(total_bytes, bulk_mode);
    let mut ctx = ImportContext::new(conn, effective_skip_dedup, small)?;
    // The source items this run fills, for the recount of a small import.
    let mut run_items: Vec<i32> = Vec::new();

    let import_result = (|| -> Result<()> {
        for path in &pending {
            let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            pb.set_message(filename.to_string());

            // Reuse an existing interrupted issue for this filename if one exists,
            // so we always clean up the right games and never accumulate orphaned rows.
            let issue_id: i32 = {
                let existing: Option<i32> = conn
                    .query_row(
                        "SELECT id FROM source_items WHERE filename = ? AND imported = FALSE LIMIT 1",
                        duckdb::params![filename],
                        |r| r.get(0),
                    )
                    .ok();
                if let Some(id) = existing {
                    id
                } else {
                    let id = next_issue_id;
                    next_issue_id += 1;
                    conn.execute(
                        "INSERT INTO source_items (id, source_key, external_id, filename, downloaded, imported, game_count)
                         VALUES (?, 'manual', ?, ?, TRUE, FALSE, NULL)",
                        duckdb::params![id, filename, filename],
                    )?;
                    id
                }
            };

            run_items.push(issue_id);

            // Remove any games from a previous interrupted run of this file.
            conn.execute("DELETE FROM games WHERE issue_id = ?", duckdb::params![issue_id])?;

            // Open the input as a streaming PGN source, transparently
            // decompressing .zip / .zst / .7z. `_tmp` (a staged temp .pgn for
            // archive inputs) is held for the rest of this iteration and removed
            // on drop, after the import below completes.
            let (reader, _tmp, prog_size, bytes_read) = match open_import_reader(path) {
                Ok(t) => t,
                Err(e) => {
                    let msg = format!("  {}: read error: {}", filename, e);
                    pb.println(&msg);
                    reporter.error(&msg);
                    pb.inc(1);
                    completed += 1;
                    continue;
                }
            };

            let file_pb = if !reporter.is_json() && prog_size >= LARGE_FILE_THRESHOLD {
                if let Some(ref mp) = mp {
                    let fpb = mp.insert_before(&pb, ProgressBar::new(prog_size));
                    fpb.set_style(progress::byte_bar_style());
                    Some(fpb)
                } else {
                    None
                }
            } else {
                None
            };

            // Stream rather than read into memory, so a multi-GB PGN imports in
            // bounded memory (#95). Wrap the reader in the byte-progress bar (if
            // any) so it advances as the parser consumes bytes.
            let src: Box<dyn Read> = match file_pb.as_ref() {
                Some(fpb) => Box::new(fpb.wrap_read(reader)),
                None => reader,
            };

            let effective_depth = if bulk_mode { None } else { max_position_depth };
            // Manual PGN imports are not date-filtered (unbounded window).
            let manual_window = crate::sources::DateWindow::default();
            let label = ProgressLabel { file_index: 1, file_count: 1, games_base: 0 };
            match process_pgn_stream(conn, issue_id, collection_id, visibility, spec.platform.as_deref(), src, effective_depth, &mut ctx, fast, &manual_window, prog_size, &bytes_read, 0, PROGRESS_UNITS_PER_ISSUE, label, reporter) {
                Ok((imported, skipped_dups, skipped_ns, skipped_window)) => {
                    conn.execute(
                        "UPDATE source_items SET imported = TRUE, imported_at = NOW(), game_count = ? WHERE id = ?",
                        duckdb::params![imported as i32, issue_id],
                    )?;
                    add_issue_to_collection(conn, issue_id, collection_id)?;
                    tot_imported += imported; tot_dups += skipped_dups; tot_ns += skipped_ns; tot_window += skipped_window;
                    let msg = format!("  {}: {}", filename, import_summary(imported, skipped_dups, skipped_ns, skipped_window));
                    pb.println(&msg);
                    reporter.log(&msg);
                }
                Err(e) => {
                    let msg = format!("  {}: error: {}", filename, e);
                    pb.println(&msg);
                    reporter.error(&msg);
                }
            }

            if let Some(fpb) = file_pb {
                fpb.finish_and_clear();
            }

            pb.inc(1);
            completed += 1;
            reporter.progress(completed, total, format!("Imported {} / {} files", completed, total));
        }
        Ok(())
    })();

    if bulk_mode {
        // These post-import steps are unmeasured and can run for a while on a
        // large DB. Emit an indeterminate-progress event (total=0) so the activity
        // panel shows "Rebuilding…"/"Updating…" with a working pulse instead of a
        // frozen "100%" until the job finally emits `done` (#147-style).
        reporter.progress(0, 0, "Rebuilding database indexes…".to_string());
        pb.set_message("Rebuilding indexes…");
        recreate_bulk_indexes(conn)?;
        let msg = "  Run:  chess-db index-positions  to build the positions index.";
        pb.println(msg);
        reporter.log(msg);
    }

    reporter.progress(0, 0, "Updating player game counts…".to_string());
    pb.set_message("Updating player game counts…");
    if small {
        crate::db::queries::recalculate_game_counts_for_items(conn, &run_items)?;
    } else {
        crate::db::queries::recalculate_game_counts(conn)?;
    }

    // A backup's games bring their place on the Study board back.
    if import_result.is_ok() {
        let n = crate::study::adopt_tags(conn, last_id)?;
        if n > 0 {
            reporter.log(format!("{n} game(s) back on the Analysis page."));
        }
    }

    pb.finish_and_clear();
    let done_msg = format!(
        "{} into {}.",
        import_summary(tot_imported, tot_dups, tot_ns, tot_window),
        spec.collection,
    );
    reporter.done(&done_msg);
    import_result
}

/// Shared mutable state across all files in a single import run.
struct ImportContext {
    player_cache: HashMap<String, u32>,
    fide_id_cache: HashMap<u32, u32>,
    /// player_id → known FIDE ID. Used to detect when an existing player row
    /// is missing a FIDE ID that a subsequent game's tags now provide, so we
    /// can back-fill it instead of silently dropping the new ID.
    player_fide_id: HashMap<u32, u32>,
    next_player_id: u32,
    next_game_id: u32,
    /// Fingerprint → game_id of games already in the DB or inserted during this run.
    /// Used both to skip duplicate inserts AND to look up the matching id so the
    /// existing game can be added to the current import's collection.
    seen_this_run: HashMap<u64, u32>,
    /// ChessBase GameId → game_id (same dual purpose as seen_this_run).
    seen_chessbase_ids: HashMap<i64, u32>,
    /// When set, insert every game without any dedup — no fingerprinting, no
    /// growing in-memory fingerprint map — because a single background
    /// `dedup_games` pass cleans up afterwards. Bulk loads use this to keep dedup
    /// off the import's critical path (#131/#154).
    skip_dedup: bool,
    /// Set in a small import, which finds duplicates game by game. None when
    /// every fingerprint was loaded up front.
    lazy: Option<LazyDedup>,
    /// Player ids from this one up are created by this run, so no earlier game
    /// can be theirs.
    first_new_player_id: u32,
    /// Date for games that carry none, set per file: the month of a monthly
    /// archive, as "YYYY-MM-??" (see `GameVisitor::fallback_date`). None for
    /// files whose name says nothing about when their games were played.
    fallback_date: Option<String>,
}

impl ImportContext {
    /// `lazy_dedup`: find duplicates game by game (`load_white`) instead of
    /// loading every recent game's fingerprint now.
    fn new(conn: &Connection, skip_dedup: bool, lazy_dedup: bool) -> Result<Self> {
        let spinner = ProgressBar::new_spinner();
        spinner.set_style(progress::spinner_style());
        spinner.set_message("Initialising...");
        spinner.tick();
        spinner.enable_steady_tick(std::time::Duration::from_millis(80));

        let mut player_cache: HashMap<String, u32> = HashMap::new();
        // Allocate above the persistent high-water mark, not MAX(id): ids freed
        // by player merges / game dedup must never be reissued (#249) — stale
        // references (client-stored players, collection members) would silently
        // rebind to the new owner.
        let next_player_id: u32 = crate::db::ids::next_id(conn, "players")?;
        let next_game_id: u32 = crate::db::ids::next_id(conn, "games")?;

        {
            let mut pstmt = conn.prepare("SELECT id, name_normalized, platform FROM players")?;
            let rows = pstmt.query_map([], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))?;
            for row in rows.flatten() {
                player_cache.insert(player_key(row.2.as_deref(), &row.1), row.0);
            }
        }

        let mut fide_id_cache: HashMap<u32, u32> = HashMap::new();
        let mut player_fide_id: HashMap<u32, u32> = HashMap::new();
        {
            let mut pstmt = conn.prepare(
                "SELECT id, fide_id FROM players WHERE fide_id IS NOT NULL",
            )?;
            let rows = pstmt.query_map([], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, u32>(1)?)))?;
            for row in rows.flatten() {
                fide_id_cache.insert(row.1, row.0);
                player_fide_id.insert(row.0, row.1);
            }
        }

        let mut seen_this_run: HashMap<u64, u32> = HashMap::new();
        let mut seen_chessbase_ids: HashMap<i64, u32> = HashMap::new();

        if !skip_dedup {
            if !lazy_dedup {
                // A slice of ids at a time, so only that slice's rows are held
                // while they are hashed (the primary key keeps each query to
                // its own part of the table).
                let (lo, hi): (Option<u32>, Option<u32>) =
                    conn.query_row("SELECT MIN(id), MAX(id) FROM games", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
                if let (Some(lo), Some(hi)) = (lo, hi) {
                    let mut pstmt = conn.prepare(&format!("{KNOWN_GAMES_SQL} AND id BETWEEN ? AND ?"))?;
                    let mut from = lo as u64;
                    while from <= hi as u64 {
                        let to = (from + KNOWN_GAMES_ID_SLICE - 1).min(hi as u64);
                        let rows = pstmt.query_map(duckdb::params![from, to], |r| {
                            Ok((
                                r.get::<_, u32>(0)?,
                                r.get::<_, u32>(1)?,
                                r.get::<_, u32>(2)?,
                                r.get::<_, Option<String>>(3)?,
                                r.get::<_, Option<String>>(4)?,
                                r.get::<_, String>(5)?,
                                r.get::<_, i16>(6)?,
                            ))
                        })?;
                        for (id, white_id, black_id, date, result, opening_line, move_count) in rows.flatten() {
                            let fp = game_fingerprint(white_id, black_id, date.as_deref(), result.as_deref(), &opening_line, move_count);
                            seen_this_run.insert(fp, id);
                        }
                        from = to + 1;
                    }
                }
            }

            // A database built from ChessBase exports carries a GameId on
            // millions of games: a small import looks its own few up instead
            // (`load_chessbase_id`).
            if !lazy_dedup {
                let mut pstmt = conn.prepare(
                    "SELECT id, chessbase_id FROM games
                     WHERE chessbase_id IS NOT NULL
                     AND issue_id IN (
                         SELECT id FROM source_items
                         WHERE imported = TRUE
                         AND imported_at > CAST(NOW() AS TIMESTAMP) - INTERVAL '1 year'
                     )
                     AND deleted_at IS NULL",
                )?;
                let rows = pstmt.query_map([], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, i64>(1)?)))?;
                for row in rows.flatten() {
                    let (id, cbid) = row;
                    seen_chessbase_ids.insert(cbid, id);
                }
            }
        }

        spinner.finish_with_message(if skip_dedup {
            format!("Initialised: {} players. Duplicate detection disabled.", player_cache.len())
        } else {
            format!(
                "Initialised: {} players, {} game fingerprints loaded.",
                player_cache.len(),
                seen_this_run.len()
            )
        });

        let lazy = if lazy_dedup && !skip_dedup { Some(LazyDedup::new(conn)?) } else { None };

        Ok(Self {
            player_cache,
            fide_id_cache,
            player_fide_id,
            next_player_id,
            next_game_id,
            seen_this_run,
            seen_chessbase_ids,
            skip_dedup,
            lazy,
            first_new_player_id: next_player_id,
            fallback_date: None,
        })
    }

    /// In a small import, find the known game with this ChessBase GameId — the
    /// one the up-front load would have put in `seen_chessbase_ids`. Does
    /// nothing when everything was loaded up front, or the id is already known.
    fn load_chessbase_id(&mut self, conn: &Connection, cbid: i64) -> Result<()> {
        let Some(lazy) = self.lazy.as_ref() else { return Ok(()) };
        if self.seen_chessbase_ids.contains_key(&cbid) {
            return Ok(());
        }
        // One indexed condition, as in `load_white`.
        let mut stmt = conn.prepare_cached(
            "SELECT id, issue_id FROM games WHERE chessbase_id = ? AND deleted_at IS NULL ORDER BY id",
        )?;
        let rows = stmt.query_map(duckdb::params![cbid], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, Option<i32>>(1)?)))?;
        for (id, item) in rows.flatten() {
            if item.is_some_and(|i| lazy.items.contains(&i)) {
                self.seen_chessbase_ids.insert(cbid, id);
            }
        }
        Ok(())
    }

    /// In a small import, load the fingerprints of the games this player
    /// already has as White — once per player. A fingerprint includes the white
    /// player's id, so no other game could match one of theirs. Does nothing
    /// when everything was loaded up front.
    fn load_white(&mut self, conn: &Connection, white_id: u32) -> Result<()> {
        let Some(lazy) = self.lazy.as_mut() else { return Ok(()) };
        if white_id >= self.first_new_player_id || !lazy.whites.insert(white_id) {
            return Ok(());
        }
        // Kept to the one indexed condition: with a second one (the black
        // player, or the source items as a subquery) DuckDB scans the table.
        let mut stmt = conn.prepare_cached(
            "SELECT id, issue_id, black_id, date, result, opening_line, move_count
             FROM games WHERE white_id = ? AND deleted_at IS NULL",
        )?;
        let rows = stmt.query_map(duckdb::params![white_id], |r| {
            Ok((
                r.get::<_, u32>(0)?,
                r.get::<_, Option<i32>>(1)?,
                r.get::<_, u32>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i16>(6)?,
            ))
        })?;
        for (id, item, black_id, date, result, opening_line, move_count) in rows.flatten() {
            if item.is_some_and(|i| lazy.items.contains(&i)) {
                let fp = game_fingerprint(white_id, black_id, date.as_deref(), result.as_deref(), &opening_line, move_count);
                self.seen_this_run.insert(fp, id);
            }
        }
        Ok(())
    }
}

fn game_fingerprint(
    white_id: u32,
    black_id: u32,
    date: Option<&str>,
    result: Option<&str>,
    opening_line: &str,
    move_count: i16,
) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    white_id.hash(&mut h);
    black_id.hash(&mut h);
    date.hash(&mut h);
    result.hash(&mut h);
    opening_line.hash(&mut h);
    move_count.hash(&mut h);
    h.finish()
}

#[allow(clippy::too_many_arguments)]
fn import_issue(
    conn: &Connection,
    issue_id: i32,
    collection_id: i32,
    visibility: &'static str,
    zip_path: &Path,
    max_position_depth: Option<i16>,
    ctx: &mut ImportContext,
    fast: bool,
    window: &crate::sources::DateWindow,
    // This issue's slice of the overall progress bar (see PROGRESS_UNITS_PER_ISSUE).
    progress_base: u64,
    progress_total: u64,
    label: ProgressLabel,
    reporter: &Reporter,
) -> Result<(usize, usize, usize, usize)> {
    // Delete any games written during a previous interrupted run of this issue.
    conn.execute("DELETE FROM games WHERE issue_id = ?", duckdb::params![issue_id])?;
    // Decompress the issue to memory, then stream it back through a CountingReader
    // so the importer reports real byte progress within this issue's slice of the
    // bar — a big Ajedrez .7z part then advances smoothly instead of the bar
    // freezing between per-file steps.
    let pgn_bytes = extract_pgn(zip_path)?;
    let byte_total = pgn_bytes.len() as u64;
    let counter = Arc::new(AtomicU64::new(0));
    let counted = CountingReader { inner: std::io::Cursor::new(pgn_bytes), count: counter.clone() };
    process_pgn_stream(
        conn,
        issue_id,
        collection_id,
        visibility,
        None,
        Box::new(counted),
        max_position_depth,
        ctx,
        fast,
        window,
        byte_total,
        &counter,
        progress_base,
        progress_total,
        label,
        // `sub_step` shares the parent's sink (so progress flows to the activity
        // bar) and its cancel flag (so the per-batch cancel check can still stop a
        // huge single-file import mid-stream, #157), while muting terminal `done`.
        &reporter.sub_step(),
    )
}

/// Repair PGN header lines that contain unescaped double-quotes in tag values.
///
/// The original visitor bug stored values verbatim without escaping `"` or `\`.
/// This function is idempotent: already-escaped `\"` sequences are preserved.
fn repair_pgn_header_quotes(pgn: &str) -> std::borrow::Cow<'_, str> {
    let split = pgn.find("\n\n").unwrap_or(pgn.len());
    let headers = &pgn[..split];

    // Fast path: no unescaped interior quotes.
    // An interior unescaped quote shows up as `"` followed by anything other than `]`
    // within a tag line, or as `""` anywhere.
    let needs_repair = headers.lines().any(|line| {
        if let (Some(fq), true) = (line.find('"'), line.ends_with(']')) {
            // everything between first " and last "]"
            let inner = &line[fq + 1..line.len() - 2]; // skip opening " and closing "]
            inner.contains('"')
        } else {
            false
        }
    });

    if !needs_repair {
        return std::borrow::Cow::Borrowed(pgn);
    }

    let mut result = String::with_capacity(pgn.len() + 64);
    for line in headers.lines() {
        result.push_str(&repair_header_line(line));
        result.push('\n');
    }
    result.push_str(&pgn[split..]);
    std::borrow::Cow::Owned(result)
}

/// Re-escape the value portion of a single PGN header line.
/// Input:  `[Event "Mannheim "Zaragoza" 3Meistertunier"]`
/// Output: `[Event "Mannheim \"Zaragoza\" 3Meistertunier"]`
fn repair_header_line(line: &str) -> String {
    // Must look like [TagName "..."]
    if !line.starts_with('[') || !line.ends_with(']') {
        return line.to_string();
    }
    let inner = &line[1..line.len() - 1]; // strip outer [ ]
    if let Some(first_q) = inner.find('"') {
        if inner.ends_with('"') {
            let tag_part = &inner[..first_q]; // "TagName "
            let raw_value = &inner[first_q + 1..inner.len() - 1];
            if raw_value.contains('"') {
                // Escape unescaped quotes (already-escaped ones are preserved).
                let escaped = escape_tag_value(raw_value);
                return format!("[{}\"{}\"]\n", tag_part, escaped)
                    .trim_end_matches('\n')
                    .to_string();
            }
        }
    }
    line.to_string()
}

/// Escape `"` and `\` in a PGN string token value, idempotent for already-escaped content.
fn escape_tag_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 8);
    let mut chars = value.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                out.push('\\');
                // Preserve existing escape sequence (e.g. \" or \\)
                if let Some(&next) = chars.peek() {
                    out.push(next);
                    chars.next();
                }
            }
            '"' => out.push_str("\\\""),
            other => out.push(other),
        }
    }
    out
}

/// The month a file's name claims, as "YYYY-MM" — `lichess_db_broadcast_2026-02.pgn.zst`
/// is February 2026. Names without one (TWIC's `twic1663g.zip`, Ajedrez's
/// `AJ-OTB-PGN-000.7z`) yield None, and their games keep whatever dates they carry.
fn month_from_filename(filename: &str) -> Option<String> {
    let bytes = filename.as_bytes();
    for start in 0..bytes.len().saturating_sub(6) {
        // Windows of exactly "YYYY-MM"; anything else moves the window on.
        let Some(candidate) = filename.get(start..start + 7) else { continue };
        let Some((y, m)) = candidate.split_once('-') else { continue };
        let (Ok(year), Ok(month)) = (y.parse::<u32>(), m.parse::<u32>()) else { continue };
        if y.len() == 4 && m.len() == 2 && (1..=12).contains(&month) && (1000..=3000).contains(&year) {
            return Some(candidate.to_string());
        }
    }
    None
}

/// Imports a single PGN payload.
///
/// `collection_id`: the collection this import targets. Existing games matched
/// by fingerprint or chessbase_id are added to this collection so the same game
/// can live in multiple collections (e.g. a TWIC game also ending up in
/// "My games" when re-imported from a personal PGN).
///
/// `visibility`: 'public' or 'private'. New rows get this; on dedup-skip into
/// a public import, the existing row's visibility is ratcheted up (private →
/// public). No auto-downgrade.
#[allow(clippy::too_many_arguments)]
fn process_pgn_stream(
    conn: &Connection,
    issue_id: i32,
    collection_id: i32,
    visibility: &'static str,
    // The games' platform when they come from an online account (see ImportSpec).
    platform: Option<&str>,
    src: Box<dyn Read>,
    max_position_depth: Option<i16>,
    ctx: &mut ImportContext,
    fast: bool,
    window: &crate::sources::DateWindow,
    // Byte-based progress: `byte_total` is the size the caller's CountingReader
    // measures against (0 = unknown → fall back to a live game count), and
    // `bytes_read` is that reader's shared counter. Lets the activity bar show a
    // real % (and ETA) instead of a fixed indeterminate placeholder (#158).
    byte_total: u64,
    bytes_read: &AtomicU64,
    // Overall-progress frame: this issue occupies the units
    // [progress_base, progress_base + PROGRESS_UNITS_PER_ISSUE) of a bar whose
    // full span is `progress_total`. So a multi-file bulk import (Ajedrez's parts)
    // advances one smooth bar across every file instead of a per-file reset. The
    // single-file path passes (0, PROGRESS_UNITS_PER_ISSUE) — just this file's
    // byte fraction, unchanged from before the frame existed.
    progress_base: u64,
    progress_total: u64,
    // Cumulative-count + "file X of Y" context for the progress message.
    label: ProgressLabel,
    reporter: &Reporter,
) -> Result<(usize, usize, usize, usize)> {
    // Comments, NAGs and variations are preserved by the visitor (see
    // GameVisitor) and stored in the game's movetext, so the PGN is parsed
    // as-is — no pre-stripping. `src` is read game-by-game, so a multi-GB file
    // never lands in memory (#95); the byte-progress CountingReader is applied by
    // the caller (open_import_reader) before the reader is handed in.
    let mut visitor = GameVisitor::with_fallback_date(max_position_depth, ctx.fallback_date.clone());
    let mut reader = Reader::new(LineCountingReader::new(src));

    let mut game_batch: Vec<GameRow> = Vec::with_capacity(BATCH_SIZE);
    let mut position_batch: Vec<PositionRow> = Vec::with_capacity(BATCH_SIZE * 40);
    let mut total_games = 0usize;
    let mut skipped_games = 0usize;
    // Duplicates whose existing game took this copy's comments and variations.
    let mut upgraded_games = 0usize;
    let mut skipped_nonstandard = 0usize;
    let mut skipped_window = 0usize;
    let window_unbounded = window.is_unbounded();
    let mut new_players: Vec<NewPlayer> = Vec::new();
    let mut player_fide_backfill: Vec<(u32, u32)> = Vec::new();

    loop {
        let result = match reader.read_game(&mut visitor) {
            Ok(None) => break,
            Ok(Some(r)) => r,
            Err(e) => {
                let line = reader.into_inner().line();
                return Err(anyhow::anyhow!("{} (line {})", e, line));
            }
        };
        let game = match result {
            Some(g) => g,
            None => continue,
        };

        // Skip Chess960 and mid-game fragment games.
        if game.non_standard {
            skipped_nonstandard += 1;
            continue;
        }

        // Skip games outside this source's configured date window (B1). Cheap
        // no-op when the window is unbounded (the default).
        if !window_unbounded && !window.admits(game.date.as_deref()) {
            skipped_window += 1;
            continue;
        }

        let white_name = match &game.white {
            Some(n) if !n.is_empty() => n.clone(),
            _ => continue,
        };
        let black_name = match &game.black {
            Some(n) if !n.is_empty() => n.clone(),
            _ => continue,
        };

        let white_id = get_or_create_player(
            &mut ctx.player_cache,
            &mut ctx.fide_id_cache,
            &mut ctx.player_fide_id,
            &mut ctx.next_player_id,
            &mut new_players,
            &mut player_fide_backfill,
            &white_name,
            game.white_fide_id,
            platform,
        );
        let black_id = get_or_create_player(
            &mut ctx.player_cache,
            &mut ctx.fide_id_cache,
            &mut ctx.player_fide_id,
            &mut ctx.next_player_id,
            &mut new_players,
            &mut player_fide_backfill,
            &black_name,
            game.black_fide_id,
            platform,
        );

        // Deduplication: ChessBase GameId is checked first — same GameId is a
        // definitive duplicate. Then fingerprint is always checked to catch the
        // same game exported from two different ChessBase databases with different
        // GameIds, as well as all non-ChessBase games.
        //
        // When a duplicate is detected we skip the insert but still tag the
        // existing row into the current import's collection — so a game can
        // belong to multiple collections without being duplicated.
        let game_id = if ctx.skip_dedup {
            // Bulk load: insert everything with no dedup — no fingerprint compute
            // and no growing fingerprint map. A single background dedup_games pass
            // removes duplicates afterwards (#131/#154).
            let id = ctx.next_game_id;
            ctx.next_game_id += 1;
            id
        } else {
            if let Some(cbid) = game.chessbase_id {
                ctx.load_chessbase_id(conn, cbid)?;
                let existing = match ctx.seen_chessbase_ids.get(&cbid) {
                    Some(&id) => Some(id),
                    None => existing_by_chessbase_id(conn, cbid, white_id, black_id)?,
                };
                if let Some(existing_id) = existing {
                    if upgrade_existing_movetext(conn, existing_id, &game.pgn)? { upgraded_games += 1; }
                    tag_existing_match(conn, existing_id, collection_id, visibility)?;
                    skipped_games += 1;
                    continue;
                }
            }
            ctx.load_white(conn, white_id)?;
            let fp = game_fingerprint(
                white_id,
                black_id,
                game.date.as_deref(),
                game.result.as_deref(),
                &game.opening_line,
                game.move_count,
            );
            if let Some(&existing_id) = ctx.seen_this_run.get(&fp) {
                if upgrade_existing_movetext(conn, existing_id, &game.pgn)? { upgraded_games += 1; }
                tag_existing_match(conn, existing_id, collection_id, visibility)?;
                skipped_games += 1;
                continue;
            }
            let id = ctx.next_game_id;
            ctx.next_game_id += 1;
            ctx.seen_this_run.insert(fp, id);
            if let Some(cbid) = game.chessbase_id {
                ctx.seen_chessbase_ids.insert(cbid, id);
            }
            id
        };

        // Move fingerprints for hash-based dedup — computed from the same
        // canonical form dedup verifies with (see crate::dedup::move_fingerprints).
        let (move_hash, move_hash_short) = crate::dedup::move_fingerprints(&game.pgn);
        game_batch.push(GameRow {
            id: game_id,
            issue_id,
            visibility,
            white_id,
            black_id,
            white_elo: game.white_elo,
            black_elo: game.black_elo,
            event: game.event,
            site: game.site,
            date: game.date,
            round: game.round,
            result: game.result,
            eco: game.eco,
            move_count: game.move_count,
            pgn: game.pgn,
            opening_line: game.opening_line,
            chessbase_id: game.chessbase_id,
            time_class: game.time_control.as_deref().and_then(time_class),
            time_control: game.time_control,
            platform: platform.map(str::to_string),
            move_hash,
            move_hash_short,
        });

        if max_position_depth.is_some() {
            for (move_num, hash, next_move) in &game.positions {
                position_batch.push(PositionRow {
                    game_id,
                    move_number: *move_num,
                    zobrist_hash: *hash,
                    next_move: next_move.clone(),
                });
            }
        }

        total_games += 1;

        if game_batch.len() >= BATCH_SIZE {
            flush_players(conn, &new_players, fast)?;
            new_players.clear();
            flush_player_fide_backfill(conn, &player_fide_backfill)?;
            player_fide_backfill.clear();
            flush_games(conn, &game_batch, fast)?;
            game_batch.clear();
            if max_position_depth.is_some() {
                flush_positions(conn, &position_batch, fast)?;
                position_batch.clear();
            }
            // Byte-based progress when the caller knows the file size: a real %
            // (and ETA) that tracks how far through the file we are. The message
            // still carries the live game count. When the size is unknown
            // (byte_total=0, e.g. the in-memory source path) fall back to the
            // count with total=0 so the bar stays indeterminate rather than wrong.
            if byte_total > 0 {
                // Map this file's byte fraction into its slice of the overall bar
                // so a multi-file bulk import advances one continuous 0→100%.
                let frac = bytes_read.load(Ordering::Relaxed).min(byte_total) as u128
                    * PROGRESS_UNITS_PER_ISSUE as u128
                    / byte_total as u128;
                reporter.progress(
                    progress_base + frac as u64,
                    progress_total,
                    label.message(total_games),
                );
            } else {
                reporter.progress(total_games as u64, 0, label.message(total_games));
            }
            // Cooperative cancellation (#157): break on a batch boundary. The
            // batch above was just flushed/committed, so stopping here can't
            // corrupt the appender mid-write; games imported so far are kept.
            if reporter.is_cancelled() {
                break;
            }
        }
    }

    if !new_players.is_empty() {
        flush_players(conn, &new_players, fast)?;
    }
    if !player_fide_backfill.is_empty() {
        flush_player_fide_backfill(conn, &player_fide_backfill)?;
    }
    if !game_batch.is_empty() {
        flush_games(conn, &game_batch, fast)?;
    }
    if max_position_depth.is_some() && !position_batch.is_empty() {
        flush_positions(conn, &position_batch, fast)?;
    }

    if upgraded_games > 0 {
        reporter.log(format!(
            "  {upgraded_games} game(s) already in the database took comments and variations from this file."
        ));
    }

    Ok((total_games, skipped_games, skipped_nonstandard, skipped_window))
}

fn get_or_create_player(
    name_cache: &mut HashMap<String, u32>,
    fide_id_cache: &mut HashMap<u32, u32>,
    player_fide_id: &mut HashMap<u32, u32>,
    next_id: &mut u32,
    new_players: &mut Vec<NewPlayer>,
    backfill: &mut Vec<(u32, u32)>,
    name: &str,
    fide_id: Option<u32>,
    platform: Option<&str>,
) -> u32 {
    let normalized = player_key(platform, &name
        .to_lowercase()
        .replace(',', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" "));
    // 1. Fast path: name already known
    if let Some(&id) = name_cache.get(&normalized) {
        // Back-fill: if this game brings a FIDE ID and the existing player
        // doesn't have one yet, queue an UPDATE so the player row gets it.
        if let Some(fid) = fide_id {
            if let std::collections::hash_map::Entry::Vacant(e) = player_fide_id.entry(id) {
                e.insert(fid);
                fide_id_cache.insert(fid, id);
                backfill.push((id, fid));
            }
        }
        return id;
    }
    // 2. Same fide_id already imported under a different name variant
    if let Some(fid) = fide_id {
        if let Some(&id) = fide_id_cache.get(&fid) {
            // Register this name variant so future lookups by name also hit the cache
            name_cache.insert(normalized, id);
            return id;
        }
    }
    // 3. Genuinely new player
    let id = *next_id;
    *next_id += 1;
    name_cache.insert(normalized.clone(), id);
    if let Some(fid) = fide_id {
        fide_id_cache.insert(fid, id);
        player_fide_id.insert(id, fid);
    }
    // The row keeps the plain normalised name; the platform is its own column.
    let plain = normalized.split('\u{0}').next_back().unwrap_or(&normalized).to_string();
    new_players.push((id, name.to_string(), plain, fide_id, platform.map(str::to_string)));
    id
}

/// Format a human-readable import result line.
fn import_summary(imported: usize, skipped_dups: usize, skipped_ns: usize, skipped_window: usize) -> String {
    let mut parts = Vec::new();
    if skipped_dups > 0 {
        parts.push(format!("{} duplicates", skipped_dups));
    }
    if skipped_ns > 0 {
        parts.push(format!("{} non-standard (Chess960/fragments)", skipped_ns));
    }
    if skipped_window > 0 {
        parts.push(format!("{} outside date window", skipped_window));
    }
    if parts.is_empty() {
        format!("{} games imported", crate::progress::thousands(imported as i64))
    } else {
        format!(
            "{} games imported, {} skipped ({})",
            crate::progress::thousands(imported as i64),
            crate::progress::thousands((skipped_dups + skipped_ns + skipped_window) as i64),
            parts.join(", ")
        )
    }
}

/// Apply queued FIDE-ID back-fills: each (player_id, fide_id) pair updates
/// `players.fide_id` for a player who previously had none. Runs in a single
/// transaction. Sets `name_normalised = FALSE` so a future `players normalise`
/// pass will canonicalise the name spelling from the local FIDE list.
fn flush_player_fide_backfill(
    conn: &Connection,
    backfill: &[(u32, u32)],
) -> Result<()> {
    if backfill.is_empty() {
        return Ok(());
    }
    crate::db::with_tx(conn, || {
        let mut stmt = conn.prepare(
            "UPDATE players SET fide_id = ?, name_normalised = FALSE WHERE id = ?",
        )?;
        for (id, fide_id) in backfill {
            stmt.execute(duckdb::params![*fide_id, *id])?;
        }
        Ok(())
    })
}

fn flush_players(
    conn: &Connection,
    players: &[NewPlayer],
    fast: bool,
) -> Result<()> {
    if players.is_empty() {
        return Ok(());
    }
    if fast {
        // Column order: id, name, name_normalized, fide_id, game_count, name_normalised, platform.
        let mut app = conn.appender("players")?;
        for (id, name, norm, fide_id, platform) in players {
            app.append_row(duckdb::params![*id, name, norm, *fide_id, 0_i32, false, platform])?;
        }
        app.flush()?;
    } else {
        crate::db::with_tx(conn, || {
            let mut stmt = conn.prepare(
                "INSERT INTO players (id, name, name_normalized, fide_id, name_normalised, platform)
                 VALUES (?, ?, ?, ?, FALSE, ?)",
            )?;
            for (id, name, norm, fide_id, platform) in players {
                stmt.execute(duckdb::params![*id, name, norm, *fide_id, platform])?;
            }
            Ok(())
        })?;
    }
    // Retire the batch's ids per flush, not only at import end: a failed or
    // cancelled import must still never donate its ids to a later one (#249).
    if let Some(max_id) = players.iter().map(|p| p.0).max() {
        crate::db::ids::raise_high_water(conn, "players", max_id)?;
    }
    Ok(())
}

/// Either side titled BOT in the tag section.
fn is_engine_pgn(pgn: &str) -> bool {
    let tags = pgn.split("\n\n").next().unwrap_or("");
    tags.contains("[WhiteTitle \"BOT\"]") || tags.contains("[BlackTitle \"BOT\"]")
}

struct GameRow {
    id: u32,
    issue_id: i32,
    visibility: &'static str,
    white_id: u32,
    black_id: u32,
    white_elo: Option<i16>,
    black_elo: Option<i16>,
    event: Option<String>,
    site: Option<String>,
    date: Option<String>,
    round: Option<String>,
    result: Option<String>,
    eco: Option<String>,
    move_count: i16,
    pgn: String,
    opening_line: String,
    chessbase_id: Option<i64>,
    time_control: Option<String>,
    time_class: Option<&'static str>,
    platform: Option<String>,
    move_hash: i64,
    move_hash_short: Option<i64>,
}

struct PositionRow {
    game_id: u32,
    move_number: i16,
    zobrist_hash: i64,
    next_move: Option<String>,
}

fn flush_games(conn: &Connection, games: &[GameRow], fast: bool) -> Result<()> {
    if games.is_empty() {
        return Ok(());
    }
    if fast {
        // Appender column order matches the live table layout. After Phase 2
        // dropped source_id, the trailing columns are: chessbase_id,
        // deleted_at (NULL on insert), visibility, deduped, move_hash,
        // move_hash_short, then (#90) time_control, time_class, platform.
        let mut app = conn.appender("games")?;
        for g in games {
            app.append_row(duckdb::params![
                g.id, g.issue_id, g.white_id, g.black_id, g.white_elo, g.black_elo,
                g.event, g.site, g.date, g.round, g.result, g.eco, g.move_count,
                g.pgn, g.opening_line, g.chessbase_id,
                duckdb::types::Value::Null,          // deleted_at (TIMESTAMP)
                g.visibility,
                false,                               // deduped: new games await dedup_games
                g.move_hash, g.move_hash_short,
                g.time_control, g.time_class, g.platform,
            ])?;
        }
        app.flush()?;
    } else {
        crate::db::with_tx(conn, || {
            let mut stmt = conn.prepare(
                "INSERT INTO games (id, issue_id, white_id, black_id, white_elo, black_elo,
                                   event, site, date, round, result, eco, move_count, pgn,
                                   opening_line, chessbase_id, visibility, deduped,
                                   move_hash, move_hash_short, time_control, time_class, platform)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?, ?, ?, ?)",
            )?;
            for g in games {
                stmt.execute(duckdb::params![
                    g.id, g.issue_id, g.white_id, g.black_id, g.white_elo, g.black_elo,
                    g.event, g.site, g.date, g.round, g.result, g.eco, g.move_count,
                    g.pgn, g.opening_line, g.chessbase_id, g.visibility,
                    g.move_hash, g.move_hash_short, g.time_control, g.time_class, g.platform
                ])?;
            }
            Ok(())
        })?;
    }
    // Games an engine played, by the PGN title the Lichess broadcasts give
    // engines (see engine_games in schema.rs).
    for g in games.iter().filter(|g| is_engine_pgn(&g.pgn)) {
        conn.execute("INSERT OR IGNORE INTO engine_games VALUES (?)", duckdb::params![g.id])?;
    }
    // Same rationale as flush_players: retire the ids as soon as they're live.
    if let Some(max_id) = games.iter().map(|g| g.id).max() {
        crate::db::ids::raise_high_water(conn, "games", max_id)?;
    }
    Ok(())
}

fn flush_positions(conn: &Connection, positions: &[PositionRow], fast: bool) -> Result<()> {
    if positions.is_empty() {
        return Ok(());
    }
    if fast {
        let mut app = conn.appender("positions")?;
        for p in positions {
            app.append_row(duckdb::params![p.game_id, p.move_number, p.zobrist_hash, p.next_move])?;
        }
        app.flush()?;
    } else {
        crate::db::with_tx(conn, || {
            let mut stmt = conn.prepare(
                "INSERT INTO positions (game_id, move_number, zobrist_hash, next_move) VALUES (?, ?, ?, ?)",
            )?;
            for p in positions {
                stmt.execute(duckdb::params![p.game_id, p.move_number, p.zobrist_hash, p.next_move])?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

/// Read a downloaded source file into raw PGN bytes, decompressing by extension:
/// `.zip` (TWIC), `.zst` (Lichess broadcasts, #40 B2), or a plain `.pgn`.
fn extract_pgn(path: &Path) -> Result<Vec<u8>> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "zip" => extract_pgn_from_zip(path),
        "zst" | "zstd" => {
            let f = std::fs::File::open(path)?;
            zstd::stream::decode_all(std::io::BufReader::new(f))
                .map_err(|e| anyhow::anyhow!("zstd decode {}: {}", path.display(), e))
        }
        "7z" => extract_pgn_from_7z(path),
        "pgn" | "" => Ok(std::fs::read(path)?),
        other => anyhow::bail!("unsupported file type '.{}': {}", other, path.display()),
    }
}

/// Extract the PGN from a `.7z` archive (Ajedrez Data historical files, #40 B3).
/// The archive streams to a temp dir beside it (the PGN can be multi-GB, so we
/// avoid holding the compressed and decompressed copies in memory at once), then
/// the `.pgn` is read and the temp dir removed.
fn extract_pgn_from_7z(path: &Path) -> Result<Vec<u8>> {
    let dir = path.with_extension("7z-extract");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    let result = (|| -> Result<Vec<u8>> {
        sevenz_rust2::decompress_file(path, &dir)
            .map_err(|e| anyhow::anyhow!("7z extract {}: {}", path.display(), e))?;
        let pgn = first_pgn_in_dir(&dir)
            .ok_or_else(|| anyhow::anyhow!("no .pgn file inside {}", path.display()))?;
        Ok(std::fs::read(pgn)?)
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// First `.pgn` file anywhere under `dir` (the Ajedrez archives hold one at the
/// root, but tolerate nesting).
fn first_pgn_in_dir(dir: &Path) -> Option<std::path::PathBuf> {
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d).ok()?.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().and_then(|e| e.to_str()) == Some("pgn") {
                return Some(p);
            }
        }
    }
    None
}

fn extract_pgn_from_zip(zip_path: &Path) -> Result<Vec<u8>> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file)?;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name = entry.name()?.to_lowercase();
        if name.ends_with(".pgn") {
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf)?;
            return Ok(buf);
        }
    }

    anyhow::bail!("No PGN file found in zip: {}", zip_path.display())
}

#[cfg(test)]
mod progress_label_tests {
    use super::*;

    #[test]
    fn multi_file_shows_file_position_and_cumulative_count() {
        // File 2 of 2, with 2_780_000 games already imported by file 1: the count
        // continues from there rather than resetting.
        let label = ProgressLabel { file_index: 2, file_count: 2, games_base: 2_780_000 };
        assert_eq!(label.message(15_000), "File 2 of 2 — 2,795,000 games imported…");
    }

    #[test]
    fn single_file_keeps_the_plain_message() {
        let label = ProgressLabel { file_index: 1, file_count: 1, games_base: 0 };
        assert_eq!(label.message(42), "Imported 42 games…");
    }
}

#[cfg(test)]
mod sevenz_tests {
    use super::*;

    /// Our `.7z` extraction path works on an archive sevenz-rust2 itself made.
    #[test]
    fn extract_pgn_reads_a_7z() {
        let dir = std::env::temp_dir().join(format!("lpdo-7z-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pgn = "[Event \"Test\"]\n[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 *\n";
        let src = dir.join("games.pgn");
        std::fs::write(&src, pgn).unwrap();
        let archive = dir.join("games.7z");
        sevenz_rust2::compress_to_path(&src, &archive).unwrap();

        let out = extract_pgn(&archive).unwrap();
        assert_eq!(out, pgn.as_bytes());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Decode a *real* Ajedrez `.7z` to prove sevenz-rust2 handles their LZMA
    /// settings. Manual: `LPDO_7Z_FIXTURE=/path/AJ-OTB-PGN-001.7z cargo test
    /// extract_real_ajedrez_7z -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn extract_real_ajedrez_7z() {
        let path = std::env::var("LPDO_7Z_FIXTURE").expect("set LPDO_7Z_FIXTURE");
        let out = extract_pgn(std::path::Path::new(&path)).unwrap();
        assert!(out.len() > 1_000_000, "expected a large PGN, got {} bytes", out.len());
        assert!(
            String::from_utf8_lossy(&out[..200]).contains("[Event"),
            "decompressed output is not PGN"
        );
        eprintln!("decoded {} bytes of PGN", out.len());
    }
}

#[cfg(test)]
mod bulk_index_tests {
    use super::*;
    use duckdb::Connection;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        conn
    }

    /// flush_games via BOTH paths (fast appender + prepared INSERT) must match the
    /// live `games` column layout, incl. the trailing move_hash/move_hash_short —
    /// a miscount would fail every real import with an appender error.
    #[test]
    fn flush_games_stores_all_columns_both_paths() {
        let conn = setup();
        let row = |id: u32, mh: i64| GameRow {
            id, issue_id: 1, visibility: "public", white_id: 1, black_id: 2,
            white_elo: None, black_elo: None, event: None, site: None,
            date: Some("2024-01-01".into()), round: None, result: Some("1-0".into()),
            eco: None, move_count: 3, pgn: "[W \"a\"]\n\n1. e4 e5 2. Nf3 1-0".into(),
            opening_line: "e4 e5 Nf3".into(), chessbase_id: None,
            time_control: None, time_class: None, platform: None,
            move_hash: mh, move_hash_short: Some(mh + 1),
        };
        flush_games(&conn, &[row(1, 111)], true).unwrap();  // fast appender
        flush_games(&conn, &[row(2, 222)], false).unwrap();  // prepared INSERT
        let got = |id: u32| -> (i64, Option<i64>, bool) {
            conn.query_row(
                "SELECT move_hash, move_hash_short, deduped FROM games WHERE id = ?",
                duckdb::params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            ).unwrap()
        };
        assert_eq!(got(1), (111, Some(112), false), "appender path");
        assert_eq!(got(2), (222, Some(223), false), "prepared-insert path");
    }

    fn game_row(id: u32) -> GameRow {
        GameRow {
            id, issue_id: 1, visibility: "public", white_id: 1, black_id: 2,
            white_elo: None, black_elo: None, event: None, site: None,
            date: Some("2024-01-01".into()), round: None, result: Some("1-0".into()),
            eco: None, move_count: 3,
            pgn: "[Event \"?\"]\n[White \"a\"]\n[Black \"b\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 1-0\n".into(),
            opening_line: "e4 e5 Nf3".into(), chessbase_id: None,
            time_control: None, time_class: None, platform: None,
            move_hash: id as i64, move_hash_short: Some(id as i64 + 100),
        }
    }

    /// #212: incremental `index_positions` (rebuild = false) must index only the
    /// games not yet in `positions` and leave the rest untouched — the pending set
    /// is resolved once into a temp table rather than re-scanned per batch.
    #[test]
    fn incremental_index_only_processes_pending_games() {
        let conn = setup();
        flush_games(&conn, &[game_row(1), game_row(2)], false).unwrap();

        let count = |id: u32| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM positions WHERE game_id = ?", duckdb::params![id], |r| r.get(0)).unwrap()
        };

        // First incremental run indexes both games.
        index_positions(&conn, Some(40), false, false, &Reporter::silent()).unwrap();
        assert!(count(1) > 0 && count(2) > 0, "both games indexed");
        let g1 = count(1);

        // Add a third game — only it is pending now.
        flush_games(&conn, &[game_row(3)], false).unwrap();
        assert_eq!(pending_position_count(&conn, false).unwrap(), 1, "only the new game is pending");

        // Second incremental run indexes the new game and leaves the others as-is.
        index_positions(&conn, Some(40), false, false, &Reporter::silent()).unwrap();
        assert!(count(3) > 0, "the new game is indexed on the incremental re-run");
        assert_eq!(count(1), g1, "an already-indexed game is not reprocessed/duplicated");
        assert_eq!(pending_position_count(&conn, false).unwrap(), 0, "nothing left pending");
    }

    /// Appender-insert `n` players, bulk-style. fide_id alternates NULL/value to
    /// exercise both players indexes (idx_players_name, idx_players_fide_id).
    fn bulk_insert_players(conn: &Connection, n: i32) {
        let mut app = conn.appender("players").unwrap();
        for i in 1..=n {
            let fide: Option<i32> = if i % 2 == 0 { Some(1_000_000 + i) } else { None };
            // Column order matches flush_players: id, name, name_normalized,
            // fide_id, game_count, name_normalised, platform.
            app.append_row(duckdb::params![
                i, format!("Player {i}"), format!("player {i}"), fide, 0_i32, false, None::<String>
            ])
            .unwrap();
        }
        app.flush().unwrap();
    }

    /// The #82 fix: dropping the players indexes for the bulk window and rebuilding
    /// them afterwards leaves a consistent state, so a later DELETE (dedup / merge)
    /// succeeds cleanly instead of hitting the fatal index error.
    #[test]
    fn bulk_drop_recreate_leaves_players_deletable() {
        let conn = setup();
        drop_bulk_indexes(&conn).unwrap();
        bulk_insert_players(&conn, 5000);
        recreate_bulk_indexes(&conn).unwrap();

        // Delete a player (the operation that failed in #82) — must succeed.
        let deleted = conn
            .execute("DELETE FROM players WHERE id = ?", duckdb::params![100])
            .expect("delete after clean index rebuild must not hit a fatal index error");
        assert_eq!(deleted, 1);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM players", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 4999);

        // The indexes exist again and back a lookup.
        let by_name: i64 = conn
            .query_row(
                "SELECT id FROM players WHERE name_normalized = 'player 200'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(by_name, 200);
    }
}

#[cfg(test)]
mod pdf_import_tests {
    use super::pgn_from_pdf;

    /// What our own export writes: the PGN inside an XMP packet, XML-escaped.
    fn pdf_with(metadata: &str) -> Vec<u8> {
        format!("%PDF-1.7\n<< /Type /Metadata /Subtype /XML >>\nstream\n{metadata}\nendstream\n%%EOF")
            .into_bytes()
    }

    #[test]
    fn reads_the_game_out_of_our_own_pdf() {
        let pdf = pdf_with("<lpdo:pgn>[White &quot;A&quot;]\n\n1. e4 e5 *</lpdo:pgn>");
        let pgn = pgn_from_pdf(&pdf).expect("a game");
        assert!(pgn.contains("1. e4 e5"), "{pgn}");
    }

    #[test]
    fn unescapes_what_xml_escaped() {
        let pdf = pdf_with("<lpdo:pgn>1. e4 {a &amp; b &lt;fine&gt;} e5 *</lpdo:pgn>");
        assert_eq!(pgn_from_pdf(&pdf).unwrap(), "1. e4 {a & b <fine>} e5 *");
    }

    #[test]
    fn any_other_pdf_holds_no_game() {
        assert!(pgn_from_pdf(b"%PDF-1.4 a scanned bulletin").is_none());
        assert!(pgn_from_pdf(&pdf_with("<lpdo:pgn></lpdo:pgn>")).is_none(), "empty is no game");
        assert!(pgn_from_pdf(&pdf_with("<lpdo:pgn>1. e4 *")).is_none(), "unterminated is no game");
    }
}

#[cfg(test)]
mod fallback_date_tests {
    use super::month_from_filename;

    #[test]
    fn a_monthly_archive_names_its_month() {
        assert_eq!(month_from_filename("lichess_db_broadcast_2026-02.pgn.zst").as_deref(), Some("2026-02"));
        assert_eq!(month_from_filename("lichess_db_broadcast_2025-12.pgn.zst").as_deref(), Some("2025-12"));
    }

    #[test]
    fn other_archives_name_none() {
        assert_eq!(month_from_filename("twic1663g.zip"), None);
        assert_eq!(month_from_filename("AJ-OTB-PGN-000.7z"), None);
        assert_eq!(month_from_filename("my games.pgn"), None);
        // A number that looks like a month but isn't one.
        assert_eq!(month_from_filename("scan_2026-13.pgn"), None);
    }
}

#[cfg(test)]
mod compressed_input_tests {
    use super::*;
    use std::io::Write;

    fn read_all(mut r: Box<dyn Read>) -> Vec<u8> {
        let mut v = Vec::new();
        r.read_to_end(&mut v).unwrap();
        v
    }

    /// `open_import_reader` transparently decompresses .zst / .zip / .7z back to
    /// the original PGN bytes, and the temp guard removes any staged file/dir
    /// once dropped.
    #[test]
    fn open_import_reader_handles_pgn_zst_zip_7z() {
        let dir = std::env::temp_dir().join(format!("lpdo-cin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pgn: &[u8] = b"[Event \"T\"]\n[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 *\n";

        // plain .pgn — streamed directly, no temp guard.
        let p_pgn = dir.join("g.pgn");
        std::fs::write(&p_pgn, pgn).unwrap();
        let (r, guard, _, _) = open_import_reader(&p_pgn).unwrap();
        assert_eq!(read_all(r), pgn);
        assert!(guard.is_none());

        // .zst — streamed through the decoder, no temp guard.
        let p_zst = dir.join("g.pgn.zst");
        std::fs::write(&p_zst, zstd::encode_all(pgn, 3).unwrap()).unwrap();
        let (r, guard, _, _) = open_import_reader(&p_zst).unwrap();
        assert_eq!(read_all(r), pgn);
        assert!(guard.is_none());

        // .zip — first .pgn entry staged to a sibling temp, removed on drop.
        let p_zip = dir.join("g.zip");
        {
            let f = std::fs::File::create(&p_zip).unwrap();
            let mut w = zip::ZipWriter::new(f);
            w.start_file("inner.pgn", zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(pgn).unwrap();
            w.finish().unwrap();
        }
        let staged;
        {
            let (r, guard, _, _) = open_import_reader(&p_zip).unwrap();
            assert_eq!(read_all(r), pgn);
            let guard = guard.expect("zip stages a temp .pgn");
            staged = guard.path.clone();
            assert!(staged.exists(), "temp present while guard held");
        }
        assert!(!staged.exists(), "temp removed after guard dropped");

        // .7z — extracted to a temp dir, removed on drop.
        let p_7z = dir.join("g.7z");
        sevenz_rust2::compress_to_path(&p_pgn, &p_7z).unwrap();
        let staged_dir;
        {
            let (r, guard, _, _) = open_import_reader(&p_7z).unwrap();
            assert_eq!(read_all(r), pgn);
            let guard = guard.expect("7z stages a temp dir");
            staged_dir = guard.path.clone();
            assert!(staged_dir.exists());
        }
        assert!(!staged_dir.exists(), "temp dir removed after guard dropped");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod engine_tag_tests {
    #[test]
    fn bot_title_in_the_tags_marks_an_engine_game() {
        assert!(super::is_engine_pgn("[White \"ice4\"]\n[WhiteTitle \"BOT\"]\n\n1. e4 *"));
        assert!(super::is_engine_pgn("[BlackTitle \"BOT\"]\n\n1. e4 *"));
        assert!(!super::is_engine_pgn("[WhiteTitle \"GM\"]\n\n1. e4 *"));
        // A comment mentioning it is not a tag.
        assert!(!super::is_engine_pgn("[White \"A\"]\n\n1. e4 {[WhiteTitle \"BOT\"]} *"));
    }
}

#[cfg(test)]
mod online_games_tests {
    use super::*;

    #[test]
    fn time_classes() {
        for (tc, class) in [("180+2", Some("blitz")), ("60", Some("bullet")), ("120+1", Some("bullet")), ("300", Some("blitz")),
            ("600", Some("rapid")), ("900+10", Some("rapid")), ("1800", Some("classical")), ("1/86400", Some("correspondence")),
            ("40/7200:3600", Some("classical")), ("-", None), ("?", None), ("", None), ("abc", None)] {
            assert_eq!(time_class(tc), class, "{tc}");
        }
    }

    const ONLINE: &str = "[Event \"Rated Blitz game\"]\n[Site \"https://lichess.org/abc12345\"]\n[Date \"2026.10.12\"]\n[Round \"-\"]\n\
        [White \"Carlsen\"]\n[Black \"jozef77\"]\n[Result \"1-0\"]\n[WhiteElo \"2900\"]\n[BlackElo \"2100\"]\n[TimeControl \"180+2\"]\n\n\
        1. d4 Nf6 2. Nc3 d5 3. Bg5 Ne4 1-0\n";

    fn import(conn: &Connection, dir: &Path, file: &str, pgn: &str, platform: Option<&str>) {
        let path = dir.join(file);
        std::fs::write(&path, pgn).unwrap();
        let spec = ImportSpec {
            collection: crate::accounts::COLLECTION.into(), visibility: "private".into(), on_duplicate: "skip".into(),
            platform: platform.map(str::to_string),
        };
        import_pgn(conn, &path, Some(40), 1000, false, false, &spec, &Reporter::silent()).unwrap();
    }

    /// A platform's handle is a player of its own, apart from a real name
    /// spelt the same; the game carries the platform and its time control.
    #[test]
    fn a_handle_is_a_player_of_its_own() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        let dir = std::env::temp_dir().join(format!("lpdo-online-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        conn.execute_batch("INSERT INTO players (id, name, name_normalized, fide_id) VALUES (1, 'Carlsen', 'carlsen', 1503014);").unwrap();

        import(&conn, &dir, "a.pgn", ONLINE, Some("lichess"));
        let (platform, tc, class, vis, site): (Option<String>, Option<String>, Option<String>, String, Option<String>) = conn.query_row(
            "SELECT platform, time_control, time_class, visibility, site FROM games", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap();
        assert_eq!((platform.as_deref(), tc.as_deref(), class.as_deref(), vis.as_str(), site.as_deref()),
            (Some("lichess"), Some("180+2"), Some("blitz"), "private", Some("https://lichess.org/abc12345")));
        let players: Vec<(i64, String, Option<String>)> = {
            let mut st = conn.prepare("SELECT id, name, platform FROM players ORDER BY id").unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().collect::<duckdb::Result<_>>().unwrap()
        };
        assert_eq!(players.len(), 3, "{players:?}");
        assert_eq!(players[0], (1, "Carlsen".into(), None), "the real Carlsen untouched");
        assert!(players[1..].iter().all(|p| p.2.as_deref() == Some("lichess")), "both handles virtual: {players:?}");
        assert!(players[1..].iter().any(|p| p.1 == "Carlsen"), "the handle 'Carlsen' is another player: {players:?}");
        let white: i64 = conn.query_row("SELECT white_id FROM games", [], |r| r.get(0)).unwrap();
        assert_ne!(white, 1, "the game is the handle's, not the real Carlsen's");

        // The same game again (another file): held once, no new players.
        import(&conn, &dir, "b.pgn", ONLINE, Some("lichess"));
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM games", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM players", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 3);

        // The same name from an over-the-board source: not the handle.
        let otb = ONLINE.replace("[Site \"https://lichess.org/abc12345\"]", "[Site \"Club\"]").replace("3. Bg5 Ne4", "3. Bf4 c5");
        let spec = ImportSpec { collection: "Manual".into(), visibility: "public".into(), on_duplicate: "skip".into(), platform: None };
        std::fs::write(dir.join("c.pgn"), otb).unwrap();
        import_pgn(&conn, &dir.join("c.pgn"), Some(40), 1000, false, false, &spec, &Reporter::silent()).unwrap();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM players WHERE name = 'jozef77'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2, "a real 'jozef77' beside the handle");
        let (w, p): (i64, Option<String>) = conn.query_row("SELECT white_id, platform FROM games WHERE site = 'Club'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((w, p), (1, None), "the real Carlsen's game, no platform");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod annotated_upgrade_tests {
    use super::*;

    const HEADERS: &str = "[Event \"Open\"]\n[Site \"?\"]\n[Date \"2024.08.16\"]\n[Round \"3\"]\n\
        [White \"Kuntner, Reinhard\"]\n[Black \"Svrcek, Jozef\"]\n[Result \"0-1\"]\n";
    const BARE: &str = "1. e4 e6 2. b3 d5 3. Bb2 Nc6 4. e5 d4 0-1";
    const ANNOTATED: &str = "1. e4 e6 2. b3 d5 3. Bb2 Nc6 {Giri's recommendation} 4. e5 d4 $1 (4... f6 5. f4) 0-1";

    fn setup() -> (Connection, std::path::PathBuf) {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        let dir = std::env::temp_dir().join(format!(
            "lpdo-upgrade-{}-{:?}", std::process::id(), std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (conn, dir)
    }

    /// Import one game from a file of its own (file names are imported once).
    fn import(conn: &Connection, dir: &Path, file: &str, pgn: &str, collection: &str, visibility: &str) {
        let path = dir.join(file);
        std::fs::write(&path, pgn).unwrap();
        let spec = ImportSpec {
            collection: collection.into(),
            visibility: visibility.into(),
            on_duplicate: "skip".into(),
            platform: None,
        };
        import_pgn(conn, &path, None, 1000, false, false, &spec, &Reporter::silent()).unwrap();
    }

    fn games(conn: &Connection) -> Vec<(u32, String, String)> {
        let mut stmt = conn.prepare("SELECT id, pgn, visibility FROM games ORDER BY id").unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().filter_map(|r| r.ok()).collect()
    }

    fn collections_of(conn: &Connection, id: u32) -> Vec<String> {
        let mut stmt = conn.prepare(
            "SELECT c.name FROM game_collections gc JOIN collections c ON c.id = gc.collection_id
             WHERE gc.game_id = ? ORDER BY c.name",
        ).unwrap();
        stmt.query_map(duckdb::params![id], |r| r.get(0)).unwrap().filter_map(|r| r.ok()).collect()
    }

    #[test]
    fn an_annotated_copy_gives_the_existing_game_its_comments_and_variations() {
        let (conn, dir) = setup();
        import(&conn, &dir, "ref.pgn", &format!("{HEADERS}\n{BARE}\n"), "Reference", "public");
        // The owner's copy: annotated, private, its Event spelled differently.
        let own = HEADERS.replace("[Event \"Open\"]", "[Event \"Open, annotated\"]");
        import(&conn, &dir, "mine.pgn", &format!("{own}\n{ANNOTATED}\n"), "My games", "private");

        let g = games(&conn);
        assert_eq!(g.len(), 1, "still one game: {g:?}");
        let (id, pgn, visibility) = &g[0];
        assert!(pgn.contains("{Giri's recommendation}"), "comment taken: {pgn}");
        assert!(pgn.contains("f6 f4)"), "variation taken: {pgn}");
        assert!(pgn.contains("$1"), "NAG taken: {pgn}");
        assert!(pgn.contains("[Event \"Open\"]") && !pgn.contains("annotated\"]"), "the database's headers kept: {pgn}");
        assert!(pgn.contains("[Result \"0-1\"]\n\ne4 e6"), "a blank line between headers and moves: {pgn}");
        assert_eq!(visibility, "public", "public stays public");
        assert_eq!(collections_of(&conn, *id), ["My games", "Reference"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_bare_copy_leaves_an_annotated_game_alone() {
        let (conn, dir) = setup();
        import(&conn, &dir, "mine.pgn", &format!("{HEADERS}\n{ANNOTATED}\n"), "My games", "private");
        let before = games(&conn);
        import(&conn, &dir, "ref.pgn", &format!("{HEADERS}\n{BARE}\n"), "Reference", "private");
        assert_eq!(games(&conn), before, "nothing changed");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_copy_with_other_moves_changes_nothing() {
        let (conn, dir) = setup();
        let bare = "1. e4 e6 2. b3 d5 3. Bb2 Nc6 4. e5 d4 5. f4 g5 6. Bb5 Bd7 0-1";
        import(&conn, &dir, "ref.pgn", &format!("{HEADERS}\n{bare}\n"), "Reference", "public");
        let before = games(&conn);
        // The same first ten half-moves and length — a duplicate to the import —
        // but the last move differs, so its comments belong to another game.
        let other = "1. e4 e6 2. b3 d5 3. Bb2 Nc6 {a long comment about this} 4. e5 d4 5. f4 g5 6. Bb5 a6 0-1";
        import(&conn, &dir, "mine.pgn", &format!("{HEADERS}\n{other}\n"), "My games", "private");
        let after = games(&conn);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].1, before[0].1, "the moves were not replaced");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_chessbase_game_id_finds_a_game_imported_long_ago() {
        let (conn, dir) = setup();
        let headers = format!("{HEADERS}[GameId \"2088309300901764\"]\n");
        import(&conn, &dir, "old.pgn", &format!("{headers}\n{BARE}\n"), "My games", "public");
        // Out of the in-memory dedup window (a year).
        conn.execute_batch("UPDATE source_items SET imported_at = TIMESTAMP '2020-01-01 00:00:00'").unwrap();
        import(&conn, &dir, "new.pgn", &format!("{headers}\n{ANNOTATED}\n"), "My games", "private");

        let g = games(&conn);
        assert_eq!(g.len(), 1, "matched by GameId, not added: {g:?}");
        assert!(g[0].1.contains("{Giri's recommendation}"), "{}", g[0].1);
        assert_eq!(g[0].2, "public");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_owners_notes_join_a_broadcasts_clock_times() {
        let (conn, dir) = setup();
        let broadcast = "1. e4 {[%clk 1:00:55]} e6 {[%clk 1:00:51]} 2. b3 {[%clk 1:00:40]} d5 \
            3. Bb2 Nc6 {[%clk 0:59:02]} 4. e5 d4 0-1";
        import(&conn, &dir, "broadcast.pgn", &format!("{HEADERS}\n{broadcast}\n"), "Lichess Broadcasts", "public");
        import(&conn, &dir, "mine.pgn", &format!("{HEADERS}\n{ANNOTATED}\n"), "My games", "private");

        let g = games(&conn);
        assert_eq!(g.len(), 1);
        let pgn = &g[0].1;
        assert!(pgn.contains("Nc6 {[%clk 0:59:02]} {Giri's recommendation}"), "both comments, clock first: {pgn}");
        assert!(pgn.contains("{[%clk 1:00:55]}") && pgn.contains("f6 f4)") && pgn.contains("$1"), "{pgn}");
        assert_eq!(g[0].2, "public");

        // The same file again adds nothing more.
        import(&conn, &dir, "mine-again.pgn", &format!("{HEADERS}\n{ANNOTATED}\n"), "My games", "private");
        assert_eq!(&games(&conn)[0].1, pgn, "idempotent");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn split_pgn_parts() {
        assert_eq!(split_pgn("[A \"1\"]\n[B \"2\"]\n\n1. e4 {x} e5"), ("[A \"1\"]\n[B \"2\"]\n\n", "1. e4 {x} e5"));
        assert_eq!(split_pgn("e4 e5"), ("", "e4 e5"));
    }
}

#[cfg(test)]
mod small_import_tests {
    use super::*;

    fn setup(tag: &str) -> (Connection, std::path::PathBuf) {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        let dir = std::env::temp_dir().join(format!("lpdo-small-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (conn, dir)
    }

    fn game(white: &str, black: &str, date: &str) -> String {
        format!(
            "[Event \"Open\"]\n[Site \"?\"]\n[Date \"{date}\"]\n[Round \"1\"]\n\
             [White \"{white}\"]\n[Black \"{black}\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n"
        )
    }

    fn import(conn: &Connection, dir: &Path, file: &str, pgn: &str) {
        let path = dir.join(file);
        std::fs::write(&path, pgn).unwrap();
        let spec = ImportSpec { collection: "Test".into(), visibility: "public".into(), on_duplicate: "skip".into(), platform: None };
        import_pgn(conn, &path, None, 1000, false, false, &spec, &Reporter::silent()).unwrap();
    }

    fn count_of(conn: &Connection, name: &str) -> i64 {
        conn.query_row("SELECT game_count FROM players WHERE name = ?", duckdb::params![name], |r| r.get(0)).unwrap()
    }

    #[test]
    fn only_bulk_or_large_imports_load_every_fingerprint() {
        assert!(is_small_import(200, false));
        assert!(!is_small_import(SMALL_IMPORT_BYTES + 1, false));
        assert!(!is_small_import(200, true), "bulk mode has no indexes to look a player up with");
    }

    /// Looking a white player's games up as they come must know exactly the
    /// games the up-front load knows — including which ones are too old.
    #[test]
    fn both_ways_of_finding_duplicates_know_the_same_games() {
        let (conn, dir) = setup("agree");
        import(&conn, &dir, "a.pgn", &format!("{}{}", game("Alpha, A", "Beta, B", "2024.01.02"), game("Gamma, C", "Alpha, A", "2024.01.03")));
        import(&conn, &dir, "old.pgn", &game("Alpha, A", "Delta, D", "2019.05.06"));
        // Out of the dedup window (a year).
        conn.execute_batch("UPDATE source_items SET imported_at = TIMESTAMP '2020-01-01 00:00:00' WHERE filename = 'old.pgn'").unwrap();
        // And one soft-deleted game, which neither way may match.
        import(&conn, &dir, "gone.pgn", &game("Alpha, A", "Epsilon, E", "2024.02.02"));
        conn.execute_batch(
            "UPDATE games SET deleted_at = NOW() WHERE issue_id = (SELECT id FROM source_items WHERE filename = 'gone.pgn')",
        ).unwrap();

        // ChessBase GameIds: one on a known game, one on the game too old to
        // count, one on the deleted game.
        conn.execute_batch(
            "UPDATE games SET chessbase_id = 1001 WHERE date = '2024-01-02';
             UPDATE games SET chessbase_id = 1002 WHERE date = '2019-05-06';
             UPDATE games SET chessbase_id = 1003 WHERE date = '2024-02-02';",
        ).unwrap();

        let upfront = ImportContext::new(&conn, false, false).unwrap();
        assert_eq!(upfront.seen_this_run.len(), 2, "the two games of a.pgn");
        assert_eq!(upfront.seen_chessbase_ids.keys().copied().collect::<Vec<_>>(), [1001]);

        let mut lazy = ImportContext::new(&conn, false, true).unwrap();
        assert!(lazy.seen_this_run.is_empty(), "nothing loaded before a player turns up");
        let whites: Vec<u32> = conn.prepare("SELECT DISTINCT white_id FROM games").unwrap()
            .query_map([], |r| r.get(0)).unwrap().flatten().collect();
        for w in whites {
            lazy.load_white(&conn, w).unwrap();
        }
        assert_eq!(lazy.seen_this_run, upfront.seen_this_run);

        assert!(lazy.seen_chessbase_ids.is_empty(), "no GameId loaded before a game brings one");
        for cbid in [1001, 1002, 1003, 1004] {
            lazy.load_chessbase_id(&conn, cbid).unwrap();
        }
        assert_eq!(lazy.seen_chessbase_ids, upfront.seen_chessbase_ids);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_small_import_skips_a_game_the_database_has() {
        let (conn, dir) = setup("dup");
        import(&conn, &dir, "first.pgn", &game("Alpha, A", "Beta, B", "2024.01.02"));
        // The same game again, with one the database does not have.
        import(&conn, &dir, "second.pgn", &format!("{}{}", game("Alpha, A", "Beta, B", "2024.01.02"), game("Alpha, A", "Beta, B", "2024.01.09")));
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM games", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
        assert_eq!(count_of(&conn, "Alpha, A"), 2);
        assert_eq!(count_of(&conn, "Beta, B"), 2);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The up-front load reads the table a slice of ids at a time: games on
    /// both sides of a slice boundary, and in the last partial slice, count.
    #[test]
    fn the_up_front_load_covers_every_slice_of_ids() {
        let (conn, _dir) = setup("slices");
        conn.execute_batch(&format!(
            "INSERT INTO source_items (id, source_key, filename, downloaded, imported, imported_at)
                 VALUES (1, 'manual', 'x.pgn', TRUE, TRUE, NOW());
             INSERT INTO games (id, issue_id, white_id, black_id, date, result, opening_line, move_count)
             SELECT id, 1, 10, 20, '2024-01-01', '1-0', 'e4 e5 ' || id, 30
             FROM (VALUES (7), ({s}), ({s} + 1), ({s} * 2 + 6), ({s} * 3 + 123)) t(id);",
            s = KNOWN_GAMES_ID_SLICE
        )).unwrap();
        let ctx = ImportContext::new(&conn, false, false).unwrap();
        let mut ids: Vec<u32> = ctx.seen_this_run.values().copied().collect();
        ids.sort();
        let s = KNOWN_GAMES_ID_SLICE as u32;
        assert_eq!(ids, [7, s, s + 1, s * 2 + 6, s * 3 + 123]);
    }

    /// A small import recounts the players of its own games — and leaves the
    /// others' rows alone (rewriting every player is what made it costly).
    #[test]
    fn a_small_import_recounts_only_its_own_players() {
        let (conn, dir) = setup("recount");
        import(&conn, &dir, "one.pgn", &game("Alpha, A", "Beta, B", "2024.01.02"));
        // A count no import would arrive at, to see whether it is touched.
        conn.execute_batch("UPDATE players SET game_count = 99 WHERE name = 'Beta, B'").unwrap();
        import(&conn, &dir, "two.pgn", &format!("{}{}", game("Alpha, A", "Gamma, C", "2024.01.03"), game("Gamma, C", "Alpha, A", "2024.01.04")));

        assert_eq!(count_of(&conn, "Alpha, A"), 3);
        assert_eq!(count_of(&conn, "Gamma, C"), 2);
        assert_eq!(count_of(&conn, "Beta, B"), 99, "not one of this import's players");

        // The full recount agrees on the players the import did recount.
        crate::db::queries::recalculate_game_counts(&conn).unwrap();
        assert_eq!(count_of(&conn, "Alpha, A"), 3);
        assert_eq!(count_of(&conn, "Gamma, C"), 2);
        assert_eq!(count_of(&conn, "Beta, B"), 1);
        std::fs::remove_dir_all(&dir).ok();
    }
}
