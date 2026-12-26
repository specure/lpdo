use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path as AxumPath, Query, State},
    http::StatusCode,
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post, put},
    Json, Router,
};
use tokio::io::AsyncWriteExt;
use duckdb::Connection;
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use std::sync::Arc;
use tokio_stream::StreamExt;
use tower_http::cors::CorsLayer;
use shakmaty::fen::Fen;
use shakmaty::san::San;
use shakmaty::zobrist::Zobrist64;
use shakmaty::{Chess, EnPassantMode, Position};
use anyhow::Result;

use crate::jobs::{ConnActor, JobManager, JobSnapshot, ReadPool};

type ApiResult<T> = std::result::Result<Json<T>, (StatusCode, String)>;

fn db_err<E: std::fmt::Display>(e: E) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

// ── Server state ────────────────────────────────────────────────────────────
//
// The server owns the database read-write. Query handlers read through a pool
// of cloned connections (concurrent under DuckDB MVCC); quick mutations and
// long-running jobs run on a single writer connection so all writes serialize.
// The connection actors live in `crate::jobs`.

#[derive(Clone)]
pub struct AppState {
    /// Pool of read connections for query handlers.
    pub reads: ReadPool,
    /// The single writer connection — quick mutations run here, serialized with
    /// jobs.
    pub writer: ConnActor,
    /// Long-running mutation jobs (import, download, normalise, …).
    pub jobs: Arc<JobManager>,
    /// Absolute path of the open database file — reported via `/status` so the
    /// GUI shows the server's real path (e.g. `/var/lib/lpdo/.chess-db/chess.db`)
    /// instead of guessing `~/.chess-db`.
    pub db_path: std::path::PathBuf,
    /// Live phase of the wizard's first-run setup pipeline (#40 C4). Authoritative
    /// while the server is up; the on-disk sentinel covers restarts/crashes.
    pub setup: Arc<std::sync::Mutex<SetupPhase>>,
    /// The local UCI engine (#309), started on first use.
    pub engine: Arc<crate::engine::Engine>,
    /// The second local engine, Lc0 (optional: it wants a GPU).
    pub lc0: Arc<crate::engine::Engine>,
}

/// Phase of the wizard-driven first-run setup pipeline. `Idle` covers both
/// "never set up" and "finished" — `/status` disambiguates by game count.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SetupPhase {
    /// No setup pipeline running (fresh, or finished).
    Idle,
    /// The fast import→dedup→index→normalise pipeline is queued/running.
    Running,
    /// A pipeline job failed (or was interrupted) — the DB may be incomplete;
    /// the user is offered "Reset & start over".
    Failed,
}

impl SetupPhase {
    /// The readiness string reported to the client. `Idle` resolves to `ready`
    /// when the DB has games, else `empty` (a fresh, un-set-up database).
    fn status_str(self, games: i64) -> &'static str {
        match self {
            SetupPhase::Running => "preparing",
            SetupPhase::Failed => "failed",
            SetupPhase::Idle if games > 0 => "ready",
            SetupPhase::Idle => "empty",
        }
    }
}

// ── Response types ────────────────────────────────────────────────────────────

/// API contract version. Bump ONLY on a breaking change to the HTTP API, so a
/// client can detect a server too old to talk to (separate from the human
/// `version`, which a client compares against GitHub to notify about updates —
/// including bugfix releases that don't change the API).
pub const API_VERSION: u32 = 1;

#[derive(Serialize)]
pub struct StatusInfo {
    /// Server build version (the chess-db crate version), for the client's
    /// update-available notification.
    pub version: String,
    /// API contract version (see `API_VERSION`).
    pub api_version: u32,
    /// Absolute path of the database file the server has open, so the GUI shows
    /// the real path rather than guessing `~/.chess-db`.
    pub db_path: String,
    /// Directory containing the database (and the `twic/` cache).
    pub data_dir: String,
    /// Number of TWIC issues actually imported (id < 1e6, imported = TRUE).
    /// Excludes both local PGN imports and TWIC ids that were registered but
    /// never downloaded, so it reads as "TWIC issues you have".
    pub issues: i64,
    /// Number of local PGN files imported (id ≥ 1e6) — e.g. Megabase, Bundesliga.
    /// These live in the same `issues` table but are not TWIC issues.
    pub local_imports: i64,
    pub games: i64,
    pub players: i64,
    pub positions: i64,
    pub deleted_games: i64,
    /// Number of the most recently imported TWIC issue (e.g. 1649), or null if
    /// none have been imported. Excludes local PGN imports (issue ids ≥ 1e6).
    pub last_twic_issue: Option<i64>,
    /// Publication date of `last_twic_issue` (TWIC's own date, e.g. "2026-06-15"),
    /// or null if not yet known. Null until a `download` backfills it.
    pub last_twic_published: Option<String>,
    /// ISO timestamp at which `last_twic_issue` was imported, or null if none.
    pub last_twic_imported: Option<String>,
    /// Readiness of the first-run setup pipeline (#40 C4): "empty" (fresh, no
    /// games), "preparing" (import/maintenance pipeline running), "failed"
    /// (interrupted/errored — offer Reset), or "ready" (has games, nothing
    /// pending). The live queue (`/jobs`) carries the per-step detail.
    pub setup_status: String,
}

#[derive(Serialize)]
pub struct CollectionInfo {
    pub id: i32,
    pub name: String,
    pub game_count: i64,
}

#[derive(Serialize)]
pub struct PlayerInfo {
    pub id: u32,
    pub name: String,
    pub fide_id: Option<u32>,
    pub game_count: i64,
    /// A handle on a platform (#90): "lichess" / "chesscom"; none for a
    /// real name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

#[derive(Serialize)]
pub struct GameSummary {
    pub id: u32,
    pub white: String,
    pub black: String,
    pub white_elo: Option<i16>,
    pub black_elo: Option<i16>,
    pub event: Option<String>,
    pub date: Option<String>,
    pub result: Option<String>,
    pub eco: Option<String>,
    pub move_count: Option<i16>,
    pub opening_line: Option<String>,
    pub visibility: Option<String>,
    /// Soft-delete timestamp; only populated when `include_deleted=true` is requested.
    pub deleted_at: Option<String>,
    /// The PGN Round tag as imported ("5", "3.2", "?").
    pub round: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pgn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_number: Option<i16>,
}

#[derive(Serialize)]
pub struct GameDetail {
    pub id: u32,
    pub white: String,
    pub black: String,
    /// The players' ids, for opening their profiles from the game.
    pub white_id: u32,
    pub black_id: u32,
    /// Authoritative FIDE IDs from the joined player rows. Prefer these over
    /// the WhiteFideId/BlackFideId tag inside `pgn`, which can carry stale or
    /// sentinel values (e.g. ChessBase's `-1` = unknown).
    pub white_fide_id: Option<u32>,
    pub black_fide_id: Option<u32>,
    pub white_elo: Option<i16>,
    pub black_elo: Option<i16>,
    pub event: Option<String>,
    pub date: Option<String>,
    pub result: Option<String>,
    pub eco: Option<String>,
    pub move_count: Option<i16>,
    pub pgn: Option<String>,
    pub visibility: Option<String>,
    pub collections: Vec<String>,
    /// ISO timestamp when this game was soft-deleted; NULL = alive.
    pub deleted_at: Option<String>,
    /// Its place on the Study board, if it has been there.
    pub study: Option<crate::study::Study>,
    /// That place's column (study::Study::stage).
    pub study_stage: Option<&'static str>,
}


#[derive(Serialize)]
pub struct PositionGame {
    pub id: u32,
    pub white: String,
    pub black: String,
    pub white_elo: Option<i16>,
    pub black_elo: Option<i16>,
    pub event: Option<String>,
    pub date: Option<String>,
    pub result: Option<String>,
    pub move_number: i16,
}

/// Serialisable wrapper around `db::queries::MoveStats` for the REST layer.
#[derive(Serialize)]
pub struct MoveStats {
    pub mv: String,
    pub games: i64,
    pub w_pct: f64,
    pub d_pct: f64,
    pub l_pct: f64,
    pub elo_p25: Option<f64>,
    pub elo_p50: Option<f64>,
    pub elo_p75: Option<f64>,
    pub perf: Option<f64>,
    pub perf_se: Option<f64>,
    pub elite: Option<String>,
    pub last_played: Option<String>,
}

impl From<crate::db::queries::MoveStats> for MoveStats {
    fn from(s: crate::db::queries::MoveStats) -> Self {
        Self {
            mv: s.mv, games: s.games,
            w_pct: s.w_pct, d_pct: s.d_pct, l_pct: s.l_pct,
            elo_p25: s.elo_p25, elo_p50: s.elo_p50, elo_p75: s.elo_p75,
            perf: s.perf, perf_se: s.perf_se, elite: s.elite,
            last_played: s.last_played,
        }
    }
}

#[derive(Serialize)]
pub struct OpeningLine {
    pub line: String,
    pub games: i64,
    pub w_pct: f64,
    pub d_pct: f64,
    pub l_pct: f64,
    pub last_played: Option<String>,
}

#[derive(Serialize)]
pub struct PlayerStats {
    pub total: i64,
    pub as_white: i64,
    pub as_black: i64,
    pub white_w_pct: f64,
    pub white_d_pct: f64,
    pub white_l_pct: f64,
    pub black_w_pct: f64,
    pub black_d_pct: f64,
    pub black_l_pct: f64,
    pub top_openings_white: Vec<OpeningLine>,
    pub top_openings_black: Vec<OpeningLine>,
}

impl From<crate::db::queries::PlayerStats> for PlayerStats {
    fn from(s: crate::db::queries::PlayerStats) -> Self {
        Self {
            total: s.total, as_white: s.as_white, as_black: s.as_black,
            white_w_pct: s.white_w_pct, white_d_pct: s.white_d_pct, white_l_pct: s.white_l_pct,
            black_w_pct: s.black_w_pct, black_d_pct: s.black_d_pct, black_l_pct: s.black_l_pct,
            top_openings_white: s.top_openings_white.into_iter().map(|o| OpeningLine {
                line: o.line, games: o.games, w_pct: o.w_pct, d_pct: o.d_pct,
                l_pct: o.l_pct, last_played: o.last_played,
            }).collect(),
            top_openings_black: s.top_openings_black.into_iter().map(|o| OpeningLine {
                line: o.line, games: o.games, w_pct: o.w_pct, d_pct: o.d_pct,
                l_pct: o.l_pct, last_played: o.last_played,
            }).collect(),
        }
    }
}

// ── Query parameter structs ───────────────────────────────────────────────────

#[derive(Deserialize, Default)]
struct PlayersQuery {
    name: Option<String>,
    fide_id: Option<u32>,
    /// Restrict the player list to players with games in this collection, and
    /// report each player's game count *within* it — mirrors the Games page's
    /// Collection filter (#—).
    collection_id: Option<i32>,
}

#[derive(Deserialize, Default)]
struct GamesQuery {
    // player (either color)
    player_id: Option<u32>,
    name: Option<String>,
    fide_id: Option<u32>,
    color: Option<String>,
    opponent: Option<String>,
    /// Second resolved player id (Games page's Player 2 via autocomplete).
    opponent_id: Option<u32>,
    // color-specific
    white: Option<String>,
    black: Option<String>,
    white_fide_id: Option<u32>,
    black_fide_id: Option<u32>,
    // metadata filters
    event: Option<String>,
    eco: Option<String>,
    first_moves: Option<String>,
    from: Option<String>,
    to: Option<String>,
    fen: Option<String>,
    // scope filters (grouping)
    collection_id: Option<i32>,
    /// Restrict to a collection by name (the CLI's `search games --collection`
    /// sends this). Resolved to its id in the handler, reusing the collection_id
    /// predicate; an unknown name matches no games.
    collection: Option<String>,
    /// "public" or "private". Applied as `g.source_id IN (SELECT id FROM sources WHERE visibility = ?)`.
    visibility: Option<String>,
    /// A time class (bullet, blitz, rapid, classical, correspondence), or
    /// "none" for games without a time control; several with commas (#90).
    time_class: Option<String>,
    /// The Study board's games: "analysed" (done), "progress" (on the
    /// board, not done) or "any".
    study: Option<String>,
    /// Include soft-deleted games in the result (default: false).
    #[serde(default)]
    include_deleted: bool,
    /// Order the list by rating instead of date: "elo_sum" (both players
    /// together), "white_elo" or "black_elo", highest first. Anything else
    /// falls back to the date order.
    sort: Option<String>,
    /// Drop engine-vs-engine games — anything rated above the human ceiling.
    /// The Analysis page's position games send this; a UI toggle is #296.
    #[serde(default)]
    exclude_engines: bool,
    // output options
    #[serde(default)]
    count: bool,
    #[serde(default)]
    pgn: bool,
    #[serde(default = "default_limit")]
    limit: i64,
    #[serde(default)]
    offset: i64,
}

fn default_limit() -> i64 { 100 }

#[derive(Deserialize, Default)]
struct PositionQuery {
    fen: Option<String>,
    #[serde(default)]
    count: bool,
}

#[derive(Deserialize)]
struct PositionMovesQuery {
    fen: Option<String>,
    first_moves: Option<String>,
    player_id: Option<u32>,
    name: Option<String>,
    fide_id: Option<u32>,
    color: Option<String>,
    white: Option<String>,
    black: Option<String>,
    white_fide_id: Option<u32>,
    black_fide_id: Option<u32>,
    from: Option<String>,
    to: Option<String>,
    /// "public" or "private". Same semantics as on GamesQuery — when set,
    /// restricts the popularity aggregation to games of that visibility.
    visibility: Option<String>,
    /// Restrict the popularity aggregation to a collection (matches the game list).
    collection_id: Option<i32>,
    /// Leave engine-vs-engine games out of the aggregation (matches the game list).
    #[serde(default)]
    exclude_engines: bool,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/// Normalise a player name for searching against the `name_normalized` column.
/// Matches the normalisation applied at import time: lowercase, commas → space,
/// collapse whitespace. So "Svrcek, Jozef" and "Svrcek Jozef" both become
/// "svrcek jozef" and will match the same rows.
fn normalize_name(name: &str) -> String {
    name.to_lowercase()
        .replace(',', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Strip move numbers from a human-readable move sequence.
/// "1.e4 e6 2.d4 d5" → "e4 e6 d4 d5"
/// "1. e4 e6 2. d4 d5" → "e4 e6 d4 d5"
fn strip_move_numbers(input: &str) -> String {
    input
        .split_whitespace()
        .filter_map(|token| {
            if let Some(dot) = token.find('.') {
                if token[..dot].parse::<u32>().is_ok() {
                    let rest = &token[dot + 1..];
                    return if rest.is_empty() { None } else { Some(rest) };
                }
            }
            Some(token)
        })
        .collect::<Vec<_>>()
        .join(" ")
}

// ── Shared query builder ──────────────────────────────────────────────────────

/// Game-list order: newest date first, then latest round first, so games played
/// on the same day list in the order they were played (reversed, like the dates).
/// Round is a free-text PGN tag ("5", "3.2", "?"), so it is compared numerically
/// on its round and sub-round parts — as text "10" would sort before "9".
/// Unknown date parts ("2026-??-??") sort as zero, below that year's dated
/// games — as text "?" sorts above every digit. `g.id` breaks remaining ties so
/// paging never skips or repeats a game.
const GAME_LIST_ORDER: &str = "replace(g.date, '?', '0') DESC NULLS LAST, \
     TRY_CAST(split_part(g.round, '.', 1) AS INTEGER) DESC NULLS LAST, \
     TRY_CAST(split_part(g.round, '.', 2) AS INTEGER) DESC NULLS LAST, \
     g.id DESC";

#[allow(clippy::too_many_arguments)]
fn build_games_sql(
    name: Option<&str>,
    fide_id: Option<u32>,
    player_id: Option<u32>,
    color: Option<&str>,
    opponent: Option<&str>,
    // Second resolved player (Games page's Player 2 via autocomplete). When set
    // alongside `player_id`, matches games between the two by id (indexed) —
    // either colour, or colour-specific per `color`.
    opponent_id: Option<u32>,
    white: Option<&str>,
    black: Option<&str>,
    white_fide_id: Option<u32>,
    black_fide_id: Option<u32>,
    event: Option<&str>,
    eco: Option<&str>,
    first_moves: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    fen_hash: Option<i64>,
    collection_id: Option<i32>,
    visibility: Option<&str>,
    time_class: Option<&str>,
    // The Study board's: "analysed", "progress" or "any" (study::games_filter).
    study: Option<&str>,
    include_deleted: bool,
    include_pgn: bool,
    count: bool,
    exclude_engines: bool,
    sort: Option<&str>,
    limit: i64,
    offset: i64,
) -> (String, Vec<Box<dyn duckdb::ToSql>>) {
    let mut params: Vec<Box<dyn duckdb::ToSql>> = Vec::new();
    // The time classes asked for, as the accounts' filter writes them; an
    // unknown class matches nothing.
    let class_filter: String = match time_class.map(str::trim).filter(|c| !c.is_empty()) {
        None => String::new(),
        Some(c) => crate::accounts::Filter::parse(None, Some(c)).map(|f| f.sql()).unwrap_or_else(|_| " AND FALSE".to_string()),
    };
    // The Study board's filter rides along with it (no parameters).
    let class_filter = format!("{class_filter} {}", crate::study::games_filter(study));

    // Rating order puts the strongest games first; the date order breaks ties
    // and still applies to the games with no rating, which sort last.
    let order = match sort {
        // Both players' strength together: a 2726 beating a 2404 is a weaker
        // game than 2718 against 2766, which sorting on one colour got wrong.
        // A game missing either rating has no sum and sorts last.
        Some("elo_sum")   => format!("(g.white_elo + g.black_elo) DESC NULLS LAST, {GAME_LIST_ORDER}"),
        Some("white_elo") => format!("g.white_elo DESC NULLS LAST, {GAME_LIST_ORDER}"),
        Some("black_elo") => format!("g.black_elo DESC NULLS LAST, {GAME_LIST_ORDER}"),
        _ => GAME_LIST_ORDER.to_string(),
    };

    let event_filter     = if event.is_some()       { "AND g.event LIKE ?"        } else { "" };
    let eco_filter       = if eco.is_some()          { "AND g.eco LIKE ?"          } else { "" };
    let moves_filter     = if first_moves.is_some()  { "AND g.opening_line LIKE ?" } else { "" };
    let date_from_filter = if from.is_some()         { "AND g.date >= ?"           } else { "" };
    let date_to_filter   = if to.is_some()           { "AND g.date <= ?"           } else { "" };
    let pos_join         = if fen_hash.is_some()     { "JOIN positions pos ON pos.game_id = g.id" } else { "" };
    let fen_filter       = if fen_hash.is_some()     { "AND pos.zobrist_hash = ?"  } else { "" };
    let source_filter     = ""; // legacy; source_id is going away
    let collection_filter = if collection_id.is_some() { "AND EXISTS (SELECT 1 FROM game_collections gc WHERE gc.game_id = g.id AND gc.collection_id = ?)" } else { "" };
    let visibility_filter = if visibility.is_some()    { "AND g.visibility = ?" } else { "" };
    let deleted_filter    = if include_deleted { "" } else { "AND g.deleted_at IS NULL" };
    // Engines play under ratings no person reaches (see HUMAN_ELO_CEILING),
    // and the broadcasts title them BOT (engine_games) — which catches the
    // weaker ones rated like strong humans. An unrated game stays: it is far
    // more likely to be an old human game than an engine one.
    let engine_filter: String = if exclude_engines {
        let ceiling = crate::db::queries::HUMAN_ELO_CEILING;
        format!("AND COALESCE(g.white_elo, 0) <= {ceiling} AND COALESCE(g.black_elo, 0) <= {ceiling} \
                 AND g.id NOT IN (SELECT game_id FROM engine_games)")
    } else {
        String::new()
    };
    let pgn_col          = if include_pgn            { ", g.pgn"                   } else { "" };
    let move_num_col     = if fen_hash.is_some()     { ", pos.move_number"         } else { "" };

    let sql = if let Some(pid) = player_id {
        let c = color.unwrap_or("any");
        // Player 1 = pid (+ colour). Player 2 = an autocomplete-resolved id
        // (indexed, either colour) or a free-text opponent name.
        let players_filter: String = if let Some(oid) = opponent_id {
            match c {
                "white" => { params.push(Box::new(pid)); params.push(Box::new(oid));
                             "g.white_id = ? AND g.black_id = ?".into() }
                "black" => { params.push(Box::new(pid)); params.push(Box::new(oid));
                             "g.black_id = ? AND g.white_id = ?".into() }
                _       => { params.push(Box::new(pid)); params.push(Box::new(oid));
                             params.push(Box::new(oid)); params.push(Box::new(pid));
                             "((g.white_id = ? AND g.black_id = ?) OR (g.white_id = ? AND g.black_id = ?))".into() }
            }
        } else {
            let color_filter = match c {
                "white" => { params.push(Box::new(pid)); "g.white_id = ?" }
                "black" => { params.push(Box::new(pid)); "g.black_id = ?" }
                _       => { params.push(Box::new(pid)); params.push(Box::new(pid)); "(g.white_id = ? OR g.black_id = ?)" }
            };
            let opponent_filter = if let Some(opp) = opponent {
                let norm = format!("{}%", normalize_name(opp));
                match c {
                    "white" => { params.push(Box::new(norm)); "AND pb.name_normalized LIKE ?" }
                    "black" => { params.push(Box::new(norm)); "AND pw.name_normalized LIKE ?" }
                    _ => {
                        params.push(Box::new(pid));
                        params.push(Box::new(norm.clone()));
                        params.push(Box::new(pid));
                        params.push(Box::new(norm));
                        "AND ((g.white_id = ? AND pb.name_normalized LIKE ?) OR (g.black_id = ? AND pw.name_normalized LIKE ?))"
                    }
                }
            } else { "" };
            format!("{color_filter} {opponent_filter}")
        };
        if let Some(f) = from  { params.push(Box::new(f.to_string())); }
        if let Some(t) = to    { params.push(Box::new(t.to_string())); }
        if let Some(e) = event { params.push(Box::new(format!("%{}%", e))); }
        if let Some(e) = eco   { params.push(Box::new(format!("{}%", e))); }
        if let Some(fm) = first_moves { params.push(Box::new(format!("{}%", strip_move_numbers(fm)))); }
        // Scope params (must match the SQL placeholder order: source, collection, visibility, fen).
        if let Some(cid) = collection_id { params.push(Box::new(cid)); }
        if let Some(v)   = visibility    { params.push(Box::new(v.to_string())); }
        if let Some(hash) = fen_hash  { params.push(Box::new(hash)); }
        if !count { params.push(Box::new(limit)); params.push(Box::new(offset)); }
        if count {
            return (format!(
                "SELECT COUNT(*) FROM games g
                 JOIN players pw ON g.white_id = pw.id
                 JOIN players pb ON g.black_id = pb.id
                 {pos_join}
                 WHERE {players_filter} {date_from_filter} {date_to_filter}
                 {event_filter} {eco_filter} {moves_filter} {source_filter} {collection_filter} {visibility_filter} {class_filter} {deleted_filter} {engine_filter} {fen_filter}"
            ), params);
        }
        return (format!(
            "SELECT g.id, pw.name, pb.name, g.white_elo, g.black_elo,
                    g.event, g.date, g.result, g.eco, g.move_count, g.opening_line, g.visibility, CAST(g.deleted_at AS VARCHAR), g.round{pgn_col}{move_num_col}
             FROM games g
             JOIN players pw ON g.white_id = pw.id
             JOIN players pb ON g.black_id = pb.id
             {pos_join}
             WHERE {players_filter} {date_from_filter} {date_to_filter}
             {event_filter} {eco_filter} {moves_filter} {source_filter} {collection_filter} {visibility_filter} {class_filter} {deleted_filter} {engine_filter} {fen_filter}
             ORDER BY {order} LIMIT ? OFFSET ?"
        ), params);
    } else if name.is_some() || fide_id.is_some() {
        let color_filter = match color.unwrap_or("any") {
            "white" => "AND g.white_id = p.id",
            "black" => "AND g.black_id = p.id",
            _       => "AND (g.white_id = p.id OR g.black_id = p.id)",
        };
        let player_filter = if fide_id.is_some() { "AND p.fide_id = ?" } else { "AND p.name_normalized LIKE ?" };
        if let Some(id) = fide_id {
            params.push(Box::new(id));
        } else {
            params.push(Box::new(format!("{}%", normalize_name(name.unwrap()))));
        }
        if let Some(f) = from        { params.push(Box::new(f.to_string())); }
        if let Some(t) = to          { params.push(Box::new(t.to_string())); }
        if let Some(e) = event       { params.push(Box::new(format!("%{}%", e))); }
        if let Some(e) = eco         { params.push(Box::new(format!("{}%", e))); }
        if let Some(fm) = first_moves { params.push(Box::new(format!("{}%", strip_move_numbers(fm)))); }

        if count {
            format!(
                "SELECT COUNT(*) FROM games g
                 JOIN players p  ON (g.white_id = p.id OR g.black_id = p.id)
                 JOIN players pw ON g.white_id = pw.id
                 JOIN players pb ON g.black_id = pb.id
                 {pos_join}
                 WHERE 1=1 {player_filter} {color_filter}
                 {date_from_filter} {date_to_filter} {event_filter} {eco_filter} {moves_filter} {source_filter} {collection_filter} {visibility_filter} {class_filter} {deleted_filter} {engine_filter} {fen_filter}"
            )
        } else {
            format!(
                "SELECT g.id, pw.name, pb.name, g.white_elo, g.black_elo,
                        g.event, g.date, g.result, g.eco, g.move_count, g.opening_line, g.visibility, CAST(g.deleted_at AS VARCHAR), g.round{pgn_col}{move_num_col}
                 FROM games g
                 JOIN players p  ON (g.white_id = p.id OR g.black_id = p.id)
                 JOIN players pw ON g.white_id = pw.id
                 JOIN players pb ON g.black_id = pb.id
                 {pos_join}
                 WHERE 1=1 {player_filter} {color_filter}
                 {date_from_filter} {date_to_filter} {event_filter} {eco_filter} {moves_filter} {source_filter} {collection_filter} {visibility_filter} {class_filter} {deleted_filter} {engine_filter} {fen_filter}
                 ORDER BY {order} LIMIT ? OFFSET ?"
            )
        }
    } else {
        let mut conditions: Vec<String> = Vec::new();
        if let Some(id) = white_fide_id {
            conditions.push("pw.fide_id = ?".into());
            params.push(Box::new(id));
        } else if let Some(w) = white {
            conditions.push("pw.name_normalized LIKE ?".into());
            params.push(Box::new(format!("%{}%", normalize_name(w))));
        }
        if let Some(id) = black_fide_id {
            conditions.push("pb.fide_id = ?".into());
            params.push(Box::new(id));
        } else if let Some(b) = black {
            conditions.push("pb.name_normalized LIKE ?".into());
            params.push(Box::new(format!("%{}%", normalize_name(b))));
        }
        if let Some(f) = from        { params.push(Box::new(f.to_string())); }
        if let Some(t) = to          { params.push(Box::new(t.to_string())); }
        if let Some(e) = event       { params.push(Box::new(format!("%{}%", e))); }
        if let Some(e) = eco         { params.push(Box::new(format!("{}%", e))); }
        if let Some(fm) = first_moves { params.push(Box::new(format!("{}%", strip_move_numbers(fm)))); }

        let where_clause = if conditions.is_empty() { "1=1".to_string() } else { conditions.join(" AND ") };

        if count {
            format!(
                "SELECT COUNT(*) FROM games g
                 JOIN players pw ON g.white_id = pw.id
                 JOIN players pb ON g.black_id = pb.id
                 {pos_join}
                 WHERE {where_clause}
                 {date_from_filter} {date_to_filter} {event_filter} {eco_filter} {moves_filter} {source_filter} {collection_filter} {visibility_filter} {class_filter} {deleted_filter} {engine_filter} {fen_filter}"
            )
        } else {
            format!(
                "SELECT g.id, pw.name, pb.name, g.white_elo, g.black_elo,
                        g.event, g.date, g.result, g.eco, g.move_count, g.opening_line, g.visibility, CAST(g.deleted_at AS VARCHAR), g.round{pgn_col}{move_num_col}
                 FROM games g
                 JOIN players pw ON g.white_id = pw.id
                 JOIN players pb ON g.black_id = pb.id
                 {pos_join}
                 WHERE {where_clause}
                 {date_from_filter} {date_to_filter} {event_filter} {eco_filter} {moves_filter} {source_filter} {collection_filter} {visibility_filter} {class_filter} {deleted_filter} {engine_filter} {fen_filter}
                 ORDER BY {order} LIMIT ? OFFSET ?"
            )
        }
    };

    // Scope filters apply to all branches; pushed in the same order they appear
    // in the SQL templates: collection, visibility — between moves_filter and fen_filter.
    if let Some(cid) = collection_id { params.push(Box::new(cid)); }
    if let Some(v)   = visibility    { params.push(Box::new(v.to_string())); }

    if let Some(hash) = fen_hash {
        params.push(Box::new(hash));
    }
    if !count {
        params.push(Box::new(limit));
        params.push(Box::new(offset));
    }

    (sql, params)
}

// ── Handlers ──────────────────────────────────────────────────────────────────

async fn collections_handler(State(state): State<AppState>) -> ApiResult<Vec<CollectionInfo>> {
    state.reads.run(|conn| {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, COUNT(gc.game_id)
             FROM collections c
             LEFT JOIN game_collections gc ON gc.collection_id = c.id
             GROUP BY c.id, c.name
             ORDER BY COUNT(gc.game_id) DESC, c.name",
        ).map_err(db_err)?;
        let rows = stmt.query_map([], |row| {
            Ok(CollectionInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                game_count: row.get(2)?,
            })
        }).map_err(db_err)?;
        let result: Vec<CollectionInfo> = rows.filter_map(|r| r.ok()).collect();
        Ok(Json(result))
    }).await
}

async fn sources_handler(State(state): State<AppState>) -> ApiResult<Vec<crate::sources::SourceStatus>> {
    state.reads.run(|conn| {
        crate::sources::list_status(conn).map(Json).map_err(db_err)
    }).await
}

#[derive(serde::Deserialize)]
struct SetEnabledBody {
    enabled: bool,
    /// Record the attribution acknowledgment in the same step (sent when enabling).
    #[serde(default)]
    credit_acked: bool,
    /// Kick off an immediate download+import for a feed on enable (#195). The
    /// wizard sends `false` — its own first-run pipeline handles the initial load.
    #[serde(default = "default_true")]
    sync: bool,
}
fn default_true() -> bool { true }

/// Enable or disable a source synchronously (#191). This is a quick mutation, not
/// a queued job, so it never piles up "Disable X" cards in the activity panel and
/// applies the moment the writer is free (instant when idle). Disabling also
/// cancels that source's in-flight sync/download/import right away — done before
/// the state write so the source actually stops instead of running on behind the
/// writer. The write still serializes on the single writer, so during a long
/// import of *another* source the persisted flag lands once that import drains;
/// the GUI reflects the choice optimistically in the meantime.
async fn set_source_enabled_handler(
    State(state): State<AppState>,
    AxumPath(key): AxumPath<String>,
    Json(body): Json<SetEnabledBody>,
) -> ApiResult<serde_json::Value> {
    if !body.enabled {
        for j in state.jobs.list() {
            let touches_this = j.params.get("source").and_then(|v| v.as_str()) == Some(key.as_str());
            let is_sync = matches!(
                j.job_type.as_str(),
                "sources_sync" | "sources_download" | "sources_import" | "download" | "import"
            );
            let active = matches!(j.status.as_str(), "queued" | "running" | "waiting");
            if touches_this && is_sync && active {
                state.jobs.cancel(&j.id);
            }
        }
    }

    // The state write is tiny but serializes behind any running import on the
    // single writer. On the interactive (Maintenance) path we fire it and don't
    // block the HTTP response — so the toggle never sits greyed for the duration
    // of *another* source's import; the GUI reflects the choice optimistically.
    // On the wizard path (sync=false) the writer is idle and the caller reads the
    // enabled set immediately afterward (startSetup), so we AWAIT to guarantee the
    // write is committed first.
    //
    // Apply this BEFORE dispatching the sync below: `submit` enqueues the sync
    // body on the SAME single writer (JobManager::submit → writer.spawn_fn), so a
    // sync dispatched first would make this tiny flag write wait behind the whole
    // (for a fresh TWIC enable, ~1500-issue) import — leaving the source reading
    // as *disabled* until the sync drained. Writing first lands the flag in
    // milliseconds, then the sync runs behind it. Still fire-and-forget, so the
    // HTTP response never blocks behind another source's in-flight import.
    let enabled = body.enabled;
    let acked = body.credit_acked;
    if body.sync {
        let key_w = key.clone();
        state.writer.spawn_fn(move |conn| {
            if acked {
                let _ = crate::sources::acknowledge(conn, &key_w);
            }
            let _ = crate::sources::set_enabled(conn, &key_w, enabled);
        });
    } else {
        let key_w = key.clone();
        state
            .writer
            .run(move |conn| {
                if acked {
                    let _ = crate::sources::acknowledge(conn, &key_w);
                }
                let _ = crate::sources::set_enabled(conn, &key_w, enabled);
            })
            .await;
    }

    // #195: enabling a *feed* kicks off an immediate sync so the user doesn't wait
    // for the scheduler's next tick. Dispatched AFTER the enable write above so the
    // flag is persisted first (see the note there). Skipped for bulk sources
    // (Ajedrez has its own one-shot action, #196), and if a sync is already in
    // flight. NOT gated on the setup sentinel: the wizard's own enables pass
    // sync=false, so an interactive re-enable during first-run (e.g. after
    // disabling a feed mid-onboarding) must still queue a sync — the scheduler is
    // held off during first-run, so this is the only thing that would. On success
    // the sync requests the coalesced maintenance pass, which runs once it drains.
    if body.enabled && body.sync {
        let is_feed = crate::sources::get(&key)
            .map(|s| s.kind == crate::sources::SourceKind::Feed)
            .unwrap_or(false);
        let already_syncing = state.jobs.list().iter().any(|j| {
            matches!(j.job_type.as_str(), "sources_sync" | "sources_download" | "sources_import")
                && j.params.get("source").and_then(|v| v.as_str()) == Some(key.as_str())
                && matches!(j.status.as_str(), "queued" | "running" | "waiting")
        });
        if is_feed {
            if !already_syncing {
                // Download + Import pair in one cluster (see spawn_first_run_pipeline).
                let cluster = state.jobs.next_cluster_id();
                state.jobs.submit_in_cluster(
                    "sources_download".into(),
                    serde_json::json!({ "source": key }),
                    Some(cluster.clone()),
                );
                state.jobs.submit_in_cluster(
                    "sources_import".into(),
                    serde_json::json!({ "source": key }),
                    Some(cluster),
                );
            }
            // Pin the coalesced maintenance the moment a feed is enabled, so the
            // "Prepare database" row appears at the tail of the queue right away —
            // matching the wizard, which requests it up front. It's idempotent and
            // sticky: toggling feeds on/off keeps exactly one pending pass at the
            // end (each sync re-requests it too), and it only runs once the sync
            // queue drains. Placed AFTER submit so a concurrent maybe_run reads the
            // just-queued sync as busy and can't start maintenance early.
            state.jobs.request_maintenance();
        }
    }

    Ok(msg(format!(
        "Source '{}' {}.",
        key,
        if enabled { "enabled" } else { "disabled" }
    )))
}

// ── Update schedule (#194) ────────────────────────────────────────────────────

#[derive(serde::Serialize)]
struct ScheduleInfo {
    /// Off-peak daily check time, minutes past local midnight (0–1439).
    daily_minute: i64,
    /// Next occurrence of that time (local ISO) — when feeds are next checked.
    next_check: String,
    /// When the local FIDE player list was last refreshed (ISO), or null.
    fide_last_refreshed: Option<String>,
    /// Whether a FIDE-list refresh is currently due (monthly cadence).
    fide_due: bool,
}

#[derive(serde::Deserialize)]
struct SetScheduleBody {
    /// Minutes past local midnight for the daily check (wrapped into 0–1439).
    daily_minute: i64,
}

/// The daily update-check time + next run + FIDE-list refresh status (#194).
async fn get_schedule_handler(State(state): State<AppState>) -> ApiResult<ScheduleInfo> {
    let (daily_minute, fide_last_refreshed, fide_due) = state
        .reads
        .run(|conn| {
            let dm: i64 = conn
                .query_row("SELECT daily_minute FROM schedule WHERE id = 1", [], |r| {
                    Ok(r.get::<_, i32>(0)? as i64)
                })
                .unwrap_or(240);
            let fide: Option<String> = conn
                .query_row(
                    "SELECT CAST(fide_refreshed_at AS VARCHAR) FROM schedule WHERE id = 1",
                    [],
                    |r| r.get(0),
                )
                .ok()
                .flatten();
            let due = crate::fide::refresh_due(conn).unwrap_or(false);
            Ok::<_, (StatusCode, String)>((dm, fide, due))
        })
        .await?;
    Ok(Json(ScheduleInfo {
        daily_minute,
        next_check: crate::scheduler::next_scheduled(daily_minute)
            .format("%Y-%m-%dT%H:%M:%S")
            .to_string(),
        fide_last_refreshed,
        fide_due,
    }))
}

/// Set the daily update-check time (#194).
async fn set_schedule_handler(
    State(state): State<AppState>,
    Json(body): Json<SetScheduleBody>,
) -> ApiResult<serde_json::Value> {
    let dm = body.daily_minute.rem_euclid(1440);
    state
        .writer
        .run(move |conn| {
            conn.execute(
                "UPDATE schedule SET daily_minute = ? WHERE id = 1",
                duckdb::params![dm as i32],
            )
            .map_err(db_err)?;
            Ok(msg(format!(
                "Daily update check set to {:02}:{:02}.",
                dm / 60,
                dm % 60
            )))
        })
        .await
}

async fn status_handler(State(state): State<AppState>) -> ApiResult<StatusInfo> {
    let db_path = state.db_path.display().to_string();
    let data_dir = state
        .db_path
        .parent()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let phase = *state.setup.lock().unwrap();
    state.reads.run(move |conn| {
        let games: i64 = conn.query_row("SELECT COUNT(*) FROM games WHERE deleted_at IS NULL", [], |r| r.get(0)).unwrap_or(0);
        Ok(Json(StatusInfo {
            version:     env!("CARGO_PKG_VERSION").to_string(),
            api_version: API_VERSION,
            db_path,
            data_dir,
            // TWIC issues imported. Keyed by source_key now (#40) rather than the
            // legacy id<1e6 convention, so a future feed source can't be
            // miscounted here. `imported` drops ids registered but never
            // downloaded (old issues no longer offered as zips).
            issues:     conn.query_row("SELECT COUNT(*) FROM source_items WHERE source_key = 'twic' AND imported = TRUE", [], |r| r.get(0)).unwrap_or(0),
            local_imports: conn.query_row("SELECT COUNT(*) FROM source_items WHERE source_key = 'manual' AND imported = TRUE", [], |r| r.get(0)).unwrap_or(0),
            games,
            players:    conn.query_row("SELECT COUNT(*) FROM players", [], |r| r.get(0)).unwrap_or(0),
            positions:  conn.query_row("SELECT COUNT(*) FROM positions", [], |r| r.get(0)).unwrap_or(0),
            deleted_games: conn.query_row("SELECT COUNT(*) FROM games WHERE deleted_at IS NOT NULL", [], |r| r.get(0)).unwrap_or(0),
            // Latest imported TWIC issue number (TWIC reuses the issue number as
            // its ledger id, so MAX(id) within the twic source is the latest).
            last_twic_issue: conn.query_row(
                "SELECT MAX(id) FROM source_items WHERE source_key = 'twic' AND imported = TRUE",
                [],
                |r| r.get(0),
            ).unwrap_or(None),
            // Publication date and import timestamp of that same latest issue.
            // ORDER BY id DESC LIMIT 1 picks the row whose id == MAX(id) above,
            // so the number and both dates always correspond.
            last_twic_published: conn.query_row(
                "SELECT CAST(published_at AS VARCHAR) FROM source_items \
                 WHERE source_key = 'twic' AND imported = TRUE \
                 ORDER BY id DESC LIMIT 1",
                [],
                |r| r.get(0),
            ).unwrap_or(None),
            last_twic_imported: conn.query_row(
                "SELECT CAST(imported_at AS VARCHAR) FROM source_items \
                 WHERE source_key = 'twic' AND imported = TRUE AND imported_at IS NOT NULL \
                 ORDER BY id DESC LIMIT 1",
                [],
                |r| r.get(0),
            ).unwrap_or(None),
            setup_status: phase.status_str(games).to_string(),
        }))
    }).await
}

async fn players_handler(
    State(state): State<AppState>,
    Query(q): Query<PlayersQuery>,
) -> ApiResult<Vec<PlayerInfo>> {
    state.reads.run(move |conn| {
        let mut params: Vec<Box<dyn duckdb::ToSql>> = Vec::new();

        // Identity predicate on alias `p` (exact FIDE id, name prefix, or none).
        // Its bound param is pushed below AFTER any collection_id, matching the
        // order the SQL references them (collection_id sits in the JOIN).
        let id_pred = if q.fide_id.is_some() {
            "p.fide_id = ?"
        } else if q.name.is_some() {
            "p.name_normalized LIKE ?"
        } else {
            ""
        };

        let sql = if let Some(cid) = q.collection_id {
            // Collection-scoped (mirrors the Games page's Collection filter): keep
            // only players with games in the collection, and count/order by their
            // games *within* it so the count matches the scoped game list.
            params.push(Box::new(cid));
            if let Some(id) = q.fide_id {
                params.push(Box::new(id));
            } else if let Some(ref name) = q.name {
                params.push(Box::new(format!("{}%", normalize_name(name))));
            }
            let where_extra = if id_pred.is_empty() { String::new() } else { format!("AND {id_pred}") };
            format!("
                SELECT p.id, p.name, p.fide_id, COUNT(*) AS game_count, p.platform
                FROM players p
                JOIN games g ON (g.white_id = p.id OR g.black_id = p.id)
                JOIN game_collections gc ON gc.game_id = g.id AND gc.collection_id = ?
                WHERE 1=1 {where_extra}
                GROUP BY p.id, p.name, p.fide_id, p.platform
                ORDER BY game_count DESC LIMIT 50")
        } else {
            // Unscoped: the pre-aggregated players.game_count is fastest.
            if let Some(id) = q.fide_id {
                params.push(Box::new(id));
            } else if let Some(ref name) = q.name {
                params.push(Box::new(format!("{}%", normalize_name(name))));
            }
            let where_clause = if id_pred.is_empty() { String::new() } else { format!("WHERE {id_pred}") };
            format!("SELECT p.id, p.name, p.fide_id, p.game_count, p.platform FROM players p {where_clause} ORDER BY p.game_count DESC LIMIT 50")
        };

        let params_ref: Vec<&dyn duckdb::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt.query_map(params_ref.as_slice(), |row| {
            Ok(PlayerInfo { id: row.get(0)?, name: row.get(1)?, fide_id: row.get(2)?, game_count: row.get(3)?, platform: row.get(4)? })
        }).map_err(db_err)?;
        Ok(Json(rows.flatten().collect()))
    }).await
}

async fn games_handler(
    State(state): State<AppState>,
    Query(q): Query<GamesQuery>,
) -> ApiResult<serde_json::Value> {
    if let Some(ref name) = q.name {
        if name.trim().len() < 2 {
            return Err((StatusCode::BAD_REQUEST, "name must be at least 2 characters".into()));
        }
    }

    let fen_hash: Option<i64> = if let Some(ref fen_str) = q.fen {
        let parsed = fen_str.parse::<Fen>()
            .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
        let board: Chess = parsed.into_position(shakmaty::CastlingMode::Standard)
            .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
        let hash: Zobrist64 = board.zobrist_hash(EnPassantMode::Legal);
        Some(hash.0 as i64)
    } else {
        None
    };

    state.reads.run(move |conn| {
        // A `collection` name filter resolves to the same collection_id predicate;
        // an explicit collection_id (the GUI) wins. Unknown name → id -1 (matches
        // nothing) so coverage stays well-defined.
        let collection_id = match (q.collection_id, q.collection.as_deref()) {
            (Some(id), _) => Some(id),
            (None, Some(name)) => Some(
                conn.query_row(
                    "SELECT id FROM collections WHERE name = ?",
                    duckdb::params![name],
                    |r| r.get::<_, i32>(0),
                ).unwrap_or(-1),
            ),
            (None, None) => None,
        };
        let (sql, params) = build_games_sql(
            q.name.as_deref(), q.fide_id, q.player_id, q.color.as_deref(), q.opponent.as_deref(),
            q.opponent_id,
            q.white.as_deref(), q.black.as_deref(), q.white_fide_id, q.black_fide_id,
            q.event.as_deref(), q.eco.as_deref(), q.first_moves.as_deref(),
            q.from.as_deref(), q.to.as_deref(),
            fen_hash,
            collection_id, q.visibility.as_deref(), q.time_class.as_deref(), q.study.as_deref(),
            q.include_deleted,
            q.pgn, q.count, q.exclude_engines, q.sort.as_deref(), q.limit, q.offset,
        );
        let params_ref: Vec<&dyn duckdb::ToSql> = params.iter().map(|p| p.as_ref()).collect();

        if q.count {
            let n: i64 = conn.query_row(&sql, params_ref.as_slice(), |r| r.get(0)).map_err(db_err)?;
            return Ok(Json(serde_json::json!({ "count": n })));
        }

        // Column layout: 0-10 fixed, visibility at 11, deleted_at at 12, round
        // at 13, then optional pgn (14), then optional move_number.
        let pgn_col: i32      = if q.pgn              { 14 } else { -1 };
        let move_num_col: i32 = if fen_hash.is_some() { if q.pgn { 15 } else { 14 } } else { -1 };

        let mut stmt = conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt.query_map(params_ref.as_slice(), |row| {
            Ok(GameSummary {
                id: row.get(0)?, white: row.get(1)?, black: row.get(2)?,
                white_elo: row.get(3)?, black_elo: row.get(4)?,
                event: row.get(5)?, date: row.get(6)?, result: row.get(7)?,
                eco: row.get(8)?, move_count: row.get(9)?, opening_line: row.get(10)?,
                visibility: row.get(11)?,
                deleted_at: row.get(12)?,
                round: row.get(13)?,
                pgn:         if pgn_col      >= 0 { row.get(pgn_col as usize)?      } else { None },
                move_number: if move_num_col >= 0 { Some(row.get(move_num_col as usize)?) } else { None },
            })
        }).map_err(db_err)?;

        let games: Vec<GameSummary> = rows.flatten().collect();
        Ok(Json(serde_json::to_value(&games).map_err(db_err)?))
    }).await
}

async fn game_by_id_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
) -> ApiResult<GameDetail> {
    state.reads.run(move |conn| {
        let sql = "
            SELECT g.id, pw.name, pb.name, pw.fide_id, pb.fide_id,
                   g.white_elo, g.black_elo,
                   g.event, g.date, g.result, g.eco, g.move_count, g.pgn,
                   g.visibility,
                   CAST(g.deleted_at AS VARCHAR),
                   g.white_id, g.black_id
            FROM games g
            JOIN players pw ON g.white_id = pw.id
            JOIN players pb ON g.black_id = pb.id
            WHERE g.id = ?";
        let mut detail = conn.query_row(sql, duckdb::params![id], |row| {
            Ok(GameDetail {
                id: row.get(0)?, white: row.get(1)?, black: row.get(2)?,
                white_id: row.get(15)?, black_id: row.get(16)?,
                white_fide_id: row.get(3)?, black_fide_id: row.get(4)?,
                white_elo: row.get(5)?, black_elo: row.get(6)?,
                event: row.get(7)?, date: row.get(8)?, result: row.get(9)?,
                eco: row.get(10)?, move_count: row.get(11)?, pgn: row.get(12)?,
                visibility: row.get(13)?,
                collections: Vec::new(),
                deleted_at: row.get(14)?,
                study: None,
                study_stage: None,
            })
        }).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;

        let mut cstmt = conn.prepare(
            "SELECT c.name FROM game_collections gc
             JOIN collections c ON c.id = gc.collection_id
             WHERE gc.game_id = ? ORDER BY c.name"
        ).map_err(db_err)?;
        let rows = cstmt.query_map(duckdb::params![id], |r| r.get::<_, String>(0)).map_err(db_err)?;
        detail.collections = rows.filter_map(|r| r.ok()).collect();
        detail.study = crate::study::of_game(conn, id).map_err(db_err)?;
        detail.study_stage = detail.study.as_ref().map(|s| s.stage(&crate::study::today()));

        Ok(Json(detail))
    }).await
}

async fn position_handler(
    State(state): State<AppState>,
    Query(q): Query<PositionQuery>,
) -> ApiResult<serde_json::Value> {
    let fen_str = q.fen.ok_or_else(|| (StatusCode::BAD_REQUEST, "fen parameter required".to_string()))?;

    let parsed_fen: Fen = fen_str.parse()
        .map_err(|e: shakmaty::fen::ParseFenError| db_err(e.to_string()))?;
    let board: Chess = parsed_fen
        .into_position(shakmaty::CastlingMode::Standard)
        .map_err(|e| db_err(e.to_string()))?;
    let hash: Zobrist64 = board.zobrist_hash(EnPassantMode::Legal);
    let hash_i64: i64 = hash.0 as i64;

    let count = q.count;
    state.reads.run(move |conn| {
        if count {
            let n: i64 = conn.query_row(
                "SELECT COUNT(*) FROM positions p
                 JOIN games g ON g.id = p.game_id
                 WHERE p.zobrist_hash = ? AND g.deleted_at IS NULL",
                duckdb::params![hash_i64], |r| r.get(0),
            ).map_err(db_err)?;
            return Ok(Json(serde_json::json!({ "count": n })));
        }

        let sql = "
            SELECT g.id, pw.name, pb.name, g.white_elo, g.black_elo,
                   g.event, g.date, g.result, p.move_number
            FROM positions p
            JOIN games g    ON p.game_id = g.id
            JOIN players pw ON g.white_id = pw.id
            JOIN players pb ON g.black_id = pb.id
            WHERE p.zobrist_hash = ? AND g.deleted_at IS NULL
            ORDER BY g.date DESC NULLS LAST
            LIMIT 100";

        let mut stmt = conn.prepare(sql).map_err(db_err)?;
        let rows = stmt.query_map(duckdb::params![hash_i64], |row| {
            Ok(PositionGame {
                id: row.get(0)?, white: row.get(1)?, black: row.get(2)?,
                white_elo: row.get(3)?, black_elo: row.get(4)?,
                event: row.get(5)?, date: row.get(6)?, result: row.get(7)?,
                move_number: row.get(8)?,
            })
        }).map_err(db_err)?;

        let games: Vec<PositionGame> = rows.flatten().collect();
        Ok(Json(serde_json::to_value(&games).map_err(db_err)?))
    }).await
}

async fn position_moves_handler(
    State(state): State<AppState>,
    Query(q): Query<PositionMovesQuery>,
) -> ApiResult<Vec<MoveStats>> {
    if q.fen.is_some() && q.first_moves.is_some() {
        return Err((StatusCode::BAD_REQUEST, "fen and first_moves are mutually exclusive".into()));
    }

    let board: Chess = if let Some(ref fen_str) = q.fen {
        let parsed: Fen = fen_str.parse()
            .map_err(|e: shakmaty::fen::ParseFenError| (StatusCode::BAD_REQUEST, e.to_string()))?;
        parsed.into_position(shakmaty::CastlingMode::Standard)
            .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?
    } else if let Some(ref fm) = q.first_moves {
        let mut pos = Chess::default();
        for token in strip_move_numbers(fm).split_whitespace() {
            let san: San = token.parse()
                .map_err(|_| (StatusCode::BAD_REQUEST, format!("invalid move: {}", token)))?;
            let mv = san.to_move(&pos)
                .map_err(|_| (StatusCode::BAD_REQUEST, format!("illegal move: {}", token)))?;
            pos.play_unchecked(mv);
        }
        pos
    } else {
        Chess::default()
    };
    let hash_i64 = board.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0 as i64;

    let name_pattern = q.name.as_deref().map(|n| format!("%{}%", normalize_name(n)));
    let white_pattern = q.white.as_deref().map(|n| format!("%{}%", normalize_name(n)));
    let black_pattern = q.black.as_deref().map(|n| format!("%{}%", normalize_name(n)));
    state.reads.run(move |conn| {
        let stats = crate::db::queries::position_moves(
            conn, hash_i64, Some(&board),
            q.player_id,
            name_pattern.as_deref(),
            q.fide_id,
            q.color.as_deref().unwrap_or("any"),
            white_pattern.as_deref(),
            black_pattern.as_deref(),
            q.white_fide_id,
            q.black_fide_id,
            q.from.as_deref(),
            q.to.as_deref(),
            q.visibility.as_deref(),
            q.collection_id,
            q.exclude_engines,
        ).map_err(db_err)?;
        Ok(Json(stats.into_iter().map(MoveStats::from).collect()))
    }).await
}

#[derive(Deserialize)]
struct CloudEvalQuery {
    fen: String,
    /// `refresh=true` bypasses the cache and re-fetches (the panel's reload button).
    #[serde(default)]
    refresh: bool,
    /// `cached_only=true`: what the cache holds, and never a request out —
    /// for a paused tab.
    #[serde(default)]
    cached_only: bool,
}

/// FEN → Zobrist hash (same scheme as the positions index), the cloud-eval cache key.
fn fen_zobrist(fen: &str) -> std::result::Result<i64, (StatusCode, String)> {
    let parsed: Fen = fen.parse()
        .map_err(|e: shakmaty::fen::ParseFenError| (StatusCode::BAD_REQUEST, e.to_string()))?;
    let board: Chess = parsed.into_position(shakmaty::CastlingMode::Standard)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(board.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0 as i64)
}

// ── Opening repertoire (#327) ─────────────────────────────────────────────────

async fn repertoire_list_handler(State(state): State<AppState>) -> ApiResult<Vec<crate::repertoire::BookWithChapters>> {
    state.reads.run(|conn| crate::repertoire::list(conn).map(Json).map_err(db_err)).await
}

#[derive(Deserialize)]
struct BookBody {
    name: Option<String>,
    color: Option<String>,
    /// Absent: unchanged; null: cleared.
    #[serde(default, deserialize_with = "deserialize_nullable")]
    author: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    description: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    url: Option<Option<String>>,
    ord: Option<i64>,
    active: Option<bool>,
    /// The chapter the daily review takes new moves from; null: none.
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    learning_chapter_id: Option<Option<i64>>,
}

/// A field that may be absent (None), null (Some(None)) or set (Some(Some)).
fn deserialize_nullable<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

fn deserialize_nullable_id<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<i64>>, D::Error> {
    Option::<i64>::deserialize(d).map(Some)
}

async fn repertoire_book_create_handler(State(state): State<AppState>, Json(b): Json<BookBody>) -> ApiResult<crate::repertoire::Book> {
    state.writer.run(move |conn| {
        let name = b.name.unwrap_or_default();
        let color = b.color.unwrap_or_else(|| "white".to_string());
        crate::repertoire::create_book(conn, &name, &color, b.author.flatten().as_deref(), b.description.flatten().as_deref(), b.url.flatten().as_deref())
            .map(Json).map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
    }).await
}

async fn repertoire_book_update_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Json(b): Json<BookBody>) -> ApiResult<crate::repertoire::Book> {
    state.writer.run(move |conn| {
        let patch = crate::repertoire::BookPatch { name: b.name, color: b.color, author: b.author, description: b.description, url: b.url, ord: b.ord, active: b.active, learning_chapter_id: b.learning_chapter_id };
        crate::repertoire::update_book(conn, id, patch).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
    }).await
}

async fn repertoire_book_delete_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::repertoire::delete_book(conn, id).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
        Ok(msg(format!("Book {id} deleted.")))
    }).await
}

#[derive(Deserialize)]
struct ChaptersAddBody {
    /// The one chapter's name (an empty chapter, or a PGN with one game).
    name: Option<String>,
    /// PGN text: one chapter per game.
    pgn: Option<String>,
    /// The file the PGN came from (its name without the extension): names
    /// the chapters its headers do not.
    file: Option<String>,
    /// Model games rather than chapters: one per game, its headers kept.
    model: Option<bool>,
}

async fn repertoire_chapters_add_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Json(b): Json<ChaptersAddBody>) -> ApiResult<Vec<crate::repertoire::ChapterSummary>> {
    state.writer.run(move |conn| {
        crate::repertoire::add_chapters_as(conn, id, b.name.as_deref(), b.pgn.as_deref(), b.file.as_deref(), b.model.unwrap_or(false))
            .map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))
    }).await
}

async fn repertoire_chapter_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> ApiResult<crate::repertoire::ChapterDetail> {
    state.reads.run(move |conn| crate::repertoire::get_chapter(conn, id).map(Json).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))).await
}

#[derive(Deserialize)]
struct ChapterBody {
    name: Option<String>,
    ord: Option<i64>,
    active: Option<bool>,
    book_id: Option<i64>,
    model: Option<bool>,
    result: Option<String>,
    /// true / false: shown as a model or a reference game; null: told by its
    /// comments again. Left out: unchanged.
    #[serde(default, deserialize_with = "some_option")]
    annotated: Option<Option<bool>>,
    /// true / false: an overview chapter or not; null: told by its name
    /// again. Left out: unchanged.
    #[serde(default, deserialize_with = "some_option")]
    overview: Option<Option<bool>>,
}

/// A field present — `null` included — as `Some`, apart from one left out.
fn some_option<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

async fn repertoire_chapter_update_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Json(b): Json<ChapterBody>) -> ApiResult<crate::repertoire::ChapterSummary> {
    state.writer.run(move |conn| {
        let patch = crate::repertoire::ChapterPatch { name: b.name, ord: b.ord, active: b.active, book_id: b.book_id, model: b.model, result: b.result, annotated: b.annotated, overview: b.overview };
        crate::repertoire::update_chapter(conn, id, patch).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
    }).await
}

async fn repertoire_chapter_moves_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Json(b): Json<MovesBody>) -> ApiResult<crate::repertoire::ChapterSummary> {
    state.writer.run(move |conn| {
        crate::repertoire::set_moves(conn, id, &b.moves).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))
    }).await
}

async fn repertoire_chapter_delete_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::repertoire::delete_chapter(conn, id).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
        Ok(msg(format!("Chapter {id} deleted.")))
    }).await
}

async fn repertoire_book_pgn_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> std::result::Result<String, (StatusCode, String)> {
    state.reads.run(move |conn| crate::repertoire::book_pgn(conn, id).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))).await
}

#[derive(Deserialize)]
struct ChapterStatsQuery {
    /// Only what is stored: an empty analysis when the chapter has none,
    /// never worked out on the spot (3–6 s).
    stored: Option<bool>,
}

/// A chapter's analysis for practice — the database's figures for every
/// position (docs/design/opening-repertoire.md, Practice): the stored one,
/// else worked out now.
async fn repertoire_chapter_stats_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Query(q): Query<ChapterStatsQuery>) -> ApiResult<crate::repertoire::Analysis> {
    state.reads.run(move |conn| {
        let err = |e: anyhow::Error| (StatusCode::NOT_FOUND, format!("{e:#}"));
        // The ends of the lines with Stockfish's evaluation, as kept now.
        let with_evals = |mut a: crate::repertoire::Analysis| {
            let _ = crate::repertoire::attach_engine_evals(conn, id, &mut a.positions);
            a
        };
        if let Some(a) = crate::repertoire::stored_analysis(conn, id).map_err(err)? { return Ok(Json(with_evals(a))); }
        let positions = if q.stored.unwrap_or(false) { Vec::new() } else { crate::repertoire::chapter_stats(conn, id).map_err(err)? };
        Ok(Json(with_evals(crate::repertoire::Analysis { analysed_at: None, chapter_updated: None, positions })))
    }).await
}

#[derive(Deserialize)]
struct EvaluateBody { fen: String }

/// One position evaluated at a time, whoever asks: a Stockfish process each
/// would crowd the computer.
static EVALUATING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A position evaluated by Stockfish as the ends of the lines are — to the
/// depth of the repertoire's settings, at most two minutes, making way for
/// the Engine panel — and kept with the engine's results, where a chapter's
/// figures find it. The phone trainer asks for a position without an
/// evaluation. One kept as deep already is answered at once.
async fn repertoire_evaluate_handler(State(state): State<AppState>, Json(b): Json<EvaluateBody>) -> ApiResult<crate::repertoire::LineEndEval> {
    let fen = crate::engine::clean_fen(&b.fen).ok_or((StatusCode::BAD_REQUEST, "not a legal position".to_string()))?;
    if crate::engine::legal_moves(&fen) == 0 {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, "checkmate or stalemate: nothing to evaluate".to_string()));
    }
    let depth = match crate::repertoire::settings().line_end_depth { 0 => crate::repertoire::LINE_END_DEPTH, d => d };
    let kept = |state: &AppState, fen: &str| {
        let fen = fen.to_string();
        let reads = state.reads.clone();
        async move { reads.run(move |conn| crate::repertoire::kept_eval(conn, &fen).ok().flatten()).await }
    };
    if let Some(e) = kept(&state, &fen).await.filter(|e| e.depth >= depth) { return Ok(Json(e)); }
    let _one = EVALUATING.lock().await;
    // Asked meanwhile by another: kept by now.
    if let Some(e) = kept(&state, &fen).await.filter(|e| e.depth >= depth) { return Ok(Json(e)); }
    let panel = state.engine.clone();
    let mut bg = panel.background().await.map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let since = std::time::Instant::now();
    let snap = loop {
        // The Engine panel searching: wait until it is idle, a while.
        if panel.busy() {
            if since.elapsed() > std::time::Duration::from_secs(300) {
                return Err((StatusCode::SERVICE_UNAVAILABLE, "Stockfish is busy in the Engine panel on the computer — try again later".to_string()));
            }
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            continue;
        }
        let (ident, key) = (bg.ident.clone(), crate::engine::position_key(&fen));
        let lines = state.reads.run(move |conn| crate::engine::kept_lines(conn, &ident, &key)).await;
        let p = panel.clone();
        match bg.search(&fen, depth, lines, crate::jobs::LINE_END_MAX, move || p.busy()).await {
            Ok(None) => continue,
            Ok(Some(snap)) => break snap,
            Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("Stockfish: {e}"))),
        }
    };
    let best = snap.lines.iter().min_by_key(|l| l.multipv).cloned()
        .ok_or((StatusCode::UNPROCESSABLE_ENTITY, "nothing to evaluate".to_string()))?;
    let (kind, ident, key) = (bg.kind, bg.ident.clone(), crate::engine::position_key(&fen));
    let keep = snap.clone();
    state.reads.run(move |conn| crate::engine::save_eval(conn, kind, &ident, &key, &keep))
        .await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")))?;
    Ok(Json(crate::repertoire::LineEndEval { cp: best.eval_cp, mate: best.mate, depth: snap.depth, engine: bg.ident.clone() }))
}

#[derive(Deserialize)]
struct ChapterMineQuery { player_id: i64, scope: Option<String>, classes: Option<String> }

/// Which of one's games count (#90): the scope — all, over the board only,
/// online only — and the time classes ("blitz,rapid,none").
fn filter_of(scope: &Option<String>, classes: &Option<String>) -> Result<crate::accounts::Filter, (StatusCode, String)> {
    crate::accounts::Filter::parse(scope.as_deref(), classes.as_deref()).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))
}

/// One's own games through a chapter's positions, looked up live: with the
/// book's colour, from the period the settings give.
async fn repertoire_chapter_mine_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Query(q): Query<ChapterMineQuery>) -> ApiResult<crate::repertoire::OwnGames> {
    let filter = filter_of(&q.scope, &q.classes)?;
    state.reads.run(move |conn| crate::repertoire::chapter_mine(conn, id, q.player_id, filter).map(Json).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))).await
}

#[derive(Deserialize)]
struct MatchBody { moves: Vec<String>, color: String }

/// The chapters a game's line went into, in the books of one colour.
async fn repertoire_match_handler(State(state): State<AppState>, Json(b): Json<MatchBody>) -> ApiResult<Vec<crate::repertoire::LineMatch>> {
    state.reads.run(move |conn| crate::repertoire::match_line(conn, &b.moves, &b.color).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

/// One's own games across a book's chapters, looked up live.
async fn repertoire_book_mine_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Query(q): Query<ChapterMineQuery>) -> ApiResult<crate::repertoire::BookGames> {
    let filter = filter_of(&q.scope, &q.classes)?;
    state.reads.run(move |conn| crate::repertoire::book_mine(conn, id, q.player_id, filter).map(Json).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))).await
}

/// One's games in a chapter, with how far each followed it.
async fn repertoire_chapter_games_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Query(q): Query<ChapterMineQuery>) -> ApiResult<crate::repertoire::ChapterGameList> {
    let filter = filter_of(&q.scope, &q.classes)?;
    state.reads.run(move |conn| crate::repertoire::chapter_games(conn, id, q.player_id, filter).map(Json).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))).await
}

/// One's games in a book's opening, with the chapter each went into.
async fn repertoire_book_games_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Query(q): Query<ChapterMineQuery>) -> ApiResult<crate::repertoire::BookGameList> {
    let filter = filter_of(&q.scope, &q.classes)?;
    state.reads.run(move |conn| crate::repertoire::book_games(conn, id, q.player_id, filter).map(Json).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))).await
}

// ── One's online accounts (#90) ──────────────────────────────────────────────

#[derive(Deserialize)]
struct AccountBody { platform: String, username: String, player_id: i64, from: Option<String> }

#[derive(Deserialize)]
struct AccountEnabledBody { enabled: bool }

#[derive(Deserialize)]
struct AccountFromBody { from: Option<String> }

#[derive(Deserialize)]
struct RecentQuery { days: Option<u32>, scope: Option<String>, classes: Option<String>, limit: Option<usize> }

/// The linked accounts, with their last sync.
async fn accounts_handler(State(state): State<AppState>) -> ApiResult<Vec<crate::accounts::Account>> {
    state.reads.run(|conn| crate::accounts::list(conn).map(Json).map_err(db_err)).await
}

/// Link a handle on Lichess or Chess.com to a local player.
async fn account_add_handler(State(state): State<AppState>, Json(b): Json<AccountBody>) -> ApiResult<crate::accounts::Account> {
    let platform = crate::accounts::Platform::parse(&b.platform)
        .ok_or_else(|| (StatusCode::BAD_REQUEST, format!("platform must be lichess or chesscom, not {:?}", b.platform)))?;
    state.writer.run(move |conn| {
        crate::accounts::add(conn, platform, &b.username, b.player_id, b.from.as_deref()).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))
    }).await
}

/// Unlink an account; its games stay.
async fn account_delete_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::accounts::remove(conn, id).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))?;
        Ok(msg(format!("Account {id} unlinked.")))
    }).await
}

async fn account_enabled_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Json(b): Json<AccountEnabledBody>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::accounts::set_enabled(conn, id, b.enabled).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))?;
        Ok(msg(format!("Account {id} {}.", if b.enabled { "enabled" } else { "disabled" })))
    }).await
}

/// From which day the account's games are synced; none for all.
async fn account_from_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Json(b): Json<AccountFromBody>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::accounts::set_from(conn, id, b.from.as_deref()).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))?;
        Ok(msg(format!("Account {id}: games from {}.", b.from.as_deref().unwrap_or("the start"))))
    }).await
}

/// Sync one account now — a job, followed in Activity.
async fn account_sync_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> ApiResult<serde_json::Value> {
    let job = state.jobs.submit("sync_accounts".to_string(), serde_json::json!({ "account": id }));
    Ok(Json(serde_json::json!({ "job_id": job })))
}

/// Sync every enabled account now.
async fn accounts_sync_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    let job = state.jobs.submit("sync_accounts".to_string(), serde_json::json!({}));
    Ok(Json(serde_json::json!({ "job_id": job })))
}

/// One's games of the last days — one's handles' too — each with how it
/// stood to the repertoire.
async fn player_recent_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>, Query(q): Query<RecentQuery>) -> ApiResult<crate::repertoire::RecentGames> {
    let filter = filter_of(&q.scope, &q.classes)?;
    let days = q.days.unwrap_or(7).clamp(1, 366);
    let limit = q.limit.unwrap_or(200).clamp(1, 2000);
    state.reads.run(move |conn| crate::repertoire::recent_games(conn, id, days, filter, limit).map(Json).map_err(db_err)).await
}

#[derive(Deserialize)]
struct BooksImportBody { pgn: String, file: Option<String> }

/// Books from a PGN exported by LPDO (a book, or a backup of them all), made
/// again one to one.
async fn repertoire_import_handler(State(state): State<AppState>, Json(b): Json<BooksImportBody>) -> ApiResult<Vec<crate::repertoire::Book>> {
    state.writer.run(move |conn| crate::repertoire::import_books(conn, &b.pgn, b.file.as_deref()).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

/// Books from a zip of PGNs — a zipped backup, or PGNs zipped by hand: each
/// `.pgn` in it imported as if picked on its own.
async fn repertoire_import_zip_handler(State(state): State<AppState>, body: axum::body::Bytes) -> ApiResult<Vec<crate::repertoire::Book>> {
    state.writer.run(move |conn| {
        let bad = |e: anyhow::Error| (StatusCode::BAD_REQUEST, format!("{e:#}"));
        let mut books = Vec::new();
        for (file, pgn) in crate::repertoire::pgns_of_zip(&body).map_err(bad)? {
            let made = crate::repertoire::import_books(conn, &pgn, Some(&file)).map_err(|e| bad(e.context(format!("{file}.pgn"))))?;
            books.extend(made);
        }
        Ok(Json(books))
    }).await
}

/// Every book replaced by a backup's — a `.pgn.zip` from Maintenance → Backup,
/// or a plain PGN backup — in one transaction.
async fn repertoire_restore_handler(State(state): State<AppState>, body: axum::body::Bytes) -> ApiResult<Vec<crate::repertoire::Book>> {
    state.writer.run(move |conn| {
        let files = if body.starts_with(b"PK") {
            crate::repertoire::pgns_of_zip(&body)
        } else {
            Ok(vec![("repertoire".to_string(), String::from_utf8_lossy(&body).into_owned())])
        };
        files.and_then(|f| crate::repertoire::restore_books(conn, &f))
            .map(Json)
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))
    }).await
}

/// The repertoire's backup as a `.pgn.zip`, like a collection's.
async fn repertoire_backup_handler(State(state): State<AppState>) -> std::result::Result<axum::response::Response, (StatusCode, String)> {
    let bytes = state.reads.run(move |conn| crate::repertoire::all_books_zip(conn, "repertoire.pgn")
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))).await?;
    axum::response::Response::builder()
        .header(axum::http::header::CONTENT_TYPE, "application/zip")
        .header(axum::http::header::CONTENT_DISPOSITION, "attachment; filename=\"repertoire.pgn.zip\"")
        .body(Body::from(bytes))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("response: {e}")))
}

/// The repertoire backup's signature — the same until a book or chapter
/// changes; the client's daily backup skips a day when it has not.
async fn repertoire_backup_signature_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    state.reads.run(move |conn| crate::repertoire::backup_signature(conn)
        .map(|s| Json(serde_json::json!({ "signature": s })))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))).await
}

/// Every book as one PGN — the repertoire's backup.
async fn repertoire_all_pgn_handler(State(state): State<AppState>) -> std::result::Result<String, (StatusCode, String)> {
    state.reads.run(move |conn| crate::repertoire::all_books_pgn(conn).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))).await
}

#[derive(Deserialize)]
struct ChaptersDeleteBody { ids: Vec<i64> }

/// Delete chapters at once (those merged into another), in one transaction.
async fn repertoire_chapters_delete_handler(State(state): State<AppState>, Json(b): Json<ChaptersDeleteBody>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::repertoire::delete_chapters(conn, &b.ids).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))?;
        Ok(Json(serde_json::json!({ "deleted": b.ids.len() })))
    }).await
}

/// Chapters of one book put in the given order, in the places they hold.
async fn repertoire_chapters_order_handler(State(state): State<AppState>, Json(b): Json<ChaptersDeleteBody>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::repertoire::order_chapters(conn, &b.ids).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))?;
        Ok(Json(serde_json::json!({ "ordered": b.ids.len() })))
    }).await
}

// ── Drill progress (#327, drill.rs) ──────────────────────────────────────────

#[derive(Deserialize)]
struct DrillEventsBody {
    events: Vec<crate::drill::Event>,
}

/// Answers from a device: kept (those sent before left out), and the cards
/// they touch as they now stand.
async fn drill_record_handler(State(state): State<AppState>, Json(b): Json<DrillEventsBody>) -> ApiResult<std::collections::BTreeMap<String, crate::drill::Card>> {
    state.writer.run(move |conn| crate::drill::record(conn, &b.events).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

async fn drill_cards_handler(State(state): State<AppState>) -> ApiResult<std::collections::BTreeMap<String, crate::drill::Card>> {
    state.reads.run(|conn| crate::drill::cards(conn).map(Json).map_err(db_err)).await
}

/// The moves played instead at a miss, by card, with how often.
async fn drill_played_handler(State(state): State<AppState>) -> ApiResult<std::collections::BTreeMap<String, std::collections::BTreeMap<String, i64>>> {
    state.reads.run(|conn| crate::drill::played(conn).map(Json).map_err(db_err)).await
}

#[derive(Deserialize)]
struct DrillImportBody {
    cards: std::collections::BTreeMap<String, crate::drill::Card>,
    device: Option<String>,
}

/// A device's cards from before the server kept them, brought in once.
async fn drill_import_handler(State(state): State<AppState>, Json(b): Json<DrillImportBody>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        let n = crate::drill::import(conn, &b.cards, b.device.as_deref()).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))?;
        Ok(Json(serde_json::json!({ "imported": n })))
    }).await
}

#[derive(Deserialize)]
struct DrillTodayQuery {
    /// When the device's day began (ms): the new moves counted from it.
    since: Option<i64>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What is due in each active book and chapter, and the day's new moves.
async fn drill_today_handler(State(state): State<AppState>, Query(q): Query<DrillTodayQuery>) -> ApiResult<crate::drill::Today> {
    let now = now_ms();
    let since = q.since.unwrap_or(now - 24 * 60 * 60 * 1000);
    state.reads.run(move |conn| crate::drill::today(conn, now, since).map(Json).map_err(db_err)).await
}

async fn drill_settings_handler(State(state): State<AppState>) -> ApiResult<crate::drill::Settings> {
    state.reads.run(|conn| crate::drill::settings(conn).map(Json).map_err(db_err)).await
}

async fn drill_settings_put_handler(State(state): State<AppState>, Json(b): Json<crate::drill::Settings>) -> ApiResult<crate::drill::Settings> {
    state.writer.run(move |conn| crate::drill::set_settings(conn, b).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

// ── The trainer's review reminder (push.rs) ──────────────────────────────────

/// The server's push key (VAPID): the phone subscribes with it.
async fn push_key_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    let v = crate::push::Vapid::load_or_create(&state.db_path).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;
    Ok(Json(serde_json::json!({ "key": v.public(), "threshold": crate::push::DEFAULT_THRESHOLD })))
}

async fn push_subscribe_handler(State(state): State<AppState>, Json(b): Json<crate::push::Subscribe>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| crate::push::subscribe(conn, &b).map(|_| Json(serde_json::json!({ "ok": true }))).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

#[derive(Deserialize)]
struct PushEndpoint {
    endpoint: String,
}

async fn push_unsubscribe_handler(State(state): State<AppState>, Json(b): Json<PushEndpoint>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| crate::push::unsubscribe(conn, &b.endpoint).map(|_| Json(serde_json::json!({ "ok": true }))).map_err(db_err)).await
}

#[derive(Deserialize)]
struct PushWatchBody {
    endpoint: String,
    books: Vec<crate::push::WatchBook>,
}

async fn push_watch_handler(State(state): State<AppState>, Json(b): Json<PushWatchBody>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| crate::push::watch(conn, &b.endpoint, b.books).map(|_| Json(serde_json::json!({ "ok": true }))).map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))).await
}

/// A test notification to the phone, now.
async fn push_test_handler(State(state): State<AppState>, Json(b): Json<PushEndpoint>) -> ApiResult<serde_json::Value> {
    crate::push::test(&state, b.endpoint).await.map(|_| Json(serde_json::json!({ "ok": true }))).map_err(|e| (StatusCode::BAD_GATEWAY, format!("{e:#}")))
}

#[derive(Deserialize)]
struct DrillLogQuery {
    /// The first day wanted (YYYY-MM-DD); all without it.
    since: Option<String>,
}

#[derive(Deserialize)]
struct DrillLogBody {
    entries: Vec<serde_json::Value>,
}

/// The study log's sessions, kept for good (study_log.rs).
async fn drill_log_handler(State(state): State<AppState>, Query(q): Query<DrillLogQuery>) -> ApiResult<Vec<serde_json::Value>> {
    state.reads.run(move |conn| crate::study_log::since(conn, q.since.as_deref()).map(Json).map_err(db_err)).await
}

async fn drill_log_put_handler(State(state): State<AppState>, Json(b): Json<DrillLogBody>) -> ApiResult<crate::study_log::Saved> {
    state.writer.run(move |conn| crate::study_log::put(conn, &b.entries).map(Json).map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

/// Where one's active books (or chapters) disagree on one's move.
async fn drill_conflicts_handler(State(state): State<AppState>) -> ApiResult<Vec<crate::drill::Conflict>> {
    state.reads.run(|conn| crate::drill::conflicts(conn).map(Json).map_err(db_err)).await
}

async fn repertoire_settings_handler() -> Json<crate::repertoire::RepertoireSettings> {
    Json(crate::repertoire::settings())
}

async fn repertoire_settings_put_handler(Json(body): Json<crate::repertoire::RepertoireSettings>) -> ApiResult<crate::repertoire::RepertoireSettings> {
    crate::repertoire::set_settings(body).map(Json).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

async fn repertoire_chapter_pgn_handler(State(state): State<AppState>, AxumPath(id): AxumPath<i64>) -> std::result::Result<String, (StatusCode, String)> {
    state.reads.run(move |conn| crate::repertoire::chapter_pgn(conn, id).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))).await
}

/// Cloud engine evaluation (chessdb.cn) for a FEN — a multi-move table with
/// per-move scores, cached in the daemon (#221).
async fn cloud_eval_handler(
    Query(q): Query<CloudEvalQuery>,
) -> ApiResult<crate::cloud_eval::CloudEval> {
    let zobrist = fen_zobrist(&q.fen)?;
    if q.cached_only { return Ok(Json(crate::cloud_eval::peek(zobrist).await)); }
    if !crate::cloud_eval::settings().chessdb { return Ok(Json(crate::cloud_eval::disabled_chessdb())); }
    if crate::cloud_eval::beyond_cap(&q.fen) { return Ok(Json(crate::cloud_eval::capped_chessdb())); }
    Ok(Json(crate::cloud_eval::query(&q.fen, zobrist, q.refresh).await))
}

/// Continuation lines for the top chessdb moves — fetched lazily by the client
/// after the move table so the table shows immediately (#221).
async fn cloud_eval_lines_handler(
    Query(q): Query<CloudEvalQuery>,
) -> ApiResult<Vec<crate::cloud_eval::MoveLine>> {
    let zobrist = fen_zobrist(&q.fen)?;
    if q.cached_only { return Ok(Json(crate::cloud_eval::peek_lines(zobrist).await)); }
    if !crate::cloud_eval::settings().chessdb || crate::cloud_eval::beyond_cap(&q.fen) { return Ok(Json(Vec::new())); }
    Ok(Json(crate::cloud_eval::query_lines(&q.fen, zobrist, q.refresh).await))
}

/// Ask chessdb.cn to analyse an as-yet-unknown position (best-effort).
async fn cloud_eval_queue_handler(Query(q): Query<CloudEvalQuery>) -> StatusCode {
    if !crate::cloud_eval::settings().chessdb || crate::cloud_eval::beyond_cap(&q.fen) { return StatusCode::CONFLICT; }
    crate::cloud_eval::queue(&q.fen).await;
    StatusCode::OK
}

/// Lichess cloud evaluation (Stockfish) for a FEN — a few deep PV lines with a
/// White-relative eval + engine depth, cached in the daemon (#221).
async fn lichess_eval_handler(
    Query(q): Query<CloudEvalQuery>,
) -> ApiResult<crate::cloud_eval::LichessEval> {
    let zobrist = fen_zobrist(&q.fen)?;
    if q.cached_only { return Ok(Json(crate::cloud_eval::peek_lichess(zobrist).await)); }
    if !crate::cloud_eval::settings().lichess { return Ok(Json(crate::cloud_eval::disabled_lichess())); }
    if crate::cloud_eval::beyond_cap(&q.fen) { return Ok(Json(crate::cloud_eval::capped_lichess())); }
    Ok(Json(crate::cloud_eval::query_lichess(&q.fen, zobrist, q.refresh).await))
}

#[derive(Deserialize)]
struct WatchQuery {
    fen: String,
    /// Optional short human label (e.g. the move list) shown in the activity panel.
    #[serde(default)]
    label: String,
}

/// Start a "deepen watch": queue the position for deeper chessdb analysis and
/// poll in the background, notifying the activity panel when the depth grows (#221).
async fn cloud_watch_add_handler(
    Query(q): Query<WatchQuery>,
) -> ApiResult<crate::cloud_eval::Watch> {
    let zobrist = fen_zobrist(&q.fen)?;
    if !crate::cloud_eval::settings().chessdb || crate::cloud_eval::beyond_cap(&q.fen) {
        return Err((StatusCode::CONFLICT, "chessdb is switched off, or the position is past the move it is asked up to".to_string()));
    }
    Ok(Json(crate::cloud_eval::add_watch(&q.fen, zobrist, &q.label).await))
}

/// The cloud engines' answers kept in the database, per service.
async fn cloud_kept_handler() -> ApiResult<Vec<crate::cloud_eval::KeptService>> {
    crate::cloud_eval::kept_list().await.map(Json).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(Deserialize)]
struct CloudKeptDelete {
    /// "chessdb" or "lichess".
    service: String,
}

/// Delete one service's kept answers.
async fn cloud_kept_delete_handler(Query(q): Query<CloudKeptDelete>) -> ApiResult<serde_json::Value> {
    if q.service != "chessdb" && q.service != "lichess" {
        return Err((StatusCode::BAD_REQUEST, "service is chessdb or lichess".to_string()));
    }
    let n = crate::cloud_eval::kept_delete(&q.service).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(serde_json::json!({ "deleted": n })))
}

/// How far into a game the cloud engines are asked.
async fn cloud_settings_handler() -> Json<crate::cloud_eval::CloudSettings> {
    Json(crate::cloud_eval::settings())
}

async fn cloud_settings_put_handler(
    Json(body): Json<crate::cloud_eval::CloudSettings>,
) -> ApiResult<crate::cloud_eval::CloudSettings> {
    crate::cloud_eval::set_settings(CloudSettingsClamp::clamp(body))
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

struct CloudSettingsClamp;
impl CloudSettingsClamp {
    fn clamp(s: crate::cloud_eval::CloudSettings) -> crate::cloud_eval::CloudSettings {
        crate::cloud_eval::CloudSettings { max_move: s.max_move.min(500), lichess_strong_cp: s.lichess_strong_cp.min(500), lichess_neutral_cp: s.lichess_neutral_cp.min(1000), ..s }
    }
}

/// List active/landed deepen watches.
async fn cloud_watches_handler() -> Json<Vec<crate::cloud_eval::Watch>> {
    Json(crate::cloud_eval::list_watches())
}

/// Dismiss a deepen watch for a position.
async fn cloud_watch_delete_handler(Query(q): Query<CloudEvalQuery>) -> StatusCode {
    match fen_zobrist(&q.fen) {
        Ok(zobrist) => {
            crate::cloud_eval::remove_watch(zobrist);
            StatusCode::OK
        }
        Err((code, _)) => code,
    }
}

async fn delete_game_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    state.writer.run(move |conn| {
        // Fetch player IDs before deleting so we can update their counts.
        let players: Option<(u32, u32)> = conn.query_row(
            "SELECT white_id, black_id FROM games WHERE id = ?",
            duckdb::params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).ok();

        if players.is_none() {
            return Err((StatusCode::NOT_FOUND, format!("game {} not found", id)));
        }
        crate::dedup::hard_delete_game(conn, id).map_err(db_err)?;

        if let Some((white_id, black_id)) = players {
            crate::db::queries::recalculate_game_count_for(conn, white_id).map_err(db_err)?;
            if black_id != white_id {
                crate::db::queries::recalculate_game_count_for(conn, black_id).map_err(db_err)?;
            }
        }

        Ok(StatusCode::NO_CONTENT)
    }).await
}

async fn merge_players_handler(
    State(state): State<AppState>,
    AxumPath((keep_id, drop_id)): AxumPath<(u32, u32)>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    if keep_id == drop_id {
        return Err((StatusCode::BAD_REQUEST, "keep and drop IDs must differ".to_string()));
    }
    state.writer.run(move |conn| {
        // Verify both players exist
        let keep_exists: bool = conn
            .query_row("SELECT COUNT(*) FROM players WHERE id = ?", duckdb::params![keep_id], |r| r.get::<_, i64>(0))
            .map(|c| c > 0)
            .map_err(db_err)?;
        let drop_exists: bool = conn
            .query_row("SELECT COUNT(*) FROM players WHERE id = ?", duckdb::params![drop_id], |r| r.get::<_, i64>(0))
            .map(|c| c > 0)
            .map_err(db_err)?;
        if !keep_exists {
            return Err((StatusCode::NOT_FOUND, format!("player {} not found", keep_id)));
        }
        if !drop_exists {
            return Err((StatusCode::NOT_FOUND, format!("player {} not found", drop_id)));
        }

        // Reassign all games, then delete the dropped player — atomically, so a
        // failure mid-merge can't leave games split between the two ids (#249).
        // via db::with_tx so a failure rolls back instead of leaving the writer
        // connection inside a transaction, which breaks later index rebuilds
        // (#255).
        crate::db::with_tx(conn, || {
            conn.execute("UPDATE games SET white_id = ? WHERE white_id = ?", duckdb::params![keep_id, drop_id])?;
            conn.execute("UPDATE games SET black_id = ? WHERE black_id = ?", duckdb::params![keep_id, drop_id])?;
            conn.execute("DELETE FROM players WHERE id = ?", duckdb::params![drop_id])?;
            // Re-open the kept player's games for deduplication: dedup_games
            // pairs on white_id AND black_id, so every verdict it reached while
            // these two rows were split is stale, and its incremental pass would
            // otherwise never revisit them. Merging by hand is exactly how a user
            // exposes duplicate games it could not previously see (#266).
            conn.execute(
                "UPDATE games SET deduped = FALSE WHERE white_id = ? OR black_id = ?",
                duckdb::params![keep_id, keep_id],
            )?;
            crate::db::queries::recalculate_game_count_for(conn, keep_id)?;
            Ok(())
        })
        .map_err(db_err)?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

/// Look a player up by id. Exists so the client can re-validate player
/// references it persisted across sessions (#249): ids stored while a player
/// existed may since have been merged away — 404 here — and, on databases
/// predating the id high-water mark, even reissued to a different player
/// (the name check catches that).
async fn player_by_id_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
) -> std::result::Result<Json<PlayerInfo>, (StatusCode, String)> {
    state.reads.run(move |conn| {
        conn.query_row(
            "SELECT id, name, fide_id, game_count, platform FROM players WHERE id = ?",
            duckdb::params![id],
            |row| Ok(PlayerInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                fide_id: row.get(2)?,
                game_count: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                platform: row.get(4)?,
            }),
        )
        .map(Json)
        .map_err(|e| match e {
            duckdb::Error::QueryReturnedNoRows => (StatusCode::NOT_FOUND, format!("player {id} not found")),
            other => db_err(other),
        })
    }).await
}

async fn player_stats_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
) -> ApiResult<PlayerStats> {
    state.reads.run(move |conn| {
        let stats = crate::db::queries::player_stats(conn, id).map_err(db_err)?;
        Ok(Json(PlayerStats::from(stats)))
    }).await
}

// ── Jobs (long-running mutations) ─────────────────────────────────────────────

#[derive(Deserialize)]
struct JobRequest {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    params: serde_json::Value,
}

async fn create_job_handler(
    State(state): State<AppState>,
    Json(req): Json<JobRequest>,
) -> ApiResult<serde_json::Value> {
    let id = state.jobs.submit(req.kind, req.params);
    Ok(Json(serde_json::json!({ "job_id": id })))
}

/// Run the whole maintenance pipeline on demand — the same coalesced,
/// identity-first pass (fide_refresh → resolve_fide → normalise → dedup_players
/// → dedup_games → index) that runs by itself after an import.
///
/// It was previously reachable only as a side effect of importing, while the
/// activity panel called it "Prepare database" — so a user reading their own
/// activity log had no way to invoke the thing it named (#255 follow-up).
///
/// Deferred rather than refused when an import is in flight: the pass is
/// requested and the existing drain logic starts it once the queue empties, so
/// `started: false` means "owed", not "rejected".
async fn run_maintenance_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    state.jobs.request_maintenance();
    state.jobs.maybe_run_maintenance();
    let deferred = state.jobs.maintenance_owed();
    Ok(Json(serde_json::json!({ "started": !deferred })))
}

#[derive(Deserialize)]
struct ImportUploadQuery {
    collection: Option<String>,
    /// Original filename; only its extension is used (to preserve
    /// .pgn/.zip/.zst/.7z so the importer decompresses correctly).
    filename: Option<String>,
    #[serde(default)]
    private: bool,
    #[serde(default)]
    fast: bool,
    on_duplicate: Option<String>,
}

/// Streamed PGN upload (#154). The client streams a (possibly compressed,
/// multi-GB) file straight to the daemon; we spool it to a daemon-owned file in
/// bounded memory — no body-size cap — and start an import job on it. The
/// original extension is preserved so `import-pgn` decompresses .zip/.zst/.7z
/// and reads the game out of a .pdf this app exported (#265).
/// Works when the daemon can't read the client's files (hardened system daemon)
/// or is on a different machine. Returns the job id; the client follows
/// `/jobs/{id}/events` as usual. `body` must be the final extractor.
#[derive(Deserialize)]
struct BackupDownloadQuery {
    collection: String,
}

/// Build a `.pgn.zip` backup of a collection and stream it to the client (#121).
/// The hardened daemon can't write to the user's home (ProtectHome), so rather
/// than save server-side (where the user can't reach or "reveal" it) it hands the
/// bytes to the GUI, which saves them to a user-chosen, user-accessible path.
/// Builds into a daemon-owned temp file, streams it, and deletes it once the
/// response body is dropped (fully sent or the client disconnected).
/// A collection backup's signature — the same while its games are; the
/// client's daily backup skips a day when it has not changed.
async fn backup_signature_handler(
    State(state): State<AppState>,
    Query(q): Query<BackupDownloadQuery>,
) -> ApiResult<serde_json::Value> {
    state.reads.run(move |conn| crate::collection_signature(conn, &q.collection)
        .map(|s| Json(serde_json::json!({ "signature": s })))
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))).await
}

async fn backup_download_handler(
    State(state): State<AppState>,
    Query(q): Query<BackupDownloadQuery>,
) -> std::result::Result<axum::response::Response, (StatusCode, String)> {
    let base = crate::backup_base_name(&q.collection);
    let entry_name = format!("{base}.pgn");
    let filename = format!("{base}.pgn.zip");
    let dir = state
        .db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let tmp = dir.join(format!(".backup-dl-{base}.pgn.zip"));

    // Build on the read pool (read-only query + local file write).
    let coll = q.collection.clone();
    let tmp_build = tmp.clone();
    let built = state
        .reads
        .run(move |conn| crate::build_backup_zip(conn, &coll, &entry_name, &tmp_build, |_, _| {}))
        .await;
    if let Err(e) = built {
        let _ = std::fs::remove_file(&tmp);
        return Err((StatusCode::BAD_REQUEST, format!("{e:#}")));
    }

    let file = tokio::fs::File::open(&tmp).await.map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        (StatusCode::INTERNAL_SERVER_ERROR, format!("open backup: {e}"))
    })?;
    // Known size → the client shows a real % download progress.
    let len = file.metadata().await.map(|m| m.len()).unwrap_or(0);

    // Delete the temp file once the stream is dropped: move a Drop guard into the
    // stream adapter so it lives exactly as long as the response body.
    struct TempCleanup(std::path::PathBuf);
    impl Drop for TempCleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    let cleanup = TempCleanup(tmp.clone());
    let stream = tokio_util::io::ReaderStream::new(file).map(move |chunk| {
        let _ = &cleanup;
        chunk
    });

    axum::response::Response::builder()
        .header(axum::http::header::CONTENT_TYPE, "application/zip")
        .header(axum::http::header::CONTENT_LENGTH, len)
        .header(
            axum::http::header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{filename}\""),
        )
        .body(Body::from_stream(stream))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("response: {e}")))
}

async fn import_upload_handler(
    State(state): State<AppState>,
    Query(q): Query<ImportUploadQuery>,
    body: Body,
) -> ApiResult<serde_json::Value> {
    let dir = state
        .db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    // Never trust an arbitrary client extension — allow only the ingest types.
    let ext = q
        .filename
        .as_deref()
        .and_then(|f| std::path::Path::new(f).extension())
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "pgn" | "zip" | "zst" | "zstd" | "7z" | "pdf"))
        .unwrap_or_else(|| "pgn".to_string());
    let spool = dir.join(format!("upload-{stamp}.{ext}"));

    // Stream the request body to the spool file (bounded memory).
    let mut file = tokio::fs::File::create(&spool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("create upload spool: {e}")))?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                // Client aborted / network drop: don't leave a partial spool.
                let _ = tokio::fs::remove_file(&spool).await;
                return Err((StatusCode::BAD_REQUEST, format!("upload stream error: {e}")));
            }
        };
        if let Err(e) = file.write_all(&chunk).await {
            let _ = tokio::fs::remove_file(&spool).await;
            return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("write upload spool: {e}")));
        }
    }
    file.flush()
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("flush upload spool: {e}")))?;
    drop(file);

    // A large upload defers dedup to the background: skip inline dedup on the
    // import (no per-game fingerprinting / growing in-memory fingerprint map to
    // slow a multi-million-game load) and instead include one global dedup_games
    // in the coalesced maintenance. A small upload dedups inline as before and
    // needs no whole-DB dedup pass. Sized from the spooled bytes, matching the
    // importer's own bulk-mode estimate (#154).
    let bulk = tokio::fs::metadata(&spool)
        .await
        .map(|m| crate::importer::is_bulk_size(m.len()))
        .unwrap_or(false);

    // Import the uploaded file, then request post-import maintenance (#131),
    // debounced + coalesced by the JobManager to run once after the whole import
    // queue drains — so importing several files, or a file during the wizard's
    // first-run, triggers a single tail pass instead of one per import, and later
    // imports never miss it. Inline position indexing is skipped here (depth 0)
    // so the coalesced index_positions job does that work and shows its progress.
    let import_params = serde_json::json!({
        "path": spool.to_string_lossy(),
        "collection": q.collection.unwrap_or_else(|| "Manual".to_string()),
        // Original filename (spool path is an opaque upload-<stamp>.<ext>), kept
        // so the activity panel can show what's importing, not just where it lands.
        "filename": q.filename,
        "private": q.private,
        "fast": q.fast,
        "skip_dedup": bulk,
        "on_duplicate": q.on_duplicate.unwrap_or_else(|| "skip".to_string()),
        "max_position_depth": 0,
        // Delete the spool once the import finishes (see jobs.rs import_pgn).
        "cleanup": true,
    });
    let id = state.jobs.submit("import_pgn".to_string(), import_params);
    // One coalesced identity-first pass regardless of upload size — `dedup_games`
    // is incremental (#—). A bulk upload still sets `skip_dedup` above so its
    // games are deduped by that single pass rather than inline during import.
    state.jobs.request_maintenance();
    // The client follows the import job for the upload→import handoff; the
    // coalesced maintenance jobs then appear and run on their own in the queue.
    Ok(Json(serde_json::json!({ "job_id": id })))
}

async fn list_jobs_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let mut jobs = serde_json::to_value(state.jobs.list()).unwrap_or_else(|_| serde_json::json!([]));
    // Coalesced maintenance (#131) isn't enqueued until the import queue drains,
    // so while an import is in flight it would otherwise be invisible. Surface a
    // synthetic "queued" pending row so the activity panel shows it's coming.
    // Only here (not in JobManager::list, which the scheduler introspects).
    if state.jobs.maintenance_owed() {
        if let Some(arr) = jobs.as_array_mut() {
            arr.push(serde_json::json!({
                "id": "maintenance-pending",
                "type": "maintenance_pending",
                "status": "queued",
                "value": 0,
                "total": 0,
                "message": "Runs after the import finishes",
                "interruptible": false,
                "cancellable": false,
                "params": {},
            }));
        }
    }
    Json(jobs)
}

async fn get_job_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ApiResult<serde_json::Value> {
    match state.jobs.snapshot(&id) {
        Some(s) => Ok(Json(serde_json::to_value(s).map_err(db_err)?)),
        None => Err((StatusCode::NOT_FOUND, format!("job {} not found", id))),
    }
}

async fn cancel_job_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    // The synthetic "maintenance-pending" row isn't a real job — cancelling it
    // means "don't run the coalesced maintenance", i.e. clear the owed flags.
    if id == "maintenance-pending" {
        state.jobs.clear_maintenance();
        return Ok(StatusCode::NO_CONTENT);
    }
    if state.jobs.cancel(&id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err((StatusCode::NOT_FOUND, format!("job {} not found", id)))
    }
}

/// "Retry now" for a job paused waiting for the network (#206): re-run it at once
/// instead of waiting out the retry timer. No-op unless it's currently waiting.
async fn retry_job_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    if state.jobs.retry_now(&id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err((StatusCode::CONFLICT, format!("job {} is not waiting to retry", id)))
    }
}

/// Server-Sent Events stream of a job's progress: replays buffered events, then
/// streams live ones. The client closes the stream when it sees done/error.
async fn job_events_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> std::result::Result<Sse<impl tokio_stream::Stream<Item = std::result::Result<Event, Infallible>>>, (StatusCode, String)> {
    let slot = state
        .jobs
        .get(&id)
        .ok_or((StatusCode::NOT_FOUND, format!("job {} not found", id)))?;
    let (buffered, rx) = slot.subscribe();
    let live = tokio_stream::wrappers::BroadcastStream::new(rx).filter_map(|r| r.ok());
    let stream = tokio_stream::iter(buffered)
        .chain(live)
        .map(|ev| Ok(Event::default().json_data(&ev).unwrap_or_default()));
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

// ── Analysing repertoire chapters by themselves (#327) ──────────────────────

/// Once a minute: with the setting on and no job queued or running, the next
/// chapter that wants analysing — left alone the settings' minutes, its
/// figures missing or out of date, or its line ends wanting Stockfish — goes
/// to the analysis job, one at a time. A chapter is tried once a version per
/// run of the server: one cancelled, or without a Stockfish to finish it, is
/// not started again and again.
fn spawn_auto_analyse(state: AppState) {
    tokio::spawn(async move {
        let mut tried: std::collections::HashSet<(i64, String)> = std::collections::HashSet::new();
        let mut complete: std::collections::HashSet<(i64, String, u32)> = std::collections::HashSet::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let s = crate::repertoire::settings();
            if !s.auto_analyse { continue; }
            if state.jobs.list().iter().any(|j| j.status == "queued" || j.status == "running") { continue; }
            // Stockfish only when it can run: else the figures alone.
            let depth = if s.line_end_depth > 0 && state.engine.on().await { s.line_end_depth } else { 0 };
            let (quiet, mut done) = (s.auto_analyse_after_min, std::mem::take(&mut complete));
            let (found, done) = state.reads.run(move |conn| {
                let r = crate::repertoire::chapters_to_analyse(conn, quiet, depth, &mut done);
                (r, done)
            }).await;
            complete = done;
            let next = match found {
                Ok(list) => list.into_iter().find(|c| !tried.contains(c)),
                Err(e) => { eprintln!("repertoire: could not look for chapters to analyse: {e:#}"); None }
            };
            if let Some((id, updated)) = next {
                tried.insert((id, updated));
                state.jobs.submit("repertoire_analyse".to_string(), serde_json::json!({ "chapters": [id], "auto": true }));
            }
        }
    });
}

// ── Local engines (#309) ──────────────────────────────────────────────────────
// Stockfish and Lc0. Every endpoint takes `engine=lc0` for the second one;
// without it, Stockfish — so clients from before Lc0 keep working.

#[derive(Deserialize, Default)]
struct WhichEngine {
    engine: Option<String>,
}

fn pick_engine(state: &AppState, which: &WhichEngine) -> std::result::Result<Arc<crate::engine::Engine>, (StatusCode, String)> {
    match crate::engine::Kind::parse(which.engine.as_deref()) {
        Some(crate::engine::Kind::Stockfish) => Ok(state.engine.clone()),
        Some(crate::engine::Kind::Lc0) => Ok(state.lc0.clone()),
        None => Err((StatusCode::BAD_REQUEST, "engine is stockfish or lc0".to_string())),
    }
}

/// Which engines are switched on — the Engine panel's tabs — without starting
/// any of them.
async fn engines_enabled_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let cloud = crate::cloud_eval::settings();
    Json(serde_json::json!({
        "chessdb": cloud.chessdb,
        "lichess": cloud.lichess,
        "stockfish": state.engine.enabled().await,
        "lc0": state.lc0.enabled().await,
    }))
}

/// The Engine panel is still open: the engine's search goes on (it is
/// stopped a few minutes after the last word).
async fn engine_alive_handler(
    State(state): State<AppState>,
    Query(q): Query<WhichEngine>,
) -> ApiResult<serde_json::Value> {
    pick_engine(&state, &q)?.alive();
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// The engines' results kept in the database, per engine version.
async fn engine_results_handler(State(state): State<AppState>) -> ApiResult<Vec<crate::engine::StoredEngine>> {
    crate::engine::EvalStore::new(state.reads.clone()).list().await.map(Json).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(Deserialize)]
struct EngineResultsDelete {
    /// The engine's identity as the list gives it ("Stockfish 19").
    engine: String,
}

/// Delete one engine version's kept results (and what the engines remember
/// of them in memory).
async fn engine_results_delete_handler(
    State(state): State<AppState>,
    Query(q): Query<EngineResultsDelete>,
) -> ApiResult<serde_json::Value> {
    let n = crate::engine::EvalStore::new(state.reads.clone()).delete(&q.engine).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    state.engine.forget(&q.engine);
    state.lc0.forget(&q.engine);
    Ok(Json(serde_json::json!({ "deleted": n })))
}

#[derive(Deserialize)]
struct EngineQuickQuery { fen: String }

/// Stockfish's first-sight order of the moves in a position (a shallow
/// search): what a one-click move falls back on without database games or a
/// deeper evaluation.
async fn engine_quick_handler(
    State(state): State<AppState>,
    Query(q): Query<EngineQuickQuery>,
) -> ApiResult<serde_json::Value> {
    let fen = crate::engine::clean_fen(&q.fen).ok_or((StatusCode::BAD_REQUEST, "not a legal position".to_string()))?;
    let moves = state.engine.quick_order(&fen).await.map_err(|e| (StatusCode::CONFLICT, e))?;
    Ok(Json(serde_json::json!({ "moves": moves })))
}

/// The panel paused the engine: Stockfish's search is frozen where it is, to
/// go on when run again on the same position.
async fn engine_pause_handler(
    State(state): State<AppState>,
    Query(q): Query<WhichEngine>,
) -> ApiResult<serde_json::Value> {
    let frozen = pick_engine(&state, &q)?.pause().await;
    Ok(Json(serde_json::json!({ "frozen": frozen })))
}

#[derive(Deserialize)]
struct EngineRepliesQuery {
    /// The position analysed, and those after its candidate moves, separated
    /// by "|".
    fen: String,
    fens: String,
    engine: Option<String>,
    /// Only what has been counted before; never starts a helper.
    #[serde(default)]
    cached_only: bool,
}

/// Replies & Strong for the positions after the candidate moves: each one's
/// count, or how far its count has got. Asking starts the counts not yet
/// under way; the Engine panel asks again until all are done.
async fn engine_replies_handler(
    State(state): State<AppState>,
    Query(q): Query<EngineRepliesQuery>,
) -> ApiResult<crate::engine::ReplyAnswer> {
    let parent = crate::engine::clean_fen(&q.fen).ok_or((StatusCode::BAD_REQUEST, "not a legal position".to_string()))?;
    let fens = q.fens.split('|').take(20)
        .map(|f| crate::engine::clean_fen(f).ok_or((StatusCode::BAD_REQUEST, format!("not a legal position: {f}"))))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let engine = pick_engine(&state, &WhichEngine { engine: q.engine.clone() })?;
    engine.replies(&parent, &fens, q.cached_only).await.map(Json).map_err(|e| (StatusCode::CONFLICT, e))
}

#[derive(Deserialize)]
struct EngineRememberedQuery {
    fen: String,
    engine: Option<String>,
}

/// The deepest result remembered for a position, without searching — what
/// a paused or finished engine shows when stepping through a game.
async fn engine_remembered_handler(
    State(state): State<AppState>,
    Query(q): Query<EngineRememberedQuery>,
) -> ApiResult<crate::engine::Snapshot> {
    let fen = crate::engine::clean_fen(&q.fen).ok_or((StatusCode::BAD_REQUEST, "not a legal position".to_string()))?;
    let engine = pick_engine(&state, &WhichEngine { engine: q.engine.clone() })?;
    engine.remembered(&fen).await.map(Json).ok_or((StatusCode::NOT_FOUND, "nothing remembered".to_string()))
}

async fn engine_status_handler(State(state): State<AppState>, Query(w): Query<WhichEngine>) -> ApiResult<crate::engine::EngineStatus> {
    Ok(Json(pick_engine(&state, &w)?.status().await))
}

#[derive(Deserialize)]
struct EngineConfigBody {
    path: Option<String>,
    threads: Option<u32>,
    hash_mb: Option<u32>,
    /// Lc0 only: the network file and the backend.
    weights: Option<String>,
    backend: Option<String>,
    /// Where a search stops: Stockfish's depth, Lc0's nodes; 0 = no limit.
    max_depth: Option<u32>,
    max_nodes: Option<u64>,
    /// Lc0 only: end a search once its best move is settled.
    smart_pruning: Option<bool>,
    /// Switch the engine on or off.
    enabled: Option<bool>,
    /// Replies & Strong.
    replies: Option<bool>,
    helper_threads: Option<u32>,
    helper_hash_mb: Option<u32>,
    helper_depth: Option<u32>,
    strong_cp: Option<u32>,
    helper_nodes: Option<u64>,
    strong_pct: Option<f32>,
    neutral_cp: Option<u32>,
    neutral_pct: Option<f32>,
}

async fn engine_configure_handler(
    State(state): State<AppState>,
    Query(w): Query<WhichEngine>,
    Json(body): Json<EngineConfigBody>,
) -> ApiResult<crate::engine::EngineStatus> {
    let engine = pick_engine(&state, &w)?;
    let status = engine
        .configure_all(body.path, body.threads, body.hash_mb, body.weights, body.backend, body.max_depth, body.max_nodes, body.smart_pruning, body.enabled,
            crate::engine::ReplySettings {
                replies: body.replies, helper_threads: body.helper_threads, helper_hash_mb: body.helper_hash_mb,
                helper_depth: body.helper_depth, strong_cp: body.strong_cp, helper_nodes: body.helper_nodes,
                strong_pct: body.strong_pct, neutral_cp: body.neutral_cp, neutral_pct: body.neutral_pct,
            })
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    // The database gets what Stockfish's hash (and its helper's) leaves.
    if status.kind == crate::engine::Kind::Stockfish {
        let s = &status.settings;
        let hash = s.hash_mb + if s.replies { s.helper_hash_mb } else { 0 };
        state
            .writer
            .run(move |c| crate::db::apply_memory_limit(c, hash))
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }
    Ok(Json(status))
}

/// The server's memory budget and how it is split (see `db/mod.rs`).
#[derive(serde::Serialize)]
struct MemoryStatus {
    /// The machine's memory, where the system says.
    memory_mb: Option<u64>,
    /// What the server may use, and whether that was chosen or is the default.
    budget_mb: u64,
    chosen: bool,
    default_budget_mb: u64,
    min_budget_mb: u64,
    /// None where the machine's memory is not known.
    max_budget_mb: Option<u64>,
    /// Stockfish's hash with its helper's, and what that leaves the database.
    engine_mb: u64,
    database_mb: u64,
}

async fn memory_status(state: &AppState) -> MemoryStatus {
    let s = state.engine.status().await.settings;
    let engine_mb = ((s.hash_mb + if s.replies { s.helper_hash_mb } else { 0 }) as u64).min(crate::db::max_engine_hash_mb() as u64);
    let (min, max) = crate::db::budget_bounds_mb();
    MemoryStatus {
        memory_mb: crate::db::total_ram_mb(),
        budget_mb: crate::db::server_budget_mb(),
        chosen: crate::db::budget_is_chosen(),
        default_budget_mb: crate::db::default_budget_mb(),
        min_budget_mb: min,
        max_budget_mb: (max != u64::MAX).then_some(max),
        engine_mb,
        database_mb: crate::db::db_limit_mb(engine_mb as u32),
    }
}

async fn memory_handler(State(state): State<AppState>) -> Json<MemoryStatus> {
    Json(memory_status(&state).await)
}

#[derive(Deserialize)]
struct MemoryBody {
    /// The budget in MB; null for the default.
    budget_mb: Option<u64>,
}

/// Choose the server's memory budget. It applies at once: Stockfish's hash is
/// brought down if it no longer fits (the engine restarts with it), and the
/// database's limit is set again on the live instance.
async fn memory_put_handler(
    State(state): State<AppState>,
    Json(body): Json<MemoryBody>,
) -> ApiResult<MemoryStatus> {
    let data_dir = state.db_path.parent().unwrap_or(std::path::Path::new(".")).to_path_buf();
    crate::db::set_budget(&data_dir, body.budget_mb).map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    let s = state.engine.status().await.settings;
    let max_hash = crate::db::max_engine_hash_mb();
    if s.hash_mb > max_hash {
        state
            .engine
            .configure_all(None, None, Some(max_hash), None, None, None, None, None, None, crate::engine::ReplySettings::default())
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }
    let status = memory_status(&state).await;
    let hash = status.engine_mb as u32;
    state
        .writer
        .run(move |c| crate::db::apply_memory_limit(c, hash))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(status))
}

#[derive(Deserialize)]
struct EngineAnalyseQuery {
    fen: String,
    /// The game's starting position and the SAN moves from it to `fen`,
    /// comma-separated — how the position arose, for repetitions.
    start: Option<String>,
    moves: Option<String>,
    #[serde(default = "default_engine_lines")]
    lines: u32,
    engine: Option<String>,
    /// Search to this depth (Stockfish) or node count (Lc0) instead of the
    /// engine's threshold: the panel's "search further".
    target: Option<u64>,
    /// Recalculate: forget what is known of the position and clear the
    /// engine's hash first (the panel's ⟳).
    #[serde(default)]
    fresh: bool,
}
fn default_engine_lines() -> u32 { 3 }

/// Stops its search when the client's stream goes away — the reader closed
/// the panel, moved on, or lost the connection (see Engine::stream_gone).
struct StopOnDrop {
    engine: Arc<crate::engine::Engine>,
    gen: u64,
}
impl Drop for StopOnDrop {
    fn drop(&mut self) {
        let (engine, gen) = (self.engine.clone(), self.gen);
        tokio::spawn(async move { engine.stream_gone(gen).await });
    }
}

/// Analyse a position and stream the engine's progress as server-sent
/// events, one snapshot per update, until the search ends or a newer
/// request takes the engine.
async fn engine_analyse_handler(
    State(state): State<AppState>,
    Query(q): Query<EngineAnalyseQuery>,
) -> std::result::Result<Sse<impl tokio_stream::Stream<Item = std::result::Result<Event, Infallible>>>, (StatusCode, String)> {
    let fen = crate::engine::clean_fen(&q.fen).ok_or((StatusCode::BAD_REQUEST, "not a legal position".to_string()))?;
    let history = match (&q.start, &q.moves) {
        (Some(start), Some(moves)) if !moves.is_empty() => {
            let sans: Vec<String> = moves.split(',').map(|m| m.to_string()).collect();
            crate::engine::history_to_uci(start, &sans, &fen)
        }
        _ => None,
    };
    let engine = pick_engine(&state, &WhichEngine { engine: q.engine.clone() })?;
    let (gen, remembered, rx) = engine
        .analyse(&fen, history, q.lines, q.target, q.fresh)
        .await
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let guard = Arc::new(StopOnDrop { engine: engine.clone(), gen });
    let first = tokio_stream::iter(remembered);
    let stream = first.chain(tokio_stream::wrappers::BroadcastStream::new(rx)
        .filter_map(|r| r.ok()))
        // A newer search has the engine: this stream is over.
        .take_while(move |s| s.gen <= gen)
        .filter(move |s| s.gen == gen)
        .map(move |s| {
            let _keep = &guard;
            Ok(Event::default().json_data(&s).unwrap_or_default())
        });
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

#[derive(Deserialize, Default)]
struct EngineBenchBody {
    threads: Option<u32>,
    hash_mb: Option<u32>,
    depth: Option<u32>,
}

/// Stockfish's benchmark with the given (or current) threads and hash.
async fn engine_bench_handler(
    State(state): State<AppState>,
    Query(w): Query<WhichEngine>,
    Json(body): Json<EngineBenchBody>,
) -> ApiResult<crate::engine::BenchResult> {
    pick_engine(&state, &w)?
        .bench(body.threads, body.hash_mb, body.depth)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::CONFLICT, e))
}

async fn engine_stop_handler(State(state): State<AppState>, Query(w): Query<WhichEngine>) -> ApiResult<serde_json::Value> {
    let engine = pick_engine(&state, &w)?;
    let gen = engine.current_gen();
    engine.stop(gen).await;
    Ok(Json(serde_json::json!({ "stopped": gen })))
}

// ── First-run setup pipeline (#40 C4) ─────────────────────────────────────────

/// Start the wizard's first-run pipeline. For each enabled source (deep-history
/// first) enqueue a `download` then a `--fast` `import` with inline dedup skipped
/// — a single global `dedup_games` runs at the end, followed by
/// `index_positions --fast` and `normalise`. All are existing job types, so the
/// activity-indicator queue *is* the progress view. Fast mode is safe because the
/// database is empty/disposable; a sentinel marks the load so an interruption
/// recovers cleanly (startup safety-net + reset).
async fn setup_start_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    let sources = state
        .reads
        .run(crate::sources::enabled_sources_ordered)
        .await
        .map_err(db_err)?;

    // Finishing the wizard opens the background auto-sync gate (#40 C4), whether
    // or not any source was chosen — so sources enabled later (Sources screen) or
    // an "empty database" setup both get normal auto-sync afterwards. Runs before
    // the pipeline jobs are queued so it isn't stuck behind them on the writer.
    state
        .writer
        .run(|c| {
            let _ = c.execute("UPDATE schedule SET setup_completed = TRUE WHERE id = 1", []);
        })
        .await;

    if sources.is_empty() {
        // "Empty database" choice — nothing to import or prepare.
        return Ok(Json(serde_json::json!({ "job_ids": [] })));
    }

    crate::jobs::write_setup_sentinel(&state.db_path);
    *state.setup.lock().unwrap() = SetupPhase::Running;

    let ids = spawn_first_run_pipeline(&state, &sources);
    Ok(Json(serde_json::json!({ "job_ids": ids })))
}

/// Enqueue the first-run pipeline — a `download` + fast `import` per enabled
/// source (deep-history first) — then request the coalesced identity-first
/// maintenance tail and spawn the watcher that settles the setup phase. Returns
/// the job ids.
///
/// Shared by the wizard's `/setup/start` and the startup resume (#134). Safe to
/// re-run: imports are idempotent (the ledger skips already-imported issues), so
/// a resumed pipeline continues a partly-loaded source instead of restarting it.
///
/// The coalesced tail (#131/#167) is requested rather than enqueued at a fixed
/// position: first-run is a large import, so it gets the FULL identity-first
/// pipeline (resolve-fide → normalise → dedup_players → dedup_games → index).
/// Coalescing means a source enabled mid-wizard, or an own-PGN import, is covered
/// by the same one pass that runs once every import drains — no maintenance
/// stranded ahead of later imports.
fn spawn_first_run_pipeline(
    state: &AppState,
    sources: &[&'static crate::sources::CatalogSource],
) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut keys: Vec<String> = Vec::new();
    // One cluster for the whole batch: if the first source's sync pauses offline,
    // the others wait behind it rather than each running and pausing too (#206).
    let cluster = state.jobs.next_cluster_id();
    for s in sources {
        // A Download + Import pair per source (#244): separate activity entries
        // with their own durations, so the network phase and the DB phase are
        // individually measurable. FIFO keeps each import behind its download;
        // the shared cluster keeps everything behind an offline-paused download
        // (#206).
        ids.push(state.jobs.submit_in_cluster(
            "sources_download".into(),
            serde_json::json!({ "source": s.key }),
            Some(cluster.clone()),
        ));
        ids.push(state.jobs.submit_in_cluster(
            "sources_import".into(),
            serde_json::json!({ "source": s.key }),
            Some(cluster.clone()),
        ));
        keys.push(s.key.to_string());
    }
    // First-run requests the one identity-first maintenance pass, coalesced with
    // each sync's own request. There's a single pass now that `dedup_games` is
    // incremental (#—) — no light/full distinction to force here.
    state.jobs.request_maintenance();
    spawn_setup_watcher(state.clone(), ids.clone(), keys);
    ids
}

/// A first-run load makes no forward progress across this many restarts before we
/// stop auto-resuming it and fall back to `Failed` (offer a Reset) — a backstop
/// against a job that panics mid-load on every boot (#134). "Progress" is the
/// imported-issue count growing, so ordinary multi-session resumes (a user who
/// closes the laptop night after night) never trip it; only a genuinely stuck
/// load does.
const SETUP_RESUME_CAP: u32 = 3;

/// The attempt number for a resume, given the `(attempts, imported)` recorded on
/// the last boot and the imported count observed now: forward progress resets the
/// counter to 0, no progress increments it. A return `>= SETUP_RESUME_CAP` means
/// give up (see [`resume_interrupted_setup`]).
fn next_setup_attempt(prev_attempts: u32, prev_imported: u64, imported_now: u64) -> u32 {
    if imported_now > prev_imported { 0 } else { prev_attempts + 1 }
}

/// Resume an interrupted first-run load (#134). The wizard sets `setup_completed`
/// up front and marks the load with a sentinel that it clears on success; booting
/// with the sentinel still present means the pipeline died mid-load. Rather than
/// dead-end at `Failed` (whose only offered action is a destructive Reset that
/// re-downloads everything), re-derive the remaining work from the durable ledger
/// and resume it. A progress-aware attempt cap (`SETUP_RESUME_CAP`) prevents a
/// poison job from boot→crash→boot forever.
///
/// Runs once at startup, before the HTTP server accepts requests. The unopenable-
/// database case is already handled earlier (the `main.rs` safety-net wipes it and
/// clears the sentinel); reaching here means the DB opened, so a resume is safe.
async fn resume_interrupted_setup(state: &AppState) {
    let sources = state
        .reads
        .run(crate::sources::enabled_sources_ordered)
        .await
        .unwrap_or_default();
    if sources.is_empty() {
        // Nothing enabled to resume (e.g. an "empty database" setup that should
        // never have left a sentinel) — clear it and carry on idle.
        crate::jobs::remove_setup_sentinel(&state.db_path);
        return;
    }

    // Stale-sentinel self-heal (#143). If the DB already holds games and no enabled
    // source still owes work — every one has a recorded run and nothing downloaded
    // is left unimported — the first-run finished and this sentinel is stale (a
    // wizard that didn't clear it, or a DB populated out-of-band). Clear it and go
    // Idle rather than resuming (which would needlessly re-import) or showing
    // "preparing" on a healthy populated database. This also un-arms the startup
    // auto-delete and restores the snapshot guard's fast path for this DB.
    let owed: i64 = state
        .reads
        .run(|c| {
            c.query_row(
                "SELECT
                    (SELECT COUNT(*) FROM sources WHERE enabled = TRUE AND last_run IS NULL)
                  + (SELECT COUNT(*) FROM source_items si JOIN sources s ON s.key = si.source_key
                     WHERE s.enabled = TRUE AND si.downloaded = TRUE AND si.imported = FALSE)",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| anyhow::anyhow!(e))
        })
        .await
        .unwrap_or(0);
    let has_games: bool = state
        .reads
        .run(|c| -> anyhow::Result<bool> {
            Ok(c.query_row("SELECT 1 FROM games LIMIT 1", [], |_| Ok(())).is_ok())
        })
        .await
        .unwrap_or(false);
    if has_games && owed == 0 {
        crate::jobs::remove_setup_sentinel(&state.db_path);
        *state.setup.lock().unwrap() = SetupPhase::Idle;
        eprintln!("First-run setup already complete (populated database, nothing pending) — cleared a stale setup marker.");
        return;
    }

    let imported_now: u64 = state
        .reads
        .run(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM source_items WHERE imported = TRUE",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n as u64)
            .map_err(|e| anyhow::anyhow!(e))
        })
        .await
        .unwrap_or(0);

    let (prev_attempts, prev_imported) = crate::jobs::read_setup_sentinel(&state.db_path);
    let attempts = next_setup_attempt(prev_attempts, prev_imported, imported_now);

    if attempts >= SETUP_RESUME_CAP {
        eprintln!(
            "First-run setup has not progressed across {SETUP_RESUME_CAP} restarts \
             ({imported_now} issue(s) imported) — not auto-resuming. Reset from the app to retry."
        );
        *state.setup.lock().unwrap() = SetupPhase::Failed;
        return;
    }

    crate::jobs::set_setup_sentinel(&state.db_path, attempts, imported_now);
    eprintln!(
        "Resuming interrupted first-run setup ({} issue(s) imported so far).",
        imported_now
    );
    *state.setup.lock().unwrap() = SetupPhase::Running;
    let _ = spawn_first_run_pipeline(state, &sources);
}

/// Watch the first-run pipeline and settle the setup phase: on success, record
/// each source's sync run (so the scheduler won't re-import it), clear the
/// sentinel and return to `Idle`; on any job error, mark `Failed`, cancel the
/// rest, and leave the sentinel so the user is offered a reset.
fn spawn_setup_watcher(state: AppState, ids: Vec<String>, source_keys: Vec<String>) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let snaps: Vec<Option<JobSnapshot>> =
                ids.iter().map(|id| state.jobs.snapshot(id)).collect();
            // A job failed → setup failed: stop the rest, keep the sentinel so the
            // user is offered "Reset & start over".
            if snaps.iter().any(|s| matches!(s, Some(sn) if sn.status == "error")) {
                for id in &ids { state.jobs.cancel(id); }
                *state.setup.lock().unwrap() = SetupPhase::Failed;
                break;
            }
            // A job vanished (registry cleared by a restart) → stop; the startup
            // safety-net handles the partially-set-up database.
            if snaps.iter().any(Option::is_none) {
                break;
            }
            // All jobs terminal → success. A `cancelled` job (e.g. the user
            // disabled that source mid-setup, #191) counts as done-enough: setup
            // settles for the sources that remain instead of spinning forever
            // waiting for a job that will never reach `done`.
            if snaps.iter().all(|s| matches!(s, Some(sn) if sn.status == "done" || sn.status == "cancelled")) {
                let keys = source_keys.clone();
                state.writer.run(move |conn| {
                    for k in &keys {
                        let _ = crate::sources::record_run(conn, k, "ok");
                    }
                }).await;
                crate::jobs::remove_setup_sentinel(&state.db_path);
                *state.setup.lock().unwrap() = SetupPhase::Idle;
                break;
            }
        }
    });
}

/// Reset to a fresh empty database — clean recovery from an interrupted/failed
/// first-run load. Cancels in-flight jobs, then drops + recreates the database on
/// an empty schema. The user re-runs the wizard afterwards.
async fn setup_reset_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    // Reset must run with the writer idle: it swaps every connection at once, and
    // a write job running mid-swap could error into the #82 recovery reopen and
    // race this reset's reopen (two gates competing for the same actors). The
    // Reset action is only offered on the failed/idle state, so this is a guard
    // against a stray call, not a normal path.
    if state.jobs.list().iter().any(|j| j.status == "running") {
        return Err((
            StatusCode::CONFLICT,
            "An operation is still running — wait for it to finish or cancel it before resetting."
                .to_string(),
        ));
    }
    // Cancel anything still queued so it doesn't run ahead of the reopen.
    for j in state.jobs.list() {
        if j.status == "queued" {
            state.jobs.cancel(&j.id);
        }
    }
    let writer = state.writer.clone();
    let reads = state.reads.clone();
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || crate::jobs::reset_connections(&writer, &reads, db_path))
        .await
        .map_err(db_err)?;
    *state.setup.lock().unwrap() = SetupPhase::Idle;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── Quick mutations (synchronous, run on the writer) ──────────────────────────

#[derive(Deserialize)]
struct VisibilityBody { visibility: String }
#[derive(Deserialize)]
struct CollectionBody { name: String }
#[derive(Deserialize)]
struct MovesBody { moves: String }

fn msg(text: String) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "message": text }))
}

async fn soft_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        let row: Option<(u32, u32, Option<String>)> = conn.query_row(
            "SELECT white_id, black_id, CAST(deleted_at AS VARCHAR) FROM games WHERE id = ?",
            duckdb::params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).ok();
        let (white_id, black_id, already) = row
            .ok_or((StatusCode::NOT_FOUND, format!("game {} not found", id)))?;
        if already.is_some() {
            return Ok(msg(format!("Game {} already soft-deleted.", id)));
        }
        conn.execute("UPDATE games SET deleted_at = CAST(NOW() AS TIMESTAMP) WHERE id = ?", duckdb::params![id]).map_err(db_err)?;
        crate::db::queries::recalculate_game_count_for(conn, white_id).map_err(db_err)?;
        if black_id != white_id {
            crate::db::queries::recalculate_game_count_for(conn, black_id).map_err(db_err)?;
        }
        Ok(msg(format!("Game {} soft-deleted.", id)))
    }).await
}

async fn restore_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        let row: Option<(u32, u32, Option<String>)> = conn.query_row(
            "SELECT white_id, black_id, CAST(deleted_at AS VARCHAR) FROM games WHERE id = ?",
            duckdb::params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).ok();
        let (white_id, black_id, was_deleted) = row
            .ok_or((StatusCode::NOT_FOUND, format!("game {} not found", id)))?;
        if was_deleted.is_none() {
            return Ok(msg(format!("Game {} is not deleted.", id)));
        }
        conn.execute("UPDATE games SET deleted_at = NULL WHERE id = ?", duckdb::params![id]).map_err(db_err)?;
        crate::db::queries::recalculate_game_count_for(conn, white_id).map_err(db_err)?;
        if black_id != white_id {
            crate::db::queries::recalculate_game_count_for(conn, black_id).map_err(db_err)?;
        }
        Ok(msg(format!("Game {} restored.", id)))
    }).await
}

async fn set_visibility_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<VisibilityBody>,
) -> ApiResult<serde_json::Value> {
    let v = body.visibility.trim().to_lowercase();
    if v != "public" && v != "private" {
        return Err((StatusCode::BAD_REQUEST, format!("visibility must be 'public' or 'private', got {:?}", body.visibility)));
    }
    state.writer.run(move |conn| {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM games WHERE id = ?)", duckdb::params![id], |r| r.get(0),
        ).unwrap_or(false);
        if !exists {
            return Err((StatusCode::NOT_FOUND, format!("game {} not found", id)));
        }
        conn.execute("UPDATE games SET visibility = ? WHERE id = ?", duckdb::params![v, id]).map_err(db_err)?;
        Ok(msg(format!("Game {} set to {}.", id, v)))
    }).await
}

async fn add_collection_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<CollectionBody>,
) -> ApiResult<serde_json::Value> {
    let name = body.name.trim().to_string();
    if name.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "collection name must not be empty".into()));
    }
    state.writer.run(move |conn| {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM games WHERE id = ?)", duckdb::params![id], |r| r.get(0),
        ).unwrap_or(false);
        if !exists {
            return Err((StatusCode::NOT_FOUND, format!("game {} not found", id)));
        }
        let collection_id = crate::importer::upsert_collection(conn, &name).map_err(db_err)?;
        conn.execute(
            "INSERT INTO game_collections (game_id, collection_id) VALUES (?, ?)
             ON CONFLICT (game_id, collection_id) DO NOTHING",
            duckdb::params![id, collection_id],
        ).map_err(db_err)?;
        Ok(msg(format!("Game {} added to collection {:?}.", id, name)))
    }).await
}

async fn remove_collection_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<CollectionBody>,
) -> ApiResult<serde_json::Value> {
    let name = body.name.trim().to_string();
    state.writer.run(move |conn| {
        let collection_id: Option<i32> = conn.query_row(
            "SELECT id FROM collections WHERE name = ?", duckdb::params![name], |r| r.get(0),
        ).ok();
        let Some(cid) = collection_id else {
            return Ok(msg(format!("Collection {:?} does not exist.", name)));
        };
        let removed = conn.execute(
            "DELETE FROM game_collections WHERE game_id = ? AND collection_id = ?",
            duckdb::params![id, cid],
        ).map_err(db_err)?;
        if removed == 0 {
            return Ok(msg(format!("Game {} was not in collection {:?}.", id, name)));
        }
        // Drop the collection if it is now empty (the filter list refetches on
        // every mutation, so an empty collection would otherwise linger).
        let remaining: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_collections WHERE collection_id = ?", duckdb::params![cid], |r| r.get(0),
        ).unwrap_or(0);
        if remaining == 0 {
            conn.execute("DELETE FROM collections WHERE id = ?", duckdb::params![cid]).map_err(db_err)?;
        }
        Ok(msg(format!("Game {} removed from collection {:?}.", id, name)))
    }).await
}

async fn set_moves_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<MovesBody>,
) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::do_set_moves(conn, id, &body.moves, &crate::reporter::Reporter::silent())
            .map_err(db_err)?;
        Ok(msg(format!("Game {} moves updated.", id)))
    }).await
}

#[derive(Deserialize)]
struct HeadersBody { tags: serde_json::Value }

// ── The Study board (study.rs) ───────────────────────────────────────────────

#[derive(Deserialize)]
struct StudyQuery {
    /// Every game ever on the board, not only the last 30 days' done.
    #[serde(default)]
    all: bool,
}

/// The board: its cards, the trainers named so far, and today (the server's,
/// which the columns follow).
async fn study_board_handler(State(state): State<AppState>, Query(q): Query<StudyQuery>) -> ApiResult<serde_json::Value> {
    state.reads.run(move |conn| {
        let today = crate::study::today();
        let cards = crate::study::board(conn, q.all, &today).map_err(db_err)?;
        let trainers = crate::study::trainers(conn).map_err(db_err)?;
        Ok(Json(serde_json::json!({ "cards": cards, "trainers": trainers, "today": today, "done_days": crate::study::DONE_DAYS })))
    }).await
}

/// A game put on the board, or moved on it.
async fn study_set_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<crate::study::Move>,
) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        let today = crate::study::today();
        let s = crate::study::set(conn, id, &body, &today)
            .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;
        let stage = s.stage(&today);
        Ok(Json(serde_json::json!({ "study": s, "stage": stage })))
    }).await
}

/// A game taken off the board.
async fn study_remove_handler(State(state): State<AppState>, AxumPath(id): AxumPath<u32>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::study::remove(conn, id).map_err(db_err)?;
        Ok(msg(format!("Game {id} taken off the Analysis page.")))
    }).await
}

async fn set_headers_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<HeadersBody>,
) -> ApiResult<serde_json::Value> {
    // do_set_headers parses a JSON array of {name,value} from a string.
    let tags_json = serde_json::to_string(&body.tags).map_err(db_err)?;
    state.writer.run(move |conn| {
        crate::do_set_headers(conn, id, &tags_json, &crate::reporter::Reporter::silent())
            .map_err(db_err)?;
        Ok(msg(format!("Game {} headers updated.", id)))
    }).await
}

#[derive(Deserialize)]
struct FideIdBody { fide_id: u32 }

async fn set_fide_id_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<u32>,
    Json(body): Json<FideIdBody>,
) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        crate::do_set_fide_id(conn, id, body.fide_id).map_err(db_err)?;
        Ok(msg(format!("Player {} FIDE ID set to {}.", id, body.fide_id)))
    }).await
}

async fn purge_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    state.writer.run(move |conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM games WHERE deleted_at IS NOT NULL", [], |r| r.get(0),
        ).unwrap_or(0);
        if count == 0 {
            return Ok(msg("No soft-deleted games to purge.".into()));
        }
        conn.execute_batch(
            "DELETE FROM positions
                WHERE game_id IN (SELECT id FROM games WHERE deleted_at IS NOT NULL);
             DELETE FROM game_collections
                WHERE game_id IN (SELECT id FROM games WHERE deleted_at IS NOT NULL);
             DELETE FROM game_study
                WHERE game_id IN (SELECT id FROM games WHERE deleted_at IS NOT NULL);
             DELETE FROM games WHERE deleted_at IS NOT NULL;",
        ).map_err(db_err)?;
        Ok(msg(format!("Purged {} soft-deleted game(s).", count)))
    }).await
}

// ── Entry point ───────────────────────────────────────────────────────────────

/// Delete stale `upload-*` spool + staged-decompression entries a manual import
/// (`/import/upload`, #154) leaked. A clean import removes its own spool (jobs.rs)
/// and its staged file (a `Drop` guard), but a hard crash or kill skips both, so
/// they leak — some are multi-GB. Safe to run at startup: no import is in flight,
/// so every `upload-*` entry is orphaned. Covers `upload-<stamp>.{pgn,zip,zst,7z}`,
/// the `.import-tmp.pgn` staged `.zip` decode, and the `.7z-import-tmp` directory
/// (all share the `upload-` prefix; the DB's own `chess.db*` files never match).
fn sweep_orphan_uploads(dir: &std::path::Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut removed = 0u32;
    for entry in rd.flatten() {
        if !entry.file_name().to_string_lossy().starts_with("upload-") {
            continue;
        }
        let path = entry.path();
        let ok = if path.is_dir() {
            std::fs::remove_dir_all(&path).is_ok()
        } else {
            std::fs::remove_file(&path).is_ok()
        };
        if ok {
            removed += 1;
        }
    }
    if removed > 0 {
        eprintln!("Removed {removed} orphaned upload file(s) left by a previously-interrupted import.");
    }
}

/// Raise the daemon's process priority on Windows (#245). The service context
/// runs write-heavy maintenance (position indexing, dedup) measurably slower
/// than a foreground console at default priority. ABOVE_NORMAL is deliberate:
/// High gave only a modest further gain in testing, and Realtime catastrophically
/// starved the OS's own I/O threads (a measured 10x slowdown) — never use it.
/// No-op (with a note) if the call fails; harmless on a machine where the user
/// lowered it manually.
#[cfg(windows)]
fn raise_process_priority() {
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS,
    };
    // SAFETY: GetCurrentProcess returns a pseudo-handle that needs no cleanup;
    // SetPriorityClass on it affects only our own process.
    let ok = unsafe { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS) };
    if ok == 0 {
        eprintln!("note: could not raise process priority (continuing at default)");
    }
}

#[cfg(not(windows))]
fn raise_process_priority() {}

/// Serve the API on `bind` (e.g. `127.0.0.1:7777`). `token`, when present, is
/// required on every request except `/status`; `main` supplies it exactly when
/// the bind address is reachable from other machines (#247).
pub async fn run(
    conn: Connection,
    bind: String,
    token: Option<String>,
    db_path: std::path::PathBuf,
) -> Result<()> {
    raise_process_priority();

    // Clear any upload spool/temp files leaked by an import that crashed or was
    // killed before its own cleanup ran — none are in use at startup.
    if let Some(dir) = db_path.parent() {
        sweep_orphan_uploads(dir);
    }

    // The passed connection opened the database read-write. Clone it into a pool
    // of read connections (concurrent SELECTs via DuckDB in-process MVCC); the
    // original becomes the single writer that runs all mutations and jobs.
    const READ_POOL_SIZE: usize = 4;
    let mut readers = Vec::with_capacity(READ_POOL_SIZE);
    for _ in 0..READ_POOL_SIZE {
        readers.push(conn.try_clone()?);
    }
    let reads = ReadPool::new(readers);
    let writer = ConnActor::new(conn);
    let jobs = Arc::new(JobManager::new(
        writer.clone(),
        reads.clone(),
        tokio::runtime::Handle::current(),
        db_path.clone(),
    ));

    // Server-owned update scheduler: submits the `update` job when due, and skips
    // its work while a first-run setup is in progress (db_path lets it check the
    // sentinel).
    crate::scheduler::spawn(jobs.clone(), reads.clone(), db_path.clone());

    let setup = Arc::new(std::sync::Mutex::new(SetupPhase::Idle));
    // Before the engines: the ceiling of Stockfish's hash depends on the budget.
    crate::db::load_budget(db_path.parent().unwrap_or(std::path::Path::new(".")));
    let engine = crate::engine::Engine::new(db_path.parent().unwrap_or(std::path::Path::new(".")));
    crate::cloud_eval::init_settings(db_path.parent().unwrap_or(std::path::Path::new(".")));
    crate::repertoire::init_settings(db_path.parent().unwrap_or(std::path::Path::new(".")));
    let lc0 = crate::engine::Engine::new_kind(db_path.parent().unwrap_or(std::path::Path::new(".")), crate::engine::Kind::Lc0);
    // The engines keep their results in the database (engine_evals).
    engine.set_store(crate::engine::EvalStore::new(reads.clone()));
    crate::engine::register_stockfish(engine.clone());
    crate::cloud_eval::set_store(reads.clone());
    lc0.set_store(crate::engine::EvalStore::new(reads.clone()));
    let state = AppState { reads, writer, jobs, db_path, setup, engine, lc0 };
    spawn_auto_analyse(state.clone());
    crate::push::spawn(state.clone());

    // A leftover sentinel means a prior first-run setup didn't finish cleanly. The
    // unbootable case was already handled by the startup safety-net (which wipes +
    // clears it); reaching here with the sentinel present means the DB opened but
    // the load was interrupted. Resume it from the durable ledger (#134) rather
    // than dead-ending at Failed — deep-history sources (Ajedrez) that were still
    // downloading when the machine shut down continue instead of vanishing. The
    // resume caps repeated no-progress attempts and falls back to Failed itself.
    if crate::jobs::setup_sentinel_present(&state.db_path) {
        resume_interrupted_setup(&state).await;
    }

    let app = Router::new()
        .route("/status",                              get(status_handler))
        .route("/collections",                         get(collections_handler))
        // Opening repertoire (#327): books of chapters.
        .route("/repertoire",                          get(repertoire_list_handler))
        .route("/repertoire/books",                    post(repertoire_book_create_handler))
        .route("/repertoire/books/{id}",               put(repertoire_book_update_handler).delete(repertoire_book_delete_handler))
        .route("/repertoire/books/{id}/chapters",      post(repertoire_chapters_add_handler))
        .route("/repertoire/books/{id}/pgn",           get(repertoire_book_pgn_handler))
        .route("/repertoire/chapters/{id}",            get(repertoire_chapter_handler).put(repertoire_chapter_update_handler).delete(repertoire_chapter_delete_handler))
        .route("/repertoire/chapters/{id}/moves",      put(repertoire_chapter_moves_handler))
        .route("/repertoire/chapters/{id}/pgn",        get(repertoire_chapter_pgn_handler))
        .route("/repertoire/chapters/{id}/stats",      get(repertoire_chapter_stats_handler))
        .route("/repertoire/chapters/{id}/mine",       get(repertoire_chapter_mine_handler))
        .route("/repertoire/match",                    post(repertoire_match_handler))
        .route("/repertoire/evaluate",                 post(repertoire_evaluate_handler))
        .route("/repertoire/books/{id}/mine",          get(repertoire_book_mine_handler))
        .route("/repertoire/chapters/{id}/games",      get(repertoire_chapter_games_handler))
        .route("/repertoire/books/{id}/games",         get(repertoire_book_games_handler))
        .route("/repertoire/import",                   post(repertoire_import_handler))
        .route("/repertoire/import/zip",               post(repertoire_import_zip_handler).layer(DefaultBodyLimit::max(256 * 1024 * 1024)))
        .route("/repertoire/backup",                   get(repertoire_backup_handler))
        .route("/repertoire/restore",                  post(repertoire_restore_handler).layer(DefaultBodyLimit::max(256 * 1024 * 1024)))
        .route("/repertoire/backup/signature",         get(repertoire_backup_signature_handler))
        .route("/repertoire/chapters/delete",          post(repertoire_chapters_delete_handler))
        .route("/repertoire/chapters/order",           post(repertoire_chapters_order_handler))
        .route("/repertoire/pgn",                      get(repertoire_all_pgn_handler))
        .route("/repertoire/settings",                 get(repertoire_settings_handler).put(repertoire_settings_put_handler))
        .route("/drill/reviews",                       post(drill_record_handler))
        .route("/drill/cards",                         get(drill_cards_handler))
        .route("/drill/played",                        get(drill_played_handler))
        .route("/drill/import",                        post(drill_import_handler))
        .route("/drill/today",                         get(drill_today_handler))
        .route("/push/key",                            get(push_key_handler))
        .route("/push/subscription",                   put(push_subscribe_handler).delete(push_unsubscribe_handler))
        .route("/push/watch",                          put(push_watch_handler))
        .route("/push/test",                           post(push_test_handler))
        .route("/drill/log",                           get(drill_log_handler).post(drill_log_put_handler))
        .route("/drill/conflicts",                     get(drill_conflicts_handler))
        .route("/drill/settings",                      get(drill_settings_handler).put(drill_settings_put_handler))
        .route("/sources",                             get(sources_handler))
        .route("/sources/{key}/enabled",               post(set_source_enabled_handler))
        .route("/accounts",                            get(accounts_handler).post(account_add_handler))
        .route("/accounts/sync",                       post(accounts_sync_handler))
        .route("/accounts/{id}",                       axum::routing::delete(account_delete_handler))
        .route("/accounts/{id}/enabled",               post(account_enabled_handler))
        .route("/accounts/{id}/from",                  post(account_from_handler))
        .route("/accounts/{id}/sync",                  post(account_sync_handler))
        .route("/players/{id}/recent",                 get(player_recent_handler))
        .route("/schedule",                            get(get_schedule_handler).post(set_schedule_handler))
        .route("/players",                             get(players_handler))
        .route("/players/{id}",                        get(player_by_id_handler))
        .route("/players/{id}/stats",                  get(player_stats_handler))
        .route("/players/{keep_id}/merge/{drop_id}",   post(merge_players_handler))
        .route("/games",                               get(games_handler))
        .route("/games/{id}",                          get(game_by_id_handler).delete(delete_game_handler))
        .route("/games/{id}/soft-delete",              post(soft_delete_handler))
        .route("/games/{id}/restore",                  post(restore_handler))
        .route("/games/{id}/visibility",               post(set_visibility_handler))
        .route("/games/{id}/collections",              post(add_collection_handler))
        .route("/games/{id}/collections/remove",       post(remove_collection_handler))
        .route("/games/{id}/moves",                    post(set_moves_handler))
        .route("/games/{id}/headers",                  post(set_headers_handler))
        .route("/games/{id}/study",                    put(study_set_handler).delete(study_remove_handler))
        .route("/study",                               get(study_board_handler))
        .route("/players/{id}/fide-id",                post(set_fide_id_handler))
        .route("/purge",                               post(purge_handler))
        // First-run setup pipeline (#40 C4): start the fast import→prepare queue,
        // and reset to a clean empty DB if it was interrupted/failed.
        .route("/setup/start",                         post(setup_start_handler))
        .route("/setup/reset",                         post(setup_reset_handler))
        .route("/position",                            get(position_handler))
        .route("/position/moves",                      get(position_moves_handler))
        .route("/cloud-eval",                          get(cloud_eval_handler))
        .route("/engine",                              get(engine_status_handler).put(engine_configure_handler))
        .route("/memory",                              get(memory_handler).put(memory_put_handler))
        .route("/engine/analyse",                      get(engine_analyse_handler))
        .route("/engine/stop",                         post(engine_stop_handler))
        .route("/engines",                             get(engines_enabled_handler))
        .route("/engine/replies",                      get(engine_replies_handler))
        .route("/engine/alive",                        post(engine_alive_handler))
        .route("/engine/pause",                        post(engine_pause_handler))
        .route("/engine/quick",                        get(engine_quick_handler))
        .route("/engine/results",                      get(engine_results_handler).delete(engine_results_delete_handler))
        .route("/engine/remembered",                   get(engine_remembered_handler))
        .route("/engine/bench",                        post(engine_bench_handler))
        .route("/cloud-eval/lines",                    get(cloud_eval_lines_handler))
        .route("/cloud-eval/queue",                    post(cloud_eval_queue_handler))
        .route("/cloud-eval/watch",                    post(cloud_watch_add_handler).delete(cloud_watch_delete_handler))
        .route("/cloud-eval/watches",                  get(cloud_watches_handler))
        .route("/cloud-eval/kept",                     get(cloud_kept_handler).delete(cloud_kept_delete_handler))
        .route("/cloud-eval/settings",                 get(cloud_settings_handler).put(cloud_settings_put_handler))
        .route("/lichess-eval",                        get(lichess_eval_handler))
        // Long-running mutation jobs with streamed progress.
        .route("/jobs",                                get(list_jobs_handler).post(create_job_handler))
        .route("/maintenance/run",                     post(run_maintenance_handler))
        // Streamed PGN upload (#154): disable the default body-size cap so a
        // multi-GB file streams straight to a spool + import job.
        .route("/import/upload", post(import_upload_handler).layer(DefaultBodyLimit::disable()))
        .route("/backup/download", get(backup_download_handler))
        .route("/backup/signature", get(backup_signature_handler))
        .route("/jobs/{id}",                           get(get_job_handler))
        .route("/jobs/{id}/events",                    get(job_events_handler))
        .route("/jobs/{id}/cancel",                    post(cancel_job_handler))
        .route("/jobs/{id}/retry",                     post(retry_job_handler))
        .with_state(state);

    // Reaching beyond loopback requires a token (#247): the API has no auth and
    // several endpoints are destructive (purge, setup reset, delete), so a bare
    // LAN bind would hand the database to the whole network. On loopback too,
    // for what a proxy on this machine forwards (Tailscale Serve: the phone
    // trainer's sync).
    let app = match token {
        Some(t) => app.layer(axum::middleware::from_fn_with_state(
            std::sync::Arc::new(t),
            require_token,
        )),
        None => app,
    };

    // Allow the bundled webview (a cross-origin caller, e.g. tauri://localhost)
    // to reach this local server. Applied OUTSIDE the auth middleware — layers
    // added later wrap earlier ones — so 401 responses carry CORS headers too.
    // Otherwise the webview blocks the 401 at the network layer and the client
    // sees an opaque "TypeError: Load failed" instead of an auth failure it can
    // explain to the user (found in the first two-machine test).
    let app = app.layer(CorsLayer::permissive());

    let listener = tokio::net::TcpListener::bind(&bind).await?;
    println!("chess-db server listening on http://{}", bind);
    // `into_make_service_with_connect_info` is what puts the caller's address
    // in the request extensions, which the token check needs to recognise a
    // local caller (see `require_token`).
    axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await?;
    Ok(())
}

/// Whether the request came from this machine. Reads the peer address of the
/// connection itself (`ConnectInfo`), so a remote caller cannot claim it with
/// a header.
fn is_local_caller(req: &axum::extract::Request) -> bool {
    req.extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .is_some_and(|info| info.0.ip().is_loopback())
        && !is_proxied(req)
}

/// A request a proxy on this machine forwarded — Tailscale Serve (its
/// `Tailscale-User-Login`), or any proxy setting `X-Forwarded-For` or
/// `Forwarded` — comes from elsewhere, whatever its connection says. These
/// headers only ever add the token requirement, never lift it, so forging
/// them gains nothing.
fn is_proxied(req: &axum::extract::Request) -> bool {
    let h = req.headers();
    ["tailscale-user-login", "x-forwarded-for", "forwarded"].iter().any(|k| h.contains_key(*k))
}

/// Reject requests without the shared token. `/status` stays open so a client
/// can tell "server unreachable" from "wrong token" (it exposes only version and
/// counters), and CORS preflights must pass or browsers never send the header.
///
/// Callers from this machine (127.0.0.0/8, ::1) are exempt, which is the rule
/// the API had before it could bind beyond loopback: the OS confines them to
/// the machine, and anyone with an account on it can read the database file
/// anyway. The consequence is that on a multi-user machine any local account
/// can reach the destructive endpoints. A request a proxy forwarded
/// (Tailscale Serve, or a proxy setting `X-Forwarded-For`) is no local
/// caller's: it needs the token too (`is_proxied`). The address comes from the
/// connection, never from a header, so it cannot be forged by a remote caller;
/// the proxy's headers only add the requirement.
async fn require_token(
    axum::extract::State(expected): axum::extract::State<std::sync::Arc<String>>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let open = req.uri().path() == "/status" || req.method() == axum::http::Method::OPTIONS;
    if open || is_local_caller(&req) {
        return next.run(req).await;
    }
    // Header is the normal channel. The query fallback exists for SSE: the
    // browser EventSource API cannot set headers, so the job-progress stream
    // has no other way to authenticate. A token in a URL can end up in logs,
    // which is tolerable for a LAN server addressed by the client itself, and
    // is the standard workaround.
    let from_header = req
        .headers()
        .get(crate::auth::TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let provided = from_header.unwrap_or_else(|| {
        req.uri()
            .query()
            .and_then(|q| {
                q.split('&').find_map(|kv| {
                    kv.strip_prefix("token=").map(|v| {
                        // Percent-decoding isn't needed: tokens are hex.
                        v.to_owned()
                    })
                })
            })
            .unwrap_or_default()
    });
    let provided = provided.as_str();
    if crate::auth::matches(&expected, provided) {
        next.run(req).await
    } else {
        // Fully qualified: bare `StatusCode` in this module is reqwest's.
        use axum::response::IntoResponse;
        (
            axum::http::StatusCode::UNAUTHORIZED,
            "missing or invalid access token — set it in the client's server settings",
        )
            .into_response()
    }
}

#[cfg(test)]
mod token_tests {
    use super::is_local_caller;
    use axum::extract::ConnectInfo;
    use std::net::SocketAddr;

    fn req(peer: Option<&str>) -> axum::extract::Request {
        let mut r = axum::extract::Request::new(axum::body::Body::empty());
        if let Some(p) = peer {
            r.extensions_mut().insert(ConnectInfo(p.parse::<SocketAddr>().unwrap()));
        }
        r
    }

    #[test]
    fn callers_from_this_machine_need_no_token() {
        assert!(is_local_caller(&req(Some("127.0.0.1:53122"))));
        assert!(is_local_caller(&req(Some("127.0.0.53:9000"))));
        assert!(is_local_caller(&req(Some("[::1]:53122"))));
    }

    #[test]
    fn what_a_proxy_forwards_is_no_local_callers() {
        for header in ["tailscale-user-login", "x-forwarded-for", "forwarded"] {
            let mut r = req(Some("127.0.0.1:53122"));
            r.headers_mut().insert(header, "someone".parse().unwrap());
            assert!(!is_local_caller(&r), "{header}");
        }
    }

    #[test]
    fn everyone_else_does() {
        assert!(!is_local_caller(&req(Some("192.168.1.10:53122"))));
        assert!(!is_local_caller(&req(Some("10.0.0.2:80"))));
        assert!(!is_local_caller(&req(Some("[2001:db8::1]:443"))));
        // No connection info at all (a hand-built request): not local.
        assert!(!is_local_caller(&req(None)));
    }
}

#[cfg(test)]
mod games_sql_tests {
    use super::build_games_sql;

    // Games page: Player 1 + Player 2 both resolved to ids (autocomplete).
    fn sql(player_id: Option<u32>, opponent_id: Option<u32>, opponent: Option<&str>, color: &str) -> String {
        build_games_sql(
            None, None, player_id, Some(color), opponent, opponent_id,
            None, None, None, None, // white/black + fide
            None, None, None, None, None, // event, eco, first_moves, from, to
            None, None, None, None, None, // fen_hash, collection_id, visibility, time_class, study
            false, false, false, false, None, // include_deleted, include_pgn, count, exclude_engines, sort
            100, 0,
        ).0
    }

    // The Analysis page's list of games reaching a position sorts by the rating
    // of the side to move, so the strongest games come first.
    fn sorted(sort: Option<&str>) -> String {
        build_games_sql(
            None, None, Some(1), Some("any"), None, None,
            None, None, None, None,
            None, None, None, None, None,
            Some(42), None, None, None, None,
            false, false, false, false, sort,
            100, 0,
        ).0
    }

    #[test]
    fn rating_sort_leads_the_order_and_keeps_the_date_tiebreak() {
        let both = sorted(Some("elo_sum"));
        assert!(both.contains("ORDER BY (g.white_elo + g.black_elo) DESC NULLS LAST, replace(g.date"), "{both}");
        let w = sorted(Some("white_elo"));
        assert!(w.contains("ORDER BY g.white_elo DESC NULLS LAST, replace(g.date"), "{w}");
        let b = sorted(Some("black_elo"));
        assert!(b.contains("ORDER BY g.black_elo DESC NULLS LAST, replace(g.date"), "{b}");
    }

    #[test]
    fn unknown_or_missing_sort_keeps_the_date_order() {
        assert!(sorted(None).contains("ORDER BY replace(g.date"));
        assert!(sorted(Some("nonsense")).contains("ORDER BY replace(g.date"));
    }

    #[test]
    fn two_player_ids_any_colour_match_either_way() {
        let s = sql(Some(1), Some(2), None, "any");
        assert!(
            s.contains("(g.white_id = ? AND g.black_id = ?) OR (g.white_id = ? AND g.black_id = ?)"),
            "{s}"
        );
    }

    #[test]
    fn two_player_ids_colour_specific() {
        assert!(sql(Some(1), Some(2), None, "white").contains("g.white_id = ? AND g.black_id = ?"));
        assert!(sql(Some(1), Some(2), None, "black").contains("g.black_id = ? AND g.white_id = ?"));
    }

    #[test]
    fn opponent_name_path_is_unchanged_without_opponent_id() {
        let s = sql(Some(1), None, Some("carlsen"), "any");
        assert!(s.contains("name_normalized LIKE"), "{s}");
        // Not the id-based two-player predicate.
        assert!(!s.contains("g.black_id = ? AND g.white_id = ?"), "{s}");
    }
}

#[cfg(test)]
mod setup_resume_tests {
    use super::{next_setup_attempt, SETUP_RESUME_CAP};

    // Forward progress (more issues imported than last boot) resets the counter,
    // so a user resuming a big load across several sessions never trips the cap.
    #[test]
    fn progress_resets_the_attempt_counter() {
        assert_eq!(next_setup_attempt(2, 100, 250), 0);
        assert_eq!(next_setup_attempt(0, 0, 1), 0);
    }

    // No new issues imported → increment; enough no-progress boots reach the cap.
    #[test]
    fn no_progress_climbs_to_the_cap() {
        assert_eq!(next_setup_attempt(0, 100, 100), 1);
        assert_eq!(next_setup_attempt(1, 100, 100), 2);
        // A fresh count lower than recorded (e.g. a wipe) is not progress.
        assert_eq!(next_setup_attempt(1, 100, 50), 2);
        // Give-up boundary.
        assert!(next_setup_attempt(SETUP_RESUME_CAP - 1, 100, 100) >= SETUP_RESUME_CAP);
    }
}

#[cfg(test)]
mod sweep_orphan_uploads_tests {
    use super::sweep_orphan_uploads;
    use std::fs;

    // Every `upload-*` form (spool, staged decode, 7z temp dir) is removed, while
    // the database and its WAL — which never carry the prefix — are left alone.
    #[test]
    fn removes_upload_leftovers_but_keeps_the_database() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("lpdo-sweep-test-{stamp}"));
        fs::create_dir_all(&dir).unwrap();

        fs::write(dir.join("upload-1.pgn"), b"x").unwrap();
        fs::write(dir.join("upload-2.zip"), b"x").unwrap();
        fs::write(dir.join("upload-3.import-tmp.pgn"), b"x").unwrap();
        fs::create_dir_all(dir.join("upload-4.7z-import-tmp")).unwrap();
        fs::write(dir.join("upload-4.7z-import-tmp").join("inner.pgn"), b"x").unwrap();
        fs::write(dir.join("chess.db"), b"db").unwrap();
        fs::write(dir.join("chess.db.wal"), b"wal").unwrap();

        sweep_orphan_uploads(&dir);

        assert!(!dir.join("upload-1.pgn").exists());
        assert!(!dir.join("upload-2.zip").exists());
        assert!(!dir.join("upload-3.import-tmp.pgn").exists());
        assert!(!dir.join("upload-4.7z-import-tmp").exists());
        assert!(dir.join("chess.db").exists(), "database must survive");
        assert!(dir.join("chess.db.wal").exists(), "WAL must survive");

        let _ = fs::remove_dir_all(&dir);
    }
}
