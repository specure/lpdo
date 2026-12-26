// The import/normalise pipeline has a handful of functions whose parameters are
// genuinely all needed (DB handle, progress reporter, several independent knobs).
// Bundling them into context structs wouldn't make the call sites clearer, so we
// opt out of the arity lint crate-wide rather than scatter per-function allows.
#![allow(clippy::too_many_arguments)]

#[cfg(not(target_env = "msvc"))]
#[global_allocator]
static GLOBAL: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

mod accounts;
mod ajedrez;
mod auth;
mod cloud_eval;
mod db;
mod dedup;
mod drill;
mod engine;
mod fide;
mod importer;
mod jobs;
mod lichess;
mod net;
mod players;
mod reverse;
mod progress;
mod proxy;
mod reporter;
mod repertoire;
mod scheduler;
mod search;
mod sources;
mod serve;
mod study;
mod push;
mod study_log;
mod service;
mod twic;

use anyhow::{bail, Context, Result};
use clap::{Parser, Subcommand};
use std::path::{Path, PathBuf};

/// A game row fetched for the `games delete` confirmation prompt:
/// (id, white name, black name, date, event).
type GameDeleteRow = (u32, String, String, Option<String>, Option<String>);

/// A `source_items` row for `sources items`: (external_id, published_at,
/// downloaded, imported, filename, imported_games, min_game_date, max_game_date).
type SourceItemRow = (
    Option<String>, Option<String>, bool, bool, Option<String>,
    i64, Option<String>, Option<String>,
);

/// Root of LPDO's on-disk state. Honours `$LPDO_DATA_DIR` when set — used by the
/// packaged servers to point at a system path (`/var/lib/lpdo` on Linux,
/// `C:\ProgramData\LPDO` on Windows, where `dirs::home_dir()` can't be
/// redirected via `$HOME`) — otherwise falls back to `~/.chess-db`. Centralising
/// it here means the override reaches the CLI, `serve`, and the in-server update
/// scheduler (which resolve paths through the functions below) alike.
fn data_root() -> PathBuf {
    match std::env::var_os("LPDO_DATA_DIR") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".chess-db"),
    }
}

/// Default storage directory for TWIC zip archives. Used by `download` and
/// `import` when `--dir` is omitted. Matches the path the wizard and
/// MaintenancePanel write to so a CLI-only download is recognised by the GUI
/// (and vice versa).
fn default_dir() -> PathBuf {
    data_root().join("twic")
}

/// Per-source download directory: `data_root/<source_key>`. For `twic` this is
/// exactly `default_dir()`, so existing TWIC caches are found unchanged (#40).
fn source_dir(source_key: &str) -> PathBuf {
    data_root().join(source_key)
}

fn default_db_path() -> PathBuf {
    data_root().join("chess.db")
}

/// The lpdo-server system-service database, for `--system`: read it directly
/// while the server is stopped (needs sudo — the state dir is `lpdo:lpdo` 0750).
/// Linux only; the packaged Linux server keeps its data under `/var/lib/lpdo`
/// (`HOME=/var/lib/lpdo` → `.chess-db/chess.db`) (#214).
fn system_db_path() -> PathBuf {
    PathBuf::from("/var/lib/lpdo/.chess-db/chess.db")
}

/// When a command runs locally against the *default* (usually empty) local DB
/// while a stopped system server holds the real data, hint at how to reach it —
/// so an accidental "0 games" isn't mistaken for data loss (#214).
fn maybe_hint_system_db(cli: &Cli) {
    // Only when the user didn't pick a DB themselves.
    if cli.system || cli.db != default_db_path() {
        return;
    }
    let sys = system_db_path();
    if sys.exists() && sys != cli.db {
        eprintln!(
            "note: no lpdo-server running — reading your local database ({}).\n      \
             The server's database is at {}; start the server, or read it directly with:\n      \
             sudo chess-db --system <command>",
            cli.db.display(),
            sys.display(),
        );
    }
}

/// Default destination for `backup`. Matches the path shown in the GUI's
/// Maintenance panel so a manual CLI backup lands in the same place. When
/// unset, keeps the historical `~/lpdo/backup` (not under `.chess-db`).
fn default_backup_dir() -> PathBuf {
    match std::env::var_os("LPDO_DATA_DIR") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir).join("backup"),
        _ => dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("lpdo")
            .join("backup"),
    }
}

#[derive(Parser)]
#[command(name = "chess-db", version, about = "Chess reference database from TWIC archives")]
struct Cli {
    /// Path to DuckDB database file
    #[arg(long, global = true, default_value_os_t = default_db_path())]
    db: PathBuf,

    /// Output progress as newline-delimited JSON (for machine consumption)
    #[arg(long, global = true)]
    json: bool,

    /// Port of the lpdo-server daemon to proxy commands to (default 7777, or
    /// $LPDO_PORT). When the daemon is running it owns the database, so
    /// long-running commands are forwarded to it over HTTP.
    #[arg(long, global = true)]
    port: Option<u16>,

    /// Host of the lpdo-server daemon to proxy commands to (default 127.0.0.1,
    /// or $LPDO_HOST). Use this to drive a server on another machine (#247);
    /// it also needs --token, and implies --remote since there is no local
    /// database to fall back to.
    #[arg(long, global = true)]
    host: Option<String>,

    /// Access token for a server bound beyond loopback (also $LPDO_TOKEN). Find
    /// it in the server's data directory as `access-token`.
    #[arg(long, global = true)]
    token: Option<String>,

    /// Force direct database access — never proxy to a running daemon. Also via
    /// $LPDO_LOCAL=1. (The command will fail if the daemon holds the DB lock.)
    #[arg(long, global = true)]
    local: bool,

    /// Force proxying to the daemon; error if none is reachable.
    #[arg(long, global = true, conflicts_with = "local")]
    remote: bool,

    /// Read the system server's database directly (Linux: /var/lib/lpdo/.chess-db)
    /// — useful while the server is stopped. Needs sudo (the data is system-owned).
    #[arg(long, global = true)]
    system: bool,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Download TWIC PGN zip archives
    Download {
        /// Start from issue number (default: 1)
        #[arg(long, default_value_t = 1)]
        from: u32,
        /// Stop at issue number (default: latest)
        #[arg(long)]
        to: Option<u32>,
        /// Local storage directory
        #[arg(long, default_value_os_t = default_dir())]
        dir: PathBuf,
    },
    /// Import downloaded PGN files into DuckDB
    Import {
        /// Index positions by Zobrist hash up to this many half-moves (plies).
        /// Pass 0 to disable position indexing entirely.
        /// Ignored in bulk mode (chosen automatically by import size): run index-positions separately.
        /// Default: 40 half-moves (= 20 full moves each side).
        #[arg(long, default_value_t = 40)]
        max_position_depth: u16,
        /// Source directory
        #[arg(long, default_value_os_t = default_dir())]
        dir: PathBuf,
        /// Bulk-mode override: 0 forces bulk (drop indexes + defer position
        /// indexing). Any other value lets bulk mode be chosen automatically from
        /// the total import size, so it self-adjusts to per-source volume (#145).
        #[arg(long, default_value_t = 10)]
        reindex_threshold: usize,
        /// Use faster appender-based inserts instead of transactional inserts.
        /// WARNING: interrupting the import in fast mode may corrupt the database.
        #[arg(long)]
        fast: bool,
        /// Skip duplicate detection (fingerprint and ChessBase ID checks).
        /// Reduces peak memory significantly. Run 'games dedup' afterwards to remove any duplicates.
        #[arg(long)]
        skip_dedup: bool,
    },
    /// Import a PGN file or directory (skips already-imported files)
    ImportPgn {
        /// Path to a .pgn file (or a compressed .zip/.zst/.7z containing one) OR
        /// a directory of such files. Compressed inputs are decompressed and
        /// imported directly — no need to unpack a multi-GB archive first.
        path: PathBuf,
        /// Collection to add imported games to. Created on first use.
        #[arg(long, default_value = "Manual")]
        collection: String,
        /// Mark new games as private (default: public). Visibility is also
        /// ratcheted up when a public import dedup-matches an existing private game.
        #[arg(long)]
        private: bool,
        /// Behaviour when a game with the same fingerprint already exists.
        #[arg(long, value_parser = ["skip", "replace", "always"], default_value = "skip")]
        on_duplicate: String,
        /// Index positions by Zobrist hash up to this many half-moves (plies).
        /// Pass 0 to disable position indexing entirely.
        /// Ignored in bulk mode (chosen automatically by import size): run index-positions separately.
        /// Default: 40 half-moves (= 20 full moves each side).
        #[arg(long, default_value_t = 40)]
        max_position_depth: u16,
        /// Bulk-mode override: 0 forces bulk (drop indexes + defer position
        /// indexing). Any other value lets bulk mode be chosen automatically from
        /// the total import size, so it self-adjusts to per-source volume (#145).
        #[arg(long, default_value_t = 10)]
        reindex_threshold: usize,
        /// Use faster appender-based inserts instead of transactional inserts.
        /// WARNING: interrupting the import in fast mode may corrupt the database.
        #[arg(long)]
        fast: bool,
        /// Skip duplicate detection (fingerprint and ChessBase ID checks).
        /// Reduces peak memory significantly. Run 'games dedup' afterwards to remove any duplicates.
        #[arg(long)]
        skip_dedup: bool,
    },
    /// Build or rebuild the positions index from already-imported games.
    /// By default only indexes games not yet in the positions table (incremental).
    /// Use --rebuild to wipe and reprocess everything (e.g. when changing depth).
    IndexPositions {
        /// How many half-moves (plies) to index per game.
        /// Pass 0 to clear the positions table without rebuilding.
        /// Default: 40 half-moves (= 20 full moves each side).
        #[arg(long, default_value_t = 40)]
        max_position_depth: u16,
        /// Drop all existing positions and reindex from scratch.
        /// Use this when changing --max-position-depth on an existing index.
        #[arg(long)]
        rebuild: bool,
        /// Use slower, fully-transactional inserts instead of the default fast
        /// appender path. The fast path is crash-safe here (a rebuild or large
        /// index takes a safety snapshot first, #139), so --safe is rarely needed.
        #[arg(long)]
        safe: bool,
    },
    /// Search for games or players
    Search {
        #[command(subcommand)]
        subcommand: SearchCommands,
    },
    /// Show or delete games by ID
    Games {
        #[command(subcommand)]
        subcommand: GameCommands,
    },
    /// Manage player records
    Players {
        #[command(subcommand)]
        subcommand: PlayersCommands,
    },
    /// Manage the local FIDE player list (#162)
    Fide {
        #[command(subcommand)]
        subcommand: FideCommands,
    },
    /// Back up a collection's games to a timestamped, zip-compressed PGN file
    Backup {
        /// Collection to export (default: the private "My games" collection)
        #[arg(long, default_value = "My games")]
        collection: String,
        /// Destination directory; created if it does not exist
        #[arg(long, default_value_os_t = default_backup_dir())]
        dir: PathBuf,
    },
    /// Show database statistics
    Status,
    /// Start the REST API server
    Serve {
        /// Port to listen on
        #[arg(long, default_value_t = 7777)]
        port: u16,
        /// Address to listen on (default 127.0.0.1 — this machine only, or
        /// $LPDO_BIND). Use 0.0.0.0 to accept clients from the local network;
        /// that REQUIRES an access token, generated beside the database on first
        /// use and entered in the client's server settings (#247). Do not expose
        /// this port to the internet: there is no TLS.
        #[arg(long)]
        bind: Option<String>,
        /// Wipe the database before serving, starting from an empty schema. For a
        /// clean test run — combine with a stopped daemon or systemd override.
        #[arg(long)]
        fresh: bool,
    },
    /// Delete the database so the next start is a clean slate (for testing). Wipes
    /// the DB, its WAL and any safety snapshot; add --caches to also drop
    /// downloaded source archives. Refuses while the daemon holds the database.
    Reset {
        /// Also delete downloaded source archives (TWIC/Ajedrez/… under the data
        /// dir), forcing a fresh download on the next sync.
        #[arg(long)]
        caches: bool,
        /// Skip the confirmation prompt.
        #[arg(long, short = 'y')]
        yes: bool,
    },
    /// Manage the server as a background service (Linux systemd user service /
    /// macOS launchd LaunchAgent)
    Service {
        #[command(subcommand)]
        subcommand: ServiceCommands,
    },
    /// Manage import sources (the curated catalog of reference databases)
    Sources {
        #[command(subcommand)]
        subcommand: SourcesCommands,
    },
}

#[derive(Subcommand)]
enum SourcesCommands {
    /// List the catalog and each source's status in this database
    List,
    /// Enable a source so it is included in updates
    Enable {
        /// Source key (e.g. "twic")
        key: String,
    },
    /// Disable a source
    Disable {
        /// Source key (e.g. "twic")
        key: String,
    },
    /// Download and import one source now (a feed's new items)
    Sync {
        /// Source key (e.g. "twic")
        key: String,
        /// Use faster appender-based inserts (not crash-safe; see `import --fast`)
        #[arg(long)]
        fast: bool,
        /// Index positions up to this many half-moves (plies); 0 disables
        /// position indexing. Default 40. (Useful for large bulk sources like
        /// Ajedrez where the position index is unwanted overhead.)
        #[arg(long, default_value_t = 40)]
        max_position_depth: u16,
        /// Skip duplicate detection during import (lower memory, faster). Run
        /// `games dedup` afterwards. Also keeps cross-source duplicates so
        /// `sources overlap` can measure them.
        #[arg(long)]
        skip_dedup: bool,
    },
    /// Set a source's game-date window (which games to keep). Unspecified bounds
    /// are unbounded; re-run to change.
    Window {
        /// Source key (e.g. "twic")
        key: String,
        /// Keep games on or after this date (YYYY-MM-DD)
        #[arg(long)]
        from: Option<String>,
        /// Keep games on or before this date (YYYY-MM-DD)
        #[arg(long)]
        to: Option<String>,
        /// Drop games with no usable date
        #[arg(long)]
        exclude_undated: bool,
    },
    /// Report cross-collection duplicate coverage: how many games in
    /// collection A already have a duplicate in collection B (same match rule
    /// as `games dedup`). Read-only; requires --local when a daemon is running.
    Overlap {
        /// Collection A (the one whose coverage is measured), e.g. "TWIC"
        #[arg(long)]
        a: String,
        /// Collection B (the reference), e.g. "Ajedrez OTB"
        #[arg(long)]
        b: String,
        /// Bucket the result by date granularity
        #[arg(long, value_parser = ["month", "year", "none"], default_value = "month")]
        by: String,
    },
    /// List a source's tracked items (e.g. TWIC issues) with their publication
    /// dates and download/import status. Read-only; requires --local when a
    /// daemon is running.
    Items {
        /// Source key (e.g. "twic")
        key: String,
        /// Max rows to show (0 = all)
        #[arg(long, default_value_t = 0)]
        limit: usize,
    },
    /// Report FIDE-ID coverage: what fraction of games have both / one / neither
    /// player carrying a FIDE ID, plus player-level coverage. FIDE ID is the
    /// reliable cross-source join key, so low coverage means dedup and
    /// name-normalisation must fall back to fuzzy name matching. Read-only;
    /// requires --local when a daemon is running.
    FideCoverage {
        /// Restrict to one collection (e.g. "Ajedrez OTB"); omit for all games.
        #[arg(long)]
        collection: Option<String>,
        /// Bucket the game-level breakdown by date granularity.
        #[arg(long, value_parser = ["year", "none"], default_value = "none")]
        by: String,
    },
}

#[derive(Subcommand)]
enum ServiceCommands {
    /// Install + start the LPDO server as a per-user background service (runs on
    /// login, restarts on failure); on Linux also disables the old update timer.
    Install,
    /// Stop and remove the background service.
    Uninstall,
    /// Show whether the server service is running.
    Status,
}

// One subcommand variant carries many more inline args than the others; boxing
// it would fight clap's derive for no real benefit (these are short-lived,
// stack-allocated once at startup).
#[allow(clippy::large_enum_variant)]
#[derive(Subcommand)]
enum SearchCommands {
    /// Search games (unified: by player, by white/black, or by metadata)
    Games {
        /// Player name to search (either color); mutually exclusive with --white/--black
        #[arg(long)]
        name: Option<String>,
        /// Search by player FIDE ID (either color); mutually exclusive with --white/--black
        #[arg(long)]
        fide_id: Option<u32>,
        /// White player name; mutually exclusive with --name/--fide-id
        #[arg(long)]
        white: Option<String>,
        /// Black player name; mutually exclusive with --name/--fide-id
        #[arg(long)]
        black: Option<String>,
        /// White player FIDE ID
        #[arg(long)]
        white_fide_id: Option<u32>,
        /// Black player FIDE ID
        #[arg(long)]
        black_fide_id: Option<u32>,
        /// Filter by event name
        #[arg(long)]
        event: Option<String>,
        /// Filter by ECO code
        #[arg(long)]
        eco: Option<String>,
        /// Filter by opening moves, e.g. "1.e4 e6 2.d4 d5"
        #[arg(long)]
        first_moves: Option<String>,
        /// Filter games from this date (YYYY-MM-DD)
        #[arg(long)]
        from: Option<String>,
        /// Filter games to this date (YYYY-MM-DD)
        #[arg(long)]
        to: Option<String>,
        /// Filter games that reach a specific position (FEN string); requires position index
        #[arg(long)]
        fen: Option<String>,
        /// Restrict results to games in the named collection
        #[arg(long)]
        collection: Option<String>,
        /// Show aggregated move statistics for the position (requires --fen)
        #[arg(long)]
        moves_stats: bool,
        /// Show the opening moves of each game in the results list
        #[arg(long)]
        show_moves: bool,
        /// Maximum number of games to show
        #[arg(long, default_value_t = 100)]
        limit: u32,
        /// Output raw PGN for each matching game
        #[arg(long)]
        pgn: bool,
        /// Print total match count only, without listing games
        #[arg(long)]
        count: bool,
    },
    /// Search for player records by name or FIDE ID
    Players {
        /// Player name to search for
        #[arg(default_value = "")]
        name: String,
        /// Search by FIDE ID instead of name
        #[arg(long)]
        fide_id: Option<u32>,
        /// Exact name match instead of substring search
        #[arg(long)]
        exact: bool,
        /// Print only the player ID (errors if not exactly one match)
        #[arg(long)]
        id_only: bool,
    },
}

#[derive(Subcommand)]
enum FideCommands {
    /// Refresh the local FIDE player list (`fide_players`). With no arguments it
    /// downloads the official FIDE list zip and loads it; pass `--file` to load a
    /// local already-unzipped players list instead. Replaces the table contents.
    Refresh {
        /// Load a local FIDE players list file instead of downloading
        #[arg(long)]
        file: Option<PathBuf>,
        /// Override the download URL (default: the official FIDE list zip)
        #[arg(long)]
        url: Option<String>,
    },
}

#[derive(Subcommand)]
enum GameCommands {
    /// Show full PGN for one or more games
    Show {
        /// One or more game IDs
        #[arg(num_args = 1..)]
        ids: Vec<u32>,
    },
    /// Delete one or more games
    Delete {
        /// One or more game IDs
        #[arg(num_args = 1..)]
        ids: Vec<u32>,
        /// Skip confirmation prompt
        #[arg(long)]
        yes_all: bool,
    },
    /// Find and remove duplicate games (same players, date, and opening moves)
    Dedup {
        /// Show what would be deleted without making any changes
        #[arg(long)]
        dry_run: bool,
    },
    /// Remove non-standard games (Chess960 and game fragments) from the database
    Cleanup {
        /// Remove all non-standard games (Chess960 and game fragments)
        #[arg(long)]
        non_standard: bool,
        /// Show what would be deleted without making any changes
        #[arg(long)]
        dry_run: bool,
    },
    /// Replace a game's moves. The input is PGN movetext and MAY contain
    /// variations (parenthesised lines), NAGs and comments — they are stored
    /// verbatim in the `pgn` blob. Headers and player linkage are kept;
    /// move_count, opening_line and the `positions` index are rebuilt from the
    /// MAIN LINE only (variations are deliberately excluded from the position
    /// index). Empty input clears all moves, leaving just the result token.
    ///
    /// Pass the movetext via `--moves`, or set `--moves-stdin` to read it from
    /// standard input (preferred for movetext with variations/comments — it
    /// avoids command-line length limits and quoting issues on Windows).
    ///
    /// NOTE: only the derived main line is validated against the rules; moves
    /// inside variations are trusted as supplied (the editor validates them
    /// client-side).
    SetMoves {
        /// Game ID
        id: u32,
        /// PGN movetext; pass an empty string to clear all moves. Ignored when
        /// `--moves-stdin` is set.
        #[arg(long, default_value = "")]
        moves: String,
        /// Read the movetext from stdin instead of `--moves`.
        #[arg(long)]
        moves_stdin: bool,
    },
    /// Replace a game's PGN header tags. `--tags` takes a JSON array of
    /// {name, value} pairs (the full new tag set, not a diff). Updates the
    /// structured columns (event/site/date/round/result/eco/white_elo/black_elo)
    /// and the embedded `pgn` blob in lockstep. Does NOT touch player records
    /// or game→player linkage; use `players set-fide-id` / `players merge`
    /// for those.
    SetHeaders {
        /// Game ID
        id: u32,
        /// JSON: `[{"name":"Event","value":"..."}, ...]`
        #[arg(long)]
        tags: String,
    },
    /// Set a game's visibility to "public" or "private". This flips the
    /// games.visibility column directly — public games show up in default
    /// search/stats; private ones are filtered out unless explicitly requested.
    SetVisibility {
        /// Game ID
        id: u32,
        /// "public" or "private"
        visibility: String,
    },
    /// Add a game to a collection. Creates the collection on first use.
    /// Idempotent: re-adding an existing membership is a no-op.
    AddCollection {
        /// Game ID
        id: u32,
        /// Collection name
        name: String,
    },
    /// Remove a game from a collection. Idempotent: missing collection or
    /// membership is reported but not an error.
    RemoveCollection {
        /// Game ID
        id: u32,
        /// Collection name
        name: String,
    },
    /// Soft-delete a game: sets games.deleted_at and updates player counts.
    /// Reversible via `games restore`.
    SoftDelete {
        /// Game ID
        id: u32,
    },
    /// Restore a soft-deleted game (clears games.deleted_at, updates player counts).
    Restore {
        /// Game ID
        id: u32,
    },
    /// Permanently delete every soft-deleted game (and its positions and collection
    /// memberships). NOT recoverable. Use --dry-run to see how many rows would go.
    Purge {
        /// Show the count without deleting.
        #[arg(long)]
        dry_run: bool,
    },
}

#[derive(Subcommand)]
enum PlayersCommands {
    /// Recalculate and store game counts for all players
    UpdateGameCounts,
    /// Merge duplicate player records: those sharing a FIDE ID, and those sharing
    /// a normalised name (the key the importer identifies people by). A name held
    /// by two different FIDE IDs is left alone — those are namesakes
    Dedup {
        /// List every merge that would be made, and change nothing. A merge
        /// cannot be undone, so preview a first run on a large database.
        #[arg(long)]
        dry_run: bool,
    },
    /// Merge two player records: reassign all games from drop-id to keep-id, then delete drop-id
    Merge {
        /// Player ID to keep
        keep_id: u32,
        /// Player ID to remove (all their games are reassigned to keep-id)
        drop_id: u32,
        /// Skip confirmation prompt
        #[arg(long)]
        yes: bool,
    },
    /// Merge two players by name (looks up IDs automatically)
    MergeByName {
        /// Name of the player to keep
        keep_name: String,
        /// Name of the player to remove (their games are reassigned to keep)
        drop_name: String,
        /// Skip confirmation prompt
        #[arg(long)]
        yes: bool,
    },
    /// Apply a CSV file of name-based merge corrections (keep,drop columns)
    ApplyCorrections {
        /// Path to corrections CSV file
        path: PathBuf,
        /// Skip confirmation prompts
        #[arg(long)]
        yes: bool,
    },
    /// Export normalised player names (fide_id + canonical name) to a CSV file
    Export {
        /// Output CSV file path
        path: PathBuf,
    },
    /// Import normalised player names from a CSV file produced by players export
    Import {
        /// Input CSV file path
        path: PathBuf,
    },
    /// Export the reverse-resolution ledger (name → FIDE-ID outcomes, incl.
    /// unresolved negatives) to CSV, so the work is shareable and the same name
    /// isn't re-queried across clients/runs (#152).
    ExportResolutions {
        /// Output CSV file path
        path: PathBuf,
    },
    /// Import a resolution ledger produced by `players export-resolutions`:
    /// assign name→FIDE (single-exact) and record known-unresolved names.
    ImportResolutions {
        /// Input CSV file path
        path: PathBuf,
    },
    /// Set or back-fill a player's FIDE ID. Used by the edit-header dialog
    /// when the user supplies a FIDE ID for a player whose row was created
    /// from an earlier import that lacked it.
    SetFideId {
        /// Player ID
        player_id: u32,
        /// FIDE ID to assign
        fide_id: u32,
    },
    /// Canonicalise player names from the local FIDE list (fide_id → FIDE name).
    /// Purely local — run `fide refresh` first to populate the list. The old
    /// ratings.fide.com scraping was removed.
    Normalise {
        /// Print how many names would change without writing to the database
        #[arg(long)]
        dry_run: bool,
    },
    /// Reverse of `normalise` (#152): fetch missing FIDE IDs for named players —
    /// assign a FIDE ID to players that have none, FROM their name. For
    /// FIDE-less sources like Ajedrez. Resolves a name only on a single exact
    /// match (local DB, then the shared cache); ambiguous/unknown = left as-is.
    ResolveFide {
        /// Print what would be changed without writing to the database
        #[arg(long)]
        dry_run: bool,
        /// Override the cache service URL (default: compiled-in).
        #[arg(long)]
        service_url: Option<String>,
        /// API key for the cache service. Defaults to env CHESSVAULT_NORMALISE_API_KEY
        /// or the compile-time baked key; without a key the cache is skipped.
        #[arg(long)]
        service_key: Option<String>,
        /// Skip the shared cache service (local-DB inversion only).
        #[arg(long)]
        no_service: bool,
    },
}

/// Default position-index depth (half-moves), matching the importer's
/// `--max-position-depth 40` default. When the user re-imports later with a
/// different depth, `index-positions --rebuild` will reconcile.
const SET_MOVES_POSITION_DEPTH: i16 = 40;

/// Replace a game's main-line moves. Rewrites the pgn blob's body, recomputes
/// move_count + opening_line, and rebuilds the game's positions rows. Headers
/// and player linkage are preserved. Annotations on the existing blob (NAGs,
/// comments, variations) are lost — caller should warn beforehand.
fn do_set_moves(
    conn: &duckdb::Connection,
    id: u32,
    moves_str: &str,
    reporter: &reporter::Reporter,
) -> Result<()> {
    use shakmaty::san::San;
    use shakmaty::zobrist::Zobrist64;
    use shakmaty::{Chess, EnPassantMode, Position};

    let old_pgn: String = conn.query_row(
        "SELECT pgn FROM games WHERE id = ?",
        duckdb::params![id],
        |r| r.get(0),
    ).with_context(|| format!("game {} not found", id))?;

    // Split headers (everything up to and including the blank line) from the
    // existing body. We replace the body with the supplied movetext.
    let headers = split_headers(&old_pgn);

    // Derive the MAIN LINE (variations/comments/NAGs/numbers stripped) and walk
    // the board to validate it and rebuild the position index. The full
    // movetext — including variations — is stored verbatim below.
    let mainline = mainline_san_tokens(moves_str);
    let depth = SET_MOVES_POSITION_DEPTH;
    let mut board = Chess::default();
    let mut sans: Vec<String> = Vec::new();
    let mut positions: Vec<(i16, i64, Option<String>)> = Vec::new();
    // Initial position (half-move 0) — next_move filled in once we see the first move.
    {
        let h: Zobrist64 = board.zobrist_hash(EnPassantMode::Legal);
        positions.push((0, h.0 as i64, None));
    }

    for (idx, tok) in mainline.iter().enumerate() {
        let san: San = tok.parse()
            .with_context(|| format!("move {} (\"{}\") is not valid SAN", idx + 1, tok))?;
        let mv = san.to_move(&board)
            .with_context(|| format!("move {} (\"{}\") is illegal in this position", idx + 1, tok))?;
        // Render canonical SAN (with check/mate suffixes) before playing.
        let rendered = shakmaty::san::SanPlus::from_move_and_play_unchecked(&mut board, mv).to_string();
        sans.push(rendered.clone());

        let half_move = (idx as i16) + 1;
        if half_move <= depth + 1 {
            // Backfill next_move on the previous position record.
            if let Some(last) = positions.last_mut() {
                last.2 = Some(rendered.clone());
            }
        }
        if half_move <= depth {
            let h: Zobrist64 = board.zobrist_hash(EnPassantMode::Legal);
            positions.push((half_move, h.0 as i64, None));
        }
    }

    // Existing result token (column is canonical), defaulting to `*`.
    let result: Option<String> = conn.query_row(
        "SELECT result FROM games WHERE id = ?",
        duckdb::params![id],
        |r| r.get(0),
    ).unwrap_or(None);
    let result_token = result.as_deref().unwrap_or("*");

    // Store the full movetext verbatim so variations/comments/NAGs survive,
    // appending the canonical result token. Defensive: strip a trailing result
    // token the client may have included.
    let mut body_movetext = moves_str.trim();
    for r in ["1-0", "0-1", "1/2-1/2", "*"] {
        if let Some(s) = body_movetext.strip_suffix(r) {
            body_movetext = s.trim_end();
            break;
        }
    }
    let body = if body_movetext.is_empty() {
        result_token.to_string()
    } else {
        format!("{} {}", body_movetext, result_token)
    };
    // PGN spec: a blank line separates the tag pairs from the movetext.
    // `headers` already ends with one `\n` (from split_headers), so adding
    // another gives the required blank line.
    let new_pgn = format!("{}\n{}\n", headers, body);

    let move_count = sans.len() as i16;
    let opening_line = sans.iter().take(10).cloned().collect::<Vec<_>>().join(" ");

    crate::db::with_tx(conn, || {
        conn.execute(
            "UPDATE games SET pgn = ?, move_count = ?, opening_line = ? WHERE id = ?",
            duckdb::params![new_pgn, move_count, opening_line, id],
        )?;
        conn.execute("DELETE FROM positions WHERE game_id = ?", duckdb::params![id])?;
        let mut stmt = conn.prepare(
            "INSERT INTO positions (game_id, move_number, zobrist_hash, next_move) VALUES (?, ?, ?, ?)",
        )?;
        for (mv_no, hash, next_move) in &positions {
            stmt.execute(duckdb::params![id, mv_no, hash, next_move])?;
        }
        Ok(())
    })?;

    reporter.done(format!("Game {} updated: {} half-move(s).", id, move_count));
    Ok(())
}

/// Extract the main-line SAN tokens from PGN movetext, skipping comments
/// (`{ ... }`), variations (`( ... )`, nested), move numbers, NAGs (`$n`) and
/// result tokens. Used to validate and index a game's main line while the full
/// movetext (variations included) is stored verbatim.
fn mainline_san_tokens(movetext: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut depth: i32 = 0; // parenthesis (variation) depth
    let mut in_brace = false; // inside a { } comment

    for ch in movetext.chars() {
        if in_brace {
            if ch == '}' {
                in_brace = false;
            }
            continue;
        }
        match ch {
            '{' => {
                if !cur.is_empty() { tokens.push(std::mem::take(&mut cur)); }
                in_brace = true;
            }
            '(' => {
                if !cur.is_empty() { tokens.push(std::mem::take(&mut cur)); }
                depth += 1;
            }
            ')' => {
                if !cur.is_empty() { tokens.push(std::mem::take(&mut cur)); }
                if depth > 0 { depth -= 1; }
            }
            c if c.is_whitespace() => {
                if !cur.is_empty() { tokens.push(std::mem::take(&mut cur)); }
            }
            _ => {
                if depth == 0 { cur.push(ch); }
            }
        }
    }
    if !cur.is_empty() { tokens.push(cur); }

    tokens
        .into_iter()
        .filter(|t| {
            if t.starts_with('$') { return false; } // NAG
            if matches!(t.as_str(), "1-0" | "0-1" | "1/2-1/2" | "*") { return false; } // result
            // move number like "12." or "12..." (only digits and dots)
            if t.chars().all(|c| c.is_ascii_digit() || c == '.') { return false; }
            true
        })
        .collect()
}

/// Return the tag-section of `pgn` — every leading line that starts with `[`
/// — joined back with newlines (no trailing blank line). Robust against
/// PGNs that lack the spec-required blank line between headers and movetext
/// (e.g. blobs written by an earlier buggy version of this code).
fn split_headers(pgn: &str) -> String {
    let mut out = String::new();
    for line in pgn.lines() {
        if line.starts_with('[') {
            out.push_str(line);
            out.push('\n');
        } else {
            break;
        }
    }
    out
}

#[derive(serde::Deserialize)]
struct TagJson {
    name: String,
    value: String,
}

/// Replace a game's PGN header tags. The `tags_json` is the full new tag
/// set; structured columns and the embedded `pgn` are updated in lockstep.
fn do_set_headers(
    conn: &duckdb::Connection,
    id: u32,
    tags_json: &str,
    reporter: &reporter::Reporter,
) -> Result<()> {
    let tags: Vec<TagJson> = serde_json::from_str(tags_json)
        .context("--tags must be a JSON array of {name, value} objects")?;

    let old_pgn: String = conn.query_row(
        "SELECT pgn FROM games WHERE id = ?",
        duckdb::params![id],
        |r| r.get(0),
    ).with_context(|| format!("game {} not found", id))?;

    let get = |n: &str| tags.iter().find(|t| t.name == n).map(|t| t.value.as_str());
    let nonempty = |s: &str| -> Option<String> {
        let t = s.trim();
        if t.is_empty() { None } else { Some(t.to_string()) }
    };
    let parse_elo = |s: Option<&str>| -> Option<i16> {
        s.and_then(|v| v.trim().parse::<i16>().ok())
    };

    let event  = get("Event").and_then(nonempty);
    let site   = get("Site").and_then(nonempty);
    // Normalise dates to ISO 8601 (dashes) — same convention as the importer's
    // visitor. PGN-spec dot dates would lex-sort incorrectly against ISO ones.
    let date   = get("Date").and_then(nonempty).map(|s| s.replace('.', "-"));
    let round  = get("Round").and_then(nonempty);
    let result = get("Result").and_then(nonempty);
    let eco    = get("ECO").and_then(nonempty);
    let white_elo = parse_elo(get("WhiteElo"));
    let black_elo = parse_elo(get("BlackElo"));

    let new_pgn = rebuild_pgn(&old_pgn, &tags);

    conn.execute(
        "UPDATE games SET event = ?, site = ?, date = ?, round = ?, result = ?, eco = ?,
            white_elo = ?, black_elo = ?, pgn = ? WHERE id = ?",
        duckdb::params![event, site, date, round, result, eco, white_elo, black_elo, new_pgn, id],
    )?;

    reporter.done(format!("Game {} headers updated.", id));
    Ok(())
}

/// Rebuild a PGN block: replace the tag section of `old_pgn` with the new
/// tag list, keep the body (movetext + result token) intact.
fn rebuild_pgn(old_pgn: &str, tags: &[TagJson]) -> String {
    // Body starts after the first blank line. If there is no blank line
    // (header-only block, e.g. from-scratch with `*` body) the whole input
    // is treated as headers; we'll regenerate a fresh `*` body.
    let body = match old_pgn.find("\n\n") {
        Some(i) => old_pgn[i + 2..].trim_end_matches(['\r', '\n']).to_string(),
        None => match old_pgn.find("\r\n\r\n") {
            Some(i) => old_pgn[i + 4..].trim_end_matches(['\r', '\n']).to_string(),
            None => "*".to_string(),
        },
    };

    let mut out = String::new();
    for t in tags {
        let escaped = t.value.replace('\\', r"\\").replace('"', "\\\"");
        out.push_str(&format!("[{} \"{}\"]\n", t.name, escaped));
    }
    out.push('\n');
    out.push_str(&body);
    out.push('\n');
    out
}

fn do_set_fide_id(conn: &duckdb::Connection, player_id: u32, fide_id: u32) -> Result<()> {
    if fide_id == 0 {
        anyhow::bail!("fide_id must be a positive integer");
    }
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM players WHERE id = ?",
        duckdb::params![player_id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        anyhow::bail!("player {} not found", player_id);
    }
    let conflict: Option<u32> = conn.query_row(
        "SELECT id FROM players WHERE fide_id = ? AND id <> ? LIMIT 1",
        duckdb::params![fide_id, player_id],
        |r| r.get(0),
    ).ok();
    if let Some(other) = conflict {
        anyhow::bail!("FIDE ID {} is already assigned to player {}; merge them instead", fide_id, other);
    }
    conn.execute(
        "UPDATE players SET fide_id = ?, name_normalised = FALSE WHERE id = ?",
        duckdb::params![fide_id, player_id],
    )?;
    println!("Player {} updated with FIDE ID {}.", player_id, fide_id);
    Ok(())
}

fn do_merge_players(conn: &duckdb::Connection, keep_id: u32, drop_id: u32, yes: bool) -> Result<()> {
    let keep: (String, Option<u32>, i64) = conn.query_row(
        "SELECT p.name, p.fide_id,
                (SELECT COUNT(*) FROM games g WHERE g.white_id = p.id OR g.black_id = p.id)
         FROM players p WHERE p.id = ?",
        duckdb::params![keep_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).with_context(|| format!("player {} not found", keep_id))?;
    let drop: (String, Option<u32>, i64) = conn.query_row(
        "SELECT p.name, p.fide_id,
                (SELECT COUNT(*) FROM games g WHERE g.white_id = p.id OR g.black_id = p.id)
         FROM players p WHERE p.id = ?",
        duckdb::params![drop_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).with_context(|| format!("player {} not found", drop_id))?;

    let fide_str = |f: Option<u32>| f.map(|v| v.to_string()).unwrap_or("-".into());
    println!("Keep: [{}] {}  FIDE: {}  games: {}", keep_id, keep.0, fide_str(keep.1), keep.2);
    println!("Drop: [{}] {}  FIDE: {}  games: {}", drop_id, drop.0, fide_str(drop.1), drop.2);
    println!("{} game(s) will be reassigned; player [{}] will be deleted.", drop.2, drop_id);

    if !yes {
        print!("Proceed? [y/N] ");
        use std::io::Write;
        std::io::stdout().flush()?;
        let mut input = String::new();
        std::io::stdin().read_line(&mut input)?;
        if input.trim().to_lowercase() != "y" {
            println!("Aborted.");
            return Ok(());
        }
    }

    conn.execute("UPDATE games SET white_id = ? WHERE white_id = ?", duckdb::params![keep_id, drop_id])?;
    conn.execute("UPDATE games SET black_id = ? WHERE black_id = ?", duckdb::params![keep_id, drop_id])?;
    conn.execute("DELETE FROM players WHERE id = ?", duckdb::params![drop_id])?;
    println!("Done. Player [{}] merged into [{}].", drop_id, keep_id);
    Ok(())
}

/// Expand a leading `~` / `~/…` to the user's home directory. Paths from the
/// GUI arrive as raw argv (no shell), so tilde expansion is our responsibility.
fn expand_home(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if s == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    }
    if let Some(rest) = s.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    path.to_path_buf()
}

/// Make a collection name safe to embed in a filename: spaces and any
/// non-alphanumeric character (besides `-`/`_`) collapse to `_`.
/// e.g. "My games" → "My_games".
fn sanitize_for_filename(name: &str) -> String {
    let mapped: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let trimmed = mapped.trim_matches('_');
    if trimmed.is_empty() { "collection".to_string() } else { trimmed.to_string() }
}

/// Export every non-deleted game in `collection` to a timestamped PGN file in
/// `dir` (created if missing). Filename: `YYYYMMDD-HHMMSS-<collection>.pgn`,
/// e.g. `20260603-084231-My_games.pgn`. Read-only over the database.
/// Build a `.pgn.zip` backup of `collection` at `out_path`: a single deflated
/// `.pgn` entry named `entry_name`, games oldest-first (undated first). Returns
/// the number of games written. Shared by the CLI/job `do_backup` and the
/// streamed-download endpoint (#121), so a hardened daemon can hand the backup
/// to the client instead of writing it into its own sandbox.
pub(crate) fn build_backup_zip(
    conn: &duckdb::Connection,
    collection: &str,
    entry_name: &str,
    out_path: &Path,
    mut on_progress: impl FnMut(u64, u64),
) -> Result<u64> {
    let collection_id: i32 = conn
        .query_row(
            "SELECT id FROM collections WHERE name = ?",
            duckdb::params![collection],
            |r| r.get(0),
        )
        .ok()
        .with_context(|| format!("collection {:?} not found", collection))?;

    // Undated games first, then oldest to newest. `date` is an ISO-8601
    // (dashed) VARCHAR, so a lexical sort is chronological; NULLS FIRST puts
    // games with no date at the top. `g.id` breaks ties for a deterministic
    // order. Skip soft-deleted games and any row missing its PGN blob.
    // A game on the Study board carries its study as tags of its own, which
    // an import takes back (study::adopt_tags).
    let mut stmt = conn.prepare(
        "SELECT g.pgn, s.added_at, s.analysed_at, s.training_date, s.trainer, s.done_at
         FROM games g
         JOIN game_collections gc ON gc.game_id = g.id
         LEFT JOIN game_study s ON s.game_id = g.id
         WHERE gc.collection_id = ? AND g.deleted_at IS NULL AND g.pgn IS NOT NULL
         ORDER BY g.date ASC NULLS FIRST, g.id",
    )?;
    let pgns: Vec<String> = stmt
        .query_map(duckdb::params![collection_id], |r| {
            let pgn: String = r.get(0)?;
            Ok(match r.get::<_, Option<String>>(1)? {
                Some(added_at) => study::with_tags(&pgn, &study::Study {
                    added_at,
                    analysed_at: r.get(2)?,
                    training_date: r.get(3)?,
                    trainer: r.get(4)?,
                    done_at: r.get(5)?,
                }),
                None => pgn,
            })
        })?
        .collect::<std::result::Result<_, _>>()?;

    if pgns.is_empty() {
        anyhow::bail!("collection {:?} has no games to back up", collection);
    }

    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("cannot create backup directory {}", parent.display()))?;
    }

    // A single deflated `.pgn` entry inside a `.pgn.zip`. PGN is text (~3-5×
    // smaller zipped), zip opens natively on every OS, and the entry round-trips
    // back through the importer's existing zip reader.
    let file = std::fs::File::create(out_path)
        .with_context(|| format!("cannot create {}", out_path.display()))?;
    let mut zip = zip::write::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(9));
    zip.start_file(entry_name, options)
        .with_context(|| format!("cannot start zip entry in {}", out_path.display()))?;

    // Stream each game straight into the zip entry (games separated by a blank
    // line, standard PGN) rather than building the whole file in memory first.
    use std::io::Write;
    let total = pgns.len() as u64;
    let step = (total / 100).max(1);
    for (i, pgn) in pgns.iter().enumerate() {
        zip.write_all(pgn.trim_end().as_bytes())
            .and_then(|()| zip.write_all(b"\n\n"))
            .with_context(|| format!("cannot write {}", out_path.display()))?;
        let done = i as u64 + 1;
        if done.is_multiple_of(step) || done == total {
            on_progress(done, total);
        }
    }
    zip.finish().with_context(|| format!("cannot finalize {}", out_path.display()))?;
    Ok(total)
}

/// What a backup of `collection` would hold, as a short signature: the same
/// while its games are, different once one is added, removed or edited — so
/// the client's daily backup can skip a day without changes. Order-free
/// (`bit_xor`), and only as stable as DuckDB's `hash`: a new DuckDB may change
/// it, which costs one backup more, never one less.
pub(crate) fn collection_signature(conn: &duckdb::Connection, collection: &str) -> Result<String> {
    let (n, h): (i64, Option<String>) = conn.query_row(
        "SELECT count(*), CAST(bit_xor(hash(g.id, g.pgn, s.added_at, s.analysed_at, s.training_date, s.trainer, s.done_at)) AS VARCHAR)
         FROM games g
         JOIN game_collections gc ON gc.game_id = g.id
         JOIN collections c ON c.id = gc.collection_id
         LEFT JOIN game_study s ON s.game_id = g.id
         WHERE c.name = ? AND g.deleted_at IS NULL AND g.pgn IS NOT NULL",
        duckdb::params![collection],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(format!("{n}:{}", h.unwrap_or_default()))
}

/// Default backup filename stem for a collection: `<stamp>-<collection>`.
pub(crate) fn backup_base_name(collection: &str) -> String {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    format!("{}-{}", stamp, sanitize_for_filename(collection))
}

fn do_backup(
    conn: &duckdb::Connection,
    collection: &str,
    dir: &Path,
    reporter: &reporter::Reporter,
) -> Result<()> {
    let dir = expand_home(dir);
    let base = backup_base_name(collection);
    let path = dir.join(format!("{base}.pgn.zip"));
    let entry_name = format!("{base}.pgn");
    let total = build_backup_zip(conn, collection, &entry_name, &path, |done, tot| {
        reporter.progress(done, tot, "");
    })?;
    reporter.done_with_path(
        format!("Backed up {} game(s) from {:?} to {}", total, collection, path.display()),
        path.display(),
    );
    Ok(())
}

/// Report how many games in collection `a` have a duplicate in collection `b`,
/// bucketed by date granularity (`month`/`year`/`none`). Uses the same
/// duplicate-matching predicate as `games dedup` (same white_id/black_id, equal
/// non-null date, result NOT DISTINCT, opening_line equal-or-prefix). Read-only.
///
/// `games.date` is an ISO `YYYY-MM-DD` VARCHAR, so buckets are taken with SUBSTR
/// (not `strftime`, which would choke on partial dates like `2025-??-??`).
fn do_sources_overlap(
    conn: &duckdb::Connection,
    a: &str,
    b: &str,
    by: &str,
    json: bool,
) -> Result<()> {
    // Bucket expression over the ISO date string; `none` collapses to one row.
    let bucket_expr = match by {
        "year" => "SUBSTR(a.date, 1, 4)",
        "none" => "'all'",
        _ => "SUBSTR(a.date, 1, 7)", // month
    };

    // Numerator: A-games that have at least one B-duplicate, per bucket.
    let overlap_sql = format!(
        "SELECT {bucket_expr} AS bucket, COUNT(DISTINCT a.id) AS overlap
         FROM games a
         JOIN game_collections gca ON gca.game_id = a.id
         JOIN collections ca ON ca.id = gca.collection_id AND ca.name = ?
         JOIN games b
           ON a.white_id = b.white_id AND a.black_id = b.black_id
          AND a.date IS NOT NULL AND a.date = b.date
          AND a.result IS NOT DISTINCT FROM b.result
          AND (a.opening_line = b.opening_line
               OR b.opening_line LIKE a.opening_line || ' %'
               OR a.opening_line LIKE b.opening_line || ' %')
         JOIN game_collections gcb ON gcb.game_id = b.id
         JOIN collections cb ON cb.id = gcb.collection_id AND cb.name = ?
         WHERE a.id <> b.id
         GROUP BY bucket ORDER BY bucket"
    );

    // Denominator: all dated A-games per bucket (so coverage is well-defined).
    let total_sql = format!(
        "SELECT {bucket_expr} AS bucket, COUNT(*) AS a_total
         FROM games a
         JOIN game_collections gca ON gca.game_id = a.id
         JOIN collections ca ON ca.id = gca.collection_id AND ca.name = ?
         WHERE a.date IS NOT NULL
         GROUP BY bucket ORDER BY bucket"
    );

    // (a_total, overlap) keyed by bucket; BTreeMap keeps buckets sorted.
    let mut buckets: std::collections::BTreeMap<String, (i64, i64)> =
        std::collections::BTreeMap::new();
    {
        let mut stmt = conn.prepare(&total_sql)?;
        let rows = stmt.query_map(duckdb::params![a], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?;
        for row in rows.flatten() {
            buckets.entry(row.0).or_insert((0, 0)).0 = row.1;
        }
    }
    {
        let mut stmt = conn.prepare(&overlap_sql)?;
        let rows = stmt.query_map(duckdb::params![a, b], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?;
        for row in rows.flatten() {
            buckets.entry(row.0).or_insert((0, 0)).1 = row.1;
        }
    }

    let coverage = |overlap: i64, total: i64| -> f64 {
        if total == 0 { 0.0 } else { overlap as f64 / total as f64 }
    };

    let mut sum_total = 0i64;
    let mut sum_overlap = 0i64;

    if json {
        for (bucket, (total, overlap)) in &buckets {
            sum_total += *total;
            sum_overlap += *overlap;
            let cov = (coverage(*overlap, *total) * 1000.0).round() / 1000.0;
            println!(
                "{}",
                serde_json::json!({
                    "bucket": bucket, "a_total": total, "overlap": overlap, "coverage": cov
                })
            );
        }
        let cov = (coverage(sum_overlap, sum_total) * 1000.0).round() / 1000.0;
        println!(
            "{}",
            serde_json::json!({
                "bucket": "TOTAL", "a_total": sum_total, "overlap": sum_overlap, "coverage": cov
            })
        );
    } else {
        println!("{:<10}  {:>8}  {:>8}  {:>9}", "bucket", "a_total", "overlap", "coverage%");
        for (bucket, (total, overlap)) in &buckets {
            sum_total += *total;
            sum_overlap += *overlap;
            println!(
                "{:<10}  {:>8}  {:>8}  {:>8.1}%",
                bucket, total, overlap, coverage(*overlap, *total) * 100.0
            );
        }
        println!(
            "{:<10}  {:>8}  {:>8}  {:>8.1}%",
            "TOTAL", sum_total, sum_overlap, coverage(sum_overlap, sum_total) * 100.0
        );
    }
    Ok(())
}

/// List a source's tracked items (`source_items` rows) with their publication
/// dates and download/import status. Read-only. `limit == 0` shows all rows
/// (oldest first); otherwise the most recent `limit` by publication date.
fn do_sources_items(
    conn: &duckdb::Connection,
    key: &str,
    limit: usize,
    json: bool,
) -> Result<()> {
    // Per-item imported-game count and game-date span (games.issue_id = source_items.id).
    // MIN/MAX over the ISO-formatted `date` VARCHAR is chronological.
    let base = "SELECT si.external_id, CAST(si.published_at AS VARCHAR), si.downloaded, si.imported,
                       si.filename, COUNT(g.id), MIN(g.date), MAX(g.date)
                FROM source_items si
                LEFT JOIN games g ON g.issue_id = si.id
                WHERE si.source_key = ?
                GROUP BY si.id, si.external_id, si.published_at, si.downloaded, si.imported, si.filename";
    // limit == 0 → all rows in listing order; otherwise the most recent `limit`
    // by published_at, reversed below so the display stays oldest→newest.
    let sql = if limit == 0 {
        format!("{base} ORDER BY si.published_at NULLS LAST, si.id")
    } else {
        format!("{base} ORDER BY si.published_at DESC NULLS LAST, si.id DESC LIMIT {limit}")
    };

    let mut stmt = conn.prepare(&sql)?;
    let mut rows: Vec<SourceItemRow> = stmt
        .query_map(duckdb::params![key], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<bool>>(2)?.unwrap_or(false),
                r.get::<_, Option<bool>>(3)?.unwrap_or(false),
                r.get::<_, Option<String>>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })?
        .filter_map(|r| r.ok())
        .collect();
    if limit != 0 {
        rows.reverse();
    }

    if json {
        for (external_id, published_at, downloaded, imported, filename, games, min_date, max_date) in &rows {
            println!(
                "{}",
                serde_json::json!({
                    "external_id": external_id,
                    "published_at": published_at,
                    "downloaded": downloaded,
                    "imported": imported,
                    "filename": filename,
                    "games": games,
                    "date_from": min_date,
                    "date_to": max_date,
                })
            );
        }
    } else {
        println!(
            "{:<12}  {:<11}  {:>10}  {:<11}  {:<11}  {:<3}  {:<3}  filename",
            "external_id", "published", "games", "date_from", "date_to", "dl", "imp"
        );
        for (external_id, published_at, downloaded, imported, filename, games, min_date, max_date) in &rows {
            println!(
                "{:<12}  {:<11}  {:>10}  {:<11}  {:<11}  {:<3}  {:<3}  {}",
                external_id.as_deref().unwrap_or("-"),
                published_at.as_deref().unwrap_or("-"),
                games,
                min_date.as_deref().unwrap_or("-"),
                max_date.as_deref().unwrap_or("-"),
                if *downloaded { "yes" } else { "no" },
                if *imported { "yes" } else { "no" },
                filename.as_deref().unwrap_or("-"),
            );
        }
    }
    Ok(())
}

/// Report FIDE-ID coverage for `collection` (or the whole DB): the fraction of
/// games with both / one / neither player FIDE-identified, plus distinct-player
/// coverage. FIDE ID is the reliable cross-source join key, so low coverage
/// means `games dedup` and name-normalisation degrade to fuzzy name matching.
/// Read-only. `games.date` is a VARCHAR, so year buckets use SUBSTR.
fn do_sources_fide_coverage(
    conn: &duckdb::Connection,
    collection: Option<&str>,
    by: &str,
    json: bool,
) -> Result<()> {
    let bucket_expr = if by == "year" { "SUBSTR(g.date, 1, 4)" } else { "'all'" };
    // Optional collection scope, reused verbatim in both queries.
    let col_pred = if collection.is_some() {
        "WHERE g.id IN (SELECT gc.game_id FROM game_collections gc
                        JOIN collections c ON c.id = gc.collection_id WHERE c.name = ?)"
    } else {
        ""
    };
    let cparam = collection.map(|c| c.to_string());

    // Game-level: both/neither counted directly; one = games - both - neither.
    let game_sql = format!(
        "SELECT {bucket_expr} AS bucket,
                COUNT(*) AS games,
                COUNT(*) FILTER (WHERE pw.fide_id IS NOT NULL AND pb.fide_id IS NOT NULL) AS both,
                COUNT(*) FILTER (WHERE pw.fide_id IS NULL AND pb.fide_id IS NULL) AS neither
         FROM games g
         JOIN players pw ON pw.id = g.white_id
         JOIN players pb ON pb.id = g.black_id
         {col_pred}
         GROUP BY bucket ORDER BY bucket"
    );
    // (bucket, games, both, neither)
    let mut rows: Vec<(String, i64, i64, i64)> = Vec::new();
    {
        let game_params: Vec<&dyn duckdb::ToSql> = match &cparam {
            Some(s) => vec![s],
            None => vec![],
        };
        let mut stmt = conn.prepare(&game_sql)?;
        let iter = stmt.query_map(game_params.as_slice(), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
        })?;
        for row in iter.flatten() {
            rows.push(row);
        }
    }

    // Player-level: distinct players appearing (as white or black) in scope.
    let player_sql = format!(
        "SELECT COUNT(*) AS players,
                COUNT(*) FILTER (WHERE p.fide_id IS NOT NULL) AS with_fide
         FROM players p WHERE p.id IN (
             SELECT g.white_id FROM games g {col_pred}
             UNION
             SELECT g.black_id FROM games g {col_pred})"
    );
    let player_params: Vec<&dyn duckdb::ToSql> = match &cparam {
        Some(s) => vec![s, s],
        None => vec![],
    };
    let (players, with_fide): (i64, i64) =
        conn.query_row(&player_sql, player_params.as_slice(), |r| Ok((r.get(0)?, r.get(1)?)))?;

    let scope = collection.unwrap_or("(all games)");
    let pct = |n: i64, d: i64| if d > 0 { 100.0 * n as f64 / d as f64 } else { 0.0 };

    if json {
        for (bucket, games, both, neither) in &rows {
            let one = games - both - neither;
            println!(
                "{}",
                serde_json::json!({
                    "scope": scope, "bucket": bucket, "games": games,
                    "both_fide": both, "one_fide": one, "no_fide": neither,
                    "both_pct": (pct(*both, *games) * 10.0).round() / 10.0
                })
            );
        }
        println!(
            "{}",
            serde_json::json!({
                "scope": scope, "bucket": "PLAYERS", "players": players,
                "players_with_fide": with_fide,
                "players_with_fide_pct": (pct(with_fide, players) * 10.0).round() / 10.0
            })
        );
    } else {
        println!("FIDE-ID coverage — scope: {scope}");
        println!("{:<8}  {:>12}  {:>8}  {:>8}  {:>8}", "bucket", "games", "both%", "one%", "none%");
        let (mut tg, mut tb, mut tn) = (0i64, 0i64, 0i64);
        for (bucket, games, both, neither) in &rows {
            let one = games - both - neither;
            tg += games; tb += both; tn += neither;
            println!(
                "{:<8}  {:>12}  {:>7.1}%  {:>7.1}%  {:>7.1}%",
                bucket, games, pct(*both, *games), pct(one, *games), pct(*neither, *games)
            );
        }
        if rows.len() > 1 {
            let to = tg - tb - tn;
            println!(
                "{:<8}  {:>12}  {:>7.1}%  {:>7.1}%  {:>7.1}%",
                "TOTAL", tg, pct(tb, tg), pct(to, tg), pct(tn, tg)
            );
        }
        println!(
            "players: {} distinct, {} with FIDE id ({:.1}%)",
            players, with_fide, pct(with_fide, players)
        );
    }
    Ok(())
}

/// Map a CLI command to the daemon job that performs it, or `None` if the
/// command isn't a long-running job (those aren't proxyable yet — Phase B). The
/// param keys match what `jobs::run_job` reads server-side. Some advanced flags
/// (e.g. `--max-position-depth`) have no job param because the server hardcodes
/// them; `warn_dropped_flags` notes when a non-default value is given.
fn job_spec_for(command: &Commands) -> Option<proxy::JobSpec> {
    use serde_json::json;
    let (job_type, params) = match command {
        Commands::Download { from, to, dir } => (
            "download",
            json!({ "from": from, "to": to, "dir": dir.to_string_lossy() }),
        ),
        Commands::Import { dir, fast, skip_dedup, .. } => (
            "import",
            json!({ "dir": dir.to_string_lossy(), "fast": fast, "skip_dedup": skip_dedup }),
        ),
        Commands::ImportPgn { path, collection, private, on_duplicate, fast, .. } => (
            "import_pgn",
            json!({
                "path": path.to_string_lossy(), "collection": collection,
                "on_duplicate": on_duplicate, "fast": fast, "private": private,
            }),
        ),
        Commands::IndexPositions { rebuild, safe, .. } => (
            "index_positions",
            json!({ "rebuild": rebuild, "fast": !safe }),
        ),
        Commands::Games { subcommand: GameCommands::Dedup { dry_run } } => (
            "dedup_games",
            json!({ "dry_run": dry_run }),
        ),
        Commands::Games { subcommand: GameCommands::Cleanup { non_standard, dry_run } } => (
            "cleanup",
            json!({ "non_standard": non_standard, "dry_run": dry_run }),
        ),
        Commands::Players {
            subcommand: PlayersCommands::Normalise { dry_run },
        } => (
            "normalise",
            json!({ "dry_run": dry_run }),
        ),
        Commands::Players {
            subcommand: PlayersCommands::ResolveFide { dry_run, no_service, .. },
        } => (
            "resolve_fide",
            json!({ "dry_run": dry_run, "no_service": no_service }),
        ),
        Commands::Players { subcommand: PlayersCommands::ExportResolutions { path } } => (
            "resolve_export",
            json!({ "path": path.to_string_lossy() }),
        ),
        Commands::Players { subcommand: PlayersCommands::ImportResolutions { path } } => (
            "resolve_import",
            json!({ "path": path.to_string_lossy() }),
        ),
        Commands::Players { subcommand: PlayersCommands::Dedup { dry_run } } => (
            "dedup_players",
            json!({ "dry_run": dry_run }),
        ),
        Commands::Players { subcommand: PlayersCommands::Import { path } } => (
            "players_import",
            json!({ "path": path.to_string_lossy() }),
        ),
        Commands::Players { subcommand: PlayersCommands::Export { path } } => (
            "players_export",
            json!({ "path": path.to_string_lossy() }),
        ),
        Commands::Backup { collection, dir } => (
            "backup",
            json!({ "collection": collection, "dir": dir.to_string_lossy() }),
        ),
        Commands::Fide { subcommand: FideCommands::Refresh { file, url } } => (
            "fide_refresh",
            json!({ "file": file.as_ref().map(|f| f.to_string_lossy().into_owned()), "url": url, "trigger": "cli" }),
        ),
        Commands::Sources { subcommand: SourcesCommands::Sync { key, fast, max_position_depth, skip_dedup } } => (
            "sources_sync",
            json!({ "source": key, "fast": fast, "max_position_depth": max_position_depth, "skip_dedup": skip_dedup }),
        ),
        Commands::Sources { subcommand: SourcesCommands::Enable { key } } => (
            "sources_set_enabled",
            json!({ "source": key, "enabled": true }),
        ),
        Commands::Sources { subcommand: SourcesCommands::Disable { key } } => (
            "sources_set_enabled",
            json!({ "source": key, "enabled": false }),
        ),
        Commands::Sources { subcommand: SourcesCommands::Window { key, from, to, exclude_undated } } => (
            "sources_set_window",
            json!({ "source": key, "from": from, "to": to, "exclude_undated": exclude_undated }),
        ),
        _ => return None,
    };
    Some(proxy::JobSpec { job_type: job_type.to_string(), params })
}

/// Warn (on stderr) when a non-default value is supplied for a flag the daemon
/// can't honour over the proxy because the job hardcodes it. Only fires for
/// non-default values, so the common case is silent.
fn warn_dropped_flags(command: &Commands) {
    let warn = |flag: &str| {
        eprintln!("note: --{flag} is ignored when proxying to the daemon (it uses its built-in default)");
    };
    match command {
        Commands::Import { max_position_depth, reindex_threshold, .. } => {
            if *max_position_depth != 40 { warn("max-position-depth"); }
            if *reindex_threshold != 10 { warn("reindex-threshold"); }
        }
        Commands::ImportPgn { max_position_depth, reindex_threshold, skip_dedup, .. } => {
            if *max_position_depth != 40 { warn("max-position-depth"); }
            if *reindex_threshold != 10 { warn("reindex-threshold"); }
            if *skip_dedup { warn("skip-dedup"); }
        }
        Commands::IndexPositions { max_position_depth, .. } if *max_position_depth != 40 => {
            warn("max-position-depth");
        }
        _ => {}
    }
}

/// `chess-db reset`: delete the database (and, with `--caches`, downloaded source
/// archives) so the next start is a clean slate. Refuses while a daemon holds the
/// database, since a wipe would just be undone on its next write.
async fn run_reset(cli: &Cli, caches: bool, yes: bool) -> Result<()> {
    let force_local = cli.local
        || std::env::var("LPDO_LOCAL").map(|v| v == "1" || v == "true").unwrap_or(false);
    if !force_local {
        let port = cli
            .port
            .or_else(|| std::env::var("LPDO_PORT").ok().and_then(|v| v.parse().ok()))
            .unwrap_or(7777);
        if let Some(d) = proxy::detect_daemon(port).await {
            bail!(
                "lpdo-server (v{}) is running and owns the database — a reset now would be \
                 undone on its next write. Stop it first (e.g. `sudo systemctl stop lpdo-server`), \
                 then re-run `chess-db reset`.",
                d.version
            );
        }
    }

    let root = data_root();
    if !yes {
        eprintln!("This will permanently delete:");
        eprintln!("  - the database {} (+ its WAL and any safety snapshot)", cli.db.display());
        if caches {
            eprintln!("  - all downloaded source archives under {}", root.display());
        }
        eprint!("Continue? [y/N] ");
        use std::io::Write;
        std::io::stderr().flush().ok();
        let mut line = String::new();
        std::io::stdin().read_line(&mut line)?;
        if !matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
            println!("Aborted — nothing deleted.");
            return Ok(());
        }
    }

    jobs::delete_db_files(&cli.db);
    if caches {
        // Remove the whole data root (per-source download dirs, TWIC zips, …).
        // Best-effort — a missing dir is fine.
        let _ = std::fs::remove_dir_all(&root);
    }
    println!("Database reset. A fresh, empty database is created on the next start.");
    Ok(())
}

/// Proxy a quick "mutation" command to the daemon's existing endpoints (the same
/// ones the GUI uses — no CLI-specific API). Returns `Some(result)` when the
/// command is a proxyable mutation (handled here), or `None` when it isn't (the
/// caller then reports it as not-yet-proxyable). Read/query commands and the few
/// admin-only commands (players dedup / update-game-counts / apply-corrections)
/// return `None`.
async fn try_proxy_mutation(command: &Commands, port: u16) -> Option<Result<()>> {
    use proxy::{run_mutation, MutationSpec};
    use serde_json::json;

    // POSTs whose body comes straight from the args.
    let simple = match command {
        Commands::Games { subcommand: GameCommands::SoftDelete { id } } => {
            Some(MutationSpec::post(format!("/games/{id}/soft-delete")))
        }
        Commands::Games { subcommand: GameCommands::Restore { id } } => {
            Some(MutationSpec::post(format!("/games/{id}/restore")))
        }
        Commands::Games { subcommand: GameCommands::SetVisibility { id, visibility } } => {
            Some(MutationSpec::post(format!("/games/{id}/visibility")).body(json!({ "visibility": visibility })))
        }
        Commands::Games { subcommand: GameCommands::AddCollection { id, name } } => {
            Some(MutationSpec::post(format!("/games/{id}/collections")).body(json!({ "name": name })))
        }
        Commands::Games { subcommand: GameCommands::RemoveCollection { id, name } } => {
            Some(MutationSpec::post(format!("/games/{id}/collections/remove")).body(json!({ "name": name })))
        }
        Commands::Players { subcommand: PlayersCommands::SetFideId { player_id, fide_id } } => {
            Some(MutationSpec::post(format!("/players/{player_id}/fide-id")).body(json!({ "fide_id": fide_id })))
        }
        _ => None,
    };
    if let Some(spec) = simple {
        return Some(run_mutation(port, spec).await);
    }

    // Commands needing input processing or multi-step handling.
    match command {
        Commands::Games { subcommand: GameCommands::SetMoves { id, moves, moves_stdin } } => {
            let movetext = if *moves_stdin {
                match read_stdin_to_string() {
                    Ok(s) => s,
                    Err(e) => return Some(Err(e)),
                }
            } else {
                moves.clone()
            };
            Some(run_mutation(port, MutationSpec::post(format!("/games/{id}/moves")).body(json!({ "moves": movetext }))).await)
        }
        Commands::Games { subcommand: GameCommands::SetHeaders { id, tags } } => {
            match serde_json::from_str::<serde_json::Value>(tags) {
                Ok(parsed) => Some(
                    run_mutation(port, MutationSpec::post(format!("/games/{id}/headers")).body(json!({ "tags": parsed }))).await,
                ),
                Err(e) => Some(Err(anyhow::anyhow!("--tags must be a JSON array: {e}"))),
            }
        }
        Commands::Games { subcommand: GameCommands::Delete { ids, yes_all } } => {
            Some(proxy::run_delete(port, ids, *yes_all).await)
        }
        Commands::Games { subcommand: GameCommands::Purge { dry_run } } => {
            Some(proxy::run_purge(port, *dry_run).await)
        }
        Commands::Players { subcommand: PlayersCommands::Merge { keep_id, drop_id, yes } } => {
            Some(proxy::run_merge(port, *keep_id, *drop_id, *yes).await)
        }
        Commands::Players { subcommand: PlayersCommands::MergeByName { keep_name, drop_name, yes } } => {
            Some(proxy::run_merge_by_name(port, keep_name, drop_name, *yes).await)
        }
        _ => None,
    }
}

fn read_stdin_to_string() -> Result<String> {
    use std::io::Read;
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s).context("reading movetext from stdin")?;
    Ok(s)
}

/// Proxy a read/query command to the daemon's existing GET endpoints, rendering
/// the results CLI-side. `Some(result)` if handled, `None` if not a read we can
/// proxy (e.g. `search games --moves-stats`, which has no plain `/games` form).
async fn try_proxy_read(command: &Commands, port: u16) -> Option<Result<()>> {
    match command {
        Commands::Status => Some(proxy::run_status(port).await),
        Commands::Sources { subcommand: SourcesCommands::List } => {
            Some(proxy::run_sources(port).await)
        }
        Commands::Games { subcommand: GameCommands::Show { ids } } => {
            Some(proxy::run_show(port, ids).await)
        }
        Commands::Search { subcommand: SearchCommands::Players { name, fide_id, exact, id_only } } => {
            Some(proxy::run_search_players(port, name, *fide_id, *exact, *id_only).await)
        }
        Commands::Search {
            subcommand:
                SearchCommands::Games {
                    name, fide_id, white, black, white_fide_id, black_fide_id, event, eco,
                    first_moves, from, to, fen, collection, moves_stats, show_moves, limit, pgn, count,
                },
        } => {
            // moves-stats aggregates a position — it has no /games form, but the
            // daemon serves it at /position/moves, so proxy there (#213).
            if *moves_stats {
                let mut q: Vec<(&str, String)> = Vec::new();
                if let Some(v) = name { q.push(("name", v.clone())); }
                if let Some(v) = fide_id { q.push(("fide_id", v.to_string())); }
                if let Some(v) = white { q.push(("white", v.clone())); }
                if let Some(v) = black { q.push(("black", v.clone())); }
                if let Some(v) = white_fide_id { q.push(("white_fide_id", v.to_string())); }
                if let Some(v) = black_fide_id { q.push(("black_fide_id", v.to_string())); }
                if let Some(v) = first_moves { q.push(("first_moves", v.clone())); }
                if let Some(v) = fen { q.push(("fen", v.clone())); }
                if let Some(v) = from { q.push(("from", v.clone())); }
                if let Some(v) = to { q.push(("to", v.clone())); }
                return Some(proxy::run_position_moves(port, q, fen.clone(), first_moves.clone()).await);
            }
            let mut q: Vec<(&str, String)> = Vec::new();
            if let Some(v) = name { q.push(("name", v.clone())); }
            if let Some(v) = fide_id { q.push(("fide_id", v.to_string())); }
            if let Some(v) = white { q.push(("white", v.clone())); }
            if let Some(v) = black { q.push(("black", v.clone())); }
            if let Some(v) = white_fide_id { q.push(("white_fide_id", v.to_string())); }
            if let Some(v) = black_fide_id { q.push(("black_fide_id", v.to_string())); }
            if let Some(v) = event { q.push(("event", v.clone())); }
            if let Some(v) = eco { q.push(("eco", v.clone())); }
            if let Some(v) = first_moves { q.push(("first_moves", v.clone())); }
            if let Some(v) = from { q.push(("from", v.clone())); }
            if let Some(v) = to { q.push(("to", v.clone())); }
            if let Some(v) = fen { q.push(("fen", v.clone())); }
            if let Some(v) = collection { q.push(("collection", v.clone())); }
            q.push(("limit", limit.to_string()));
            if *pgn { q.push(("pgn", "true".to_string())); }
            if *count { q.push(("count", "true".to_string())); }
            Some(proxy::run_search_games(port, q, *show_moves).await)
        }
        _ => None,
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let mut cli = Cli::parse();
    // `--system` targets the server's system-service database directly (#214).
    if cli.system {
        cli.db = system_db_path();
    }
    let reporter = reporter::Reporter::new(cli.json);

    // `service` manages the systemd unit and must NOT open the database (the
    // running daemon may hold it). Handle it before any DB access.
    if let Commands::Service { subcommand } = &cli.command {
        return service::run(subcommand);
    }

    // `reset` deletes the database files and likewise must not open the DB — and
    // must refuse while a daemon holds it (else the wipe is undone on next write).
    if let Commands::Reset { caches, yes } = cli.command {
        return run_reset(&cli, caches, yes).await;
    }

    // Ensure DB directory exists
    if let Some(parent) = cli.db.parent() {
        std::fs::create_dir_all(parent)?;
    }

    // `serve --fresh`: wipe the database before opening so the daemon boots on an
    // empty schema. A fresh wipe makes any leftover safety snapshot moot.
    if matches!(cli.command, Commands::Serve { fresh: true, .. }) {
        eprintln!("--fresh: wiping the database at {} before serving.", cli.db.display());
        jobs::delete_db_files(&cli.db);
    } else if matches!(cli.command, Commands::Serve { .. }) {
        // The server owns the database, so it is also the only safe place to restore
        // a pre-rebuild safety snapshot if a previous rebuild crashed mid-write.
        // Done before opening the DB; only for `serve` to avoid touching files a
        // running server may hold open.
        jobs::restore_snapshot_if_present(&cli.db)?;
    }

    // Resolve the serve bind address and (for a network bind) the access token
    // BEFORE the database open below: opening a multi-GB DuckDB takes seconds,
    // and `systemctl restart && cat access-token` from the setup docs raced it —
    // the file only appeared "a few moments later" (#247 test finding). Writing
    // it here makes the token available the instant the process starts.
    let serve_net: Option<(String, Option<String>)> = if let Commands::Serve { port, bind, .. } = &cli.command {
        let bind = bind
            .clone()
            .or_else(|| std::env::var("LPDO_BIND").ok().filter(|v| !v.is_empty()))
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let addr = format!("{bind}:{port}");
        // A token always: on this machine alone it guards the requests a
        // proxy forwards (Tailscale Serve, for the phone trainer), which reach
        // the server from 127.0.0.1 but come from elsewhere.
        let t = auth::load_or_create(&cli.db)?;
        if !auth::is_loopback_bind(&addr) {
            eprintln!(
                "Listening beyond this machine ({addr}); clients must supply the access token from {}.\n\
                 There is no TLS — use this on a trusted local network only, never exposed to the internet.",
                auth::token_path(&cli.db).display()
            );
        }
        let token = Some(t);
        Some((addr, token))
    } else {
        None
    };

    // ── CLI → daemon proxy ────────────────────────────────────────────────────
    // The lpdo-server daemon owns the database (single-writer lock), so when it's
    // running we forward long-running "job" commands to it over HTTP rather than
    // open the file here. `serve` itself must always open directly.
    if !matches!(cli.command, Commands::Serve { .. }) {
        // Point the proxy at a remote daemon when asked (#247). A remote host
        // implies --remote: there is no local database to fall back to, and
        // silently operating on a local one instead would be a nasty surprise.
        let remote_host = cli
            .host
            .clone()
            .or_else(|| std::env::var("LPDO_HOST").ok().filter(|v| !v.is_empty()));
        let token = cli
            .token
            .clone()
            .or_else(|| std::env::var("LPDO_TOKEN").ok().filter(|v| !v.is_empty()));
        let targets_remote_host = remote_host.is_some();
        if let Some(h) = remote_host {
            if cli.local {
                bail!("--host and --local are mutually exclusive: a remote server can only be reached over HTTP");
            }
            proxy::configure(h, token);
        }

        let force_local = !targets_remote_host
            && (cli.local
                || std::env::var("LPDO_LOCAL").map(|v| v == "1" || v == "true").unwrap_or(false));
        let port = cli
            .port
            .or_else(|| std::env::var("LPDO_PORT").ok().and_then(|v| v.parse().ok()))
            .unwrap_or(7777);

        if !force_local {
            if let Some(daemon) = proxy::detect_daemon(port).await {
                // /status is open, so reaching the daemon proves nothing about
                // the token — check it once here rather than letting every
                // later call fail while parsing a 401 body as JSON.
                if targets_remote_host && !proxy::token_accepted(port).await {
                    bail!(
                        "the server at {}:{port} rejected the access token — pass --token \
                         (or set $LPDO_TOKEN) with the value from its `access-token` file",
                        proxy::configured_host()
                    );
                }
                // Surface a CLI/daemon version mismatch — a common gotcha when a
                // stale `chess-db` on PATH talks to a freshly-built daemon.
                if daemon.version != env!("CARGO_PKG_VERSION") {
                    eprintln!(
                        "note: this CLI is v{} but the daemon is v{} (API v{}) — they may disagree on behaviour",
                        env!("CARGO_PKG_VERSION"), daemon.version, daemon.api_version,
                    );
                }
                // Phase A: long-running job commands (streamed).
                if let Some(spec) = job_spec_for(&cli.command) {
                    warn_dropped_flags(&cli.command);
                    return proxy::run_job_proxied(port, spec, cli.json).await;
                }
                // Phase B: quick mutations (one-shot HTTP against existing endpoints).
                if let Some(result) = try_proxy_mutation(&cli.command, port).await {
                    return result;
                }
                // Phase B: read/query commands (GET, rendered CLI-side).
                if let Some(result) = try_proxy_read(&cli.command, port).await {
                    return result;
                }
                // A few admin-only commands (players dedup / update-game-counts /
                // apply-corrections) and `search games --moves-stats` aren't proxyable.
                bail!(
                    "the lpdo-server daemon is running and holds the database lock, so \
                     this command can't run directly, and it isn't proxyable yet. Stop the \
                     daemon (systemctl --user stop lpdo-server) and retry, or pass --local."
                );
            } else if cli.remote || targets_remote_host {
                // An explicit --host must never silently fall back to THIS
                // machine's database — that would quietly operate on the wrong
                // data. Same for --remote.
                bail!(
                    "no lpdo-server daemon reachable on {}:{port}{}",
                    proxy::configured_host(),
                    if targets_remote_host {
                        " — check the address, that the server was started with --bind, and that its firewall allows the port"
                    } else {
                        ""
                    }
                );
            }
            // No daemon and not --remote → fall through to direct database access.
        }

        // Running locally (no daemon reachable, or --local): if we're about to
        // read the default, likely-empty local DB while a stopped system server
        // holds the real data, point the user at it (#214).
        maybe_hint_system_db(&cli);
    }

    let spinner = reporter.spinner();
    spinner.set_message("Opening database...");
    if !cli.json { spinner.tick(); }

    // Open + initialise. If this fails while a first-run setup sentinel is present,
    // the database is a disposable, mid-initial-load file that an interrupted
    // `--fast` import left unopenable — discard it and recreate an empty one so the
    // daemon boots cleanly instead of crash-looping (#40 C4). The sentinel gate
    // means a populated database is never auto-deleted.
    let conn = match db::open(&cli.db).and_then(|c| { db::schema::init(&c)?; Ok(c) }) {
        Ok(c) => c,
        Err(e) if jobs::setup_sentinel_present(&cli.db) => {
            eprintln!(
                "Initial setup was interrupted and left the database unusable ({e:#}). \
                 Discarding it and starting fresh — re-run setup from the app."
            );
            jobs::delete_db_files(&cli.db);
            let c = db::open(&cli.db)?;
            db::schema::init(&c)?;
            c
        }
        Err(e) => return Err(e),
    };

    spinner.finish_and_clear();

    match cli.command {
        Commands::Download { from, to, dir } => {
            // Expand a leading `~` — the GUI passes "~/.chess-db/twic" and the
            // process has no shell to expand it, so a literal "~" directory
            // would otherwise be created (and already-downloaded issues, which
            // live under the real home dir, would never be recognised).
            let dir = expand_home(&dir);
            std::fs::create_dir_all(&dir)?;
            let src = sources::get("twic").expect("twic is in the catalog");
            sources::download_feed(&conn, src, Some(from), to, &dir, &reporter).await?;
        }
        Commands::Import { max_position_depth, dir, reindex_threshold, fast, skip_dedup } => {
            let dir = expand_home(&dir);
            let depth = if max_position_depth == 0 { None } else { Some(max_position_depth as i16) };
            let src = sources::get("twic").expect("twic is in the catalog");
            importer::import(&conn, &dir, src.key, src.collection, depth, reindex_threshold, fast, skip_dedup, &reporter)?;
        }
        Commands::ImportPgn {
            path, collection, private, on_duplicate,
            max_position_depth, reindex_threshold, fast, skip_dedup,
        } => {
            let path = expand_home(&path);
            let depth = if max_position_depth == 0 { None } else { Some(max_position_depth as i16) };
            let visibility = if private { "private".to_string() } else { "public".to_string() };
            let spec = importer::ImportSpec { collection, visibility, on_duplicate, platform: None };
            importer::import_pgn(&conn, &path, depth, reindex_threshold, fast, skip_dedup, &spec, &reporter)?;
        }
        Commands::IndexPositions { max_position_depth, rebuild, safe } => {
            let depth = if max_position_depth == 0 {
                None
            } else {
                Some(max_position_depth as i16)
            };
            // Fast by default, snapshot-guarded (#139); --safe forces the slow
            // transactional path. Same guard the daemon uses, so --local is safe too.
            jobs::run_index_positions_guarded(&conn, &cli.db, depth, rebuild, !safe, &reporter)?;
        }
        Commands::Games { subcommand } => match subcommand {
            GameCommands::Dedup { dry_run } => {
                // A manual dedup is a full re-check (re-examines already-vetted
                // pairs), so it cleans duplicates an earlier incremental pass
                // missed — e.g. the same game from TWIC and a Lichess broadcast.
                dedup::dedup_games(&conn, dry_run, true, &reporter)?;
            }
            GameCommands::Cleanup { non_standard, dry_run } => {
                dedup::cleanup_nonstandard(&conn, non_standard, dry_run, &reporter)?;
            }
            GameCommands::Show { ids } => {
                for id in ids {
                    search::game_by_id(&conn, id)?;
                    println!();
                }
            }
            GameCommands::Delete { ids, yes_all } => {
                // Look up all games first; bail if any ID is not found
                let mut games: Vec<GameDeleteRow> = Vec::new();
                for id in &ids {
                    let row = conn.query_row(
                        "SELECT g.id, pw.name, pb.name, g.date, g.event
                         FROM games g
                         JOIN players pw ON g.white_id = pw.id
                         JOIN players pb ON g.black_id = pb.id
                         WHERE g.id = ?",
                        duckdb::params![id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    ).with_context(|| format!("game {} not found", id))?;
                    games.push(row);
                }

                for (id, white, black, date, event) in &games {
                    println!(
                        "[{}] {} vs {}  {}  {}",
                        id, white, black,
                        date.as_deref().unwrap_or("?"),
                        event.as_deref().unwrap_or("?"),
                    );
                }

                if !yes_all {
                    print!("\nDelete {} game(s)? [y/N] ", games.len());
                    use std::io::Write;
                    std::io::stdout().flush()?;
                    let mut input = String::new();
                    std::io::stdin().read_line(&mut input)?;
                    if input.trim().to_lowercase() != "y" {
                        println!("Aborted.");
                        return Ok(());
                    }
                }

                for (id, ..) in &games {
                    dedup::hard_delete_game(&conn, *id)?;
                }
                println!("{} game(s) deleted.", games.len());
            }
            GameCommands::SetMoves { id, moves, moves_stdin } => {
                let movetext = if moves_stdin {
                    use std::io::Read;
                    let mut buf = String::new();
                    std::io::stdin().read_to_string(&mut buf)?;
                    buf
                } else {
                    moves
                };
                do_set_moves(&conn, id, &movetext, &reporter)?;
            }
            GameCommands::SetHeaders { id, tags } => {
                do_set_headers(&conn, id, &tags, &reporter)?;
            }
            GameCommands::AddCollection { id, name } => {
                let trimmed = name.trim();
                if trimmed.is_empty() {
                    anyhow::bail!("collection name must not be empty");
                }
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM games WHERE id = ?)",
                    duckdb::params![id], |r| r.get(0),
                ).unwrap_or(false);
                if !exists {
                    anyhow::bail!("game {} not found", id);
                }
                let collection_id = importer::upsert_collection(&conn, trimmed)?;
                let inserted = conn.execute(
                    "INSERT INTO game_collections (game_id, collection_id) VALUES (?, ?)
                     ON CONFLICT (game_id, collection_id) DO NOTHING",
                    duckdb::params![id, collection_id],
                )?;
                if inserted == 0 {
                    reporter.done(format!("Game {} is already in collection {:?}.", id, trimmed));
                } else {
                    reporter.done(format!("Game {} added to collection {:?}.", id, trimmed));
                }
            }
            GameCommands::RemoveCollection { id, name } => {
                let trimmed = name.trim();
                let collection_id: Option<i32> = conn.query_row(
                    "SELECT id FROM collections WHERE name = ?",
                    duckdb::params![trimmed], |r| r.get(0),
                ).ok();
                match collection_id {
                    None => {
                        reporter.done(format!("Collection {:?} does not exist.", trimmed));
                    }
                    Some(cid) => {
                        let removed = conn.execute(
                            "DELETE FROM game_collections WHERE game_id = ? AND collection_id = ?",
                            duckdb::params![id, cid],
                        )?;
                        if removed == 0 {
                            reporter.done(format!("Game {} was not in collection {:?}.", id, trimmed));
                        } else {
                            // If the collection has no remaining members, drop it entirely.
                            // The filter list refetches on every mutation, so an empty
                            // collection would otherwise stick around forever — this saves
                            // us from needing a separate "manage collections" UI.
                            let remaining: i64 = conn.query_row(
                                "SELECT COUNT(*) FROM game_collections WHERE collection_id = ?",
                                duckdb::params![cid], |r| r.get(0),
                            ).unwrap_or(0);
                            if remaining == 0 {
                                conn.execute(
                                    "DELETE FROM collections WHERE id = ?",
                                    duckdb::params![cid],
                                )?;
                                reporter.done(format!(
                                    "Game {} removed from collection {:?} — collection now empty, deleted.",
                                    id, trimmed
                                ));
                            } else {
                                reporter.done(format!("Game {} removed from collection {:?}.", id, trimmed));
                            }
                        }
                    }
                }
            }
            GameCommands::SetVisibility { id, visibility } => {
                let v = visibility.trim().to_lowercase();
                if v != "public" && v != "private" {
                    anyhow::bail!("visibility must be 'public' or 'private', got {:?}", visibility);
                }
                let current: Option<Option<String>> = conn.query_row(
                    "SELECT visibility FROM games WHERE id = ?",
                    duckdb::params![id],
                    |r| r.get(0),
                ).ok();
                let current = current.with_context(|| format!("game {} not found", id))?;
                if current.as_deref() == Some(v.as_str()) {
                    reporter.done(format!("Game {} is already {}.", id, v));
                } else {
                    conn.execute(
                        "UPDATE games SET visibility = ? WHERE id = ?",
                        duckdb::params![v, id],
                    )?;
                    reporter.done(format!("Game {} set to {}.", id, v));
                }
            }
            GameCommands::SoftDelete { id } => {
                let players: Option<(u32, u32, Option<String>)> = conn.query_row(
                    "SELECT white_id, black_id, CAST(deleted_at AS VARCHAR) FROM games WHERE id = ?",
                    duckdb::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                ).ok();
                let (white_id, black_id, already_deleted) = players
                    .with_context(|| format!("game {} not found", id))?;
                if already_deleted.is_some() {
                    reporter.done(format!("Game {} already soft-deleted.", id));
                } else {
                    conn.execute(
                        "UPDATE games SET deleted_at = CAST(NOW() AS TIMESTAMP) WHERE id = ?",
                        duckdb::params![id],
                    )?;
                    db::queries::recalculate_game_count_for(&conn, white_id)?;
                    if black_id != white_id {
                        db::queries::recalculate_game_count_for(&conn, black_id)?;
                    }
                    reporter.done(format!("Game {} soft-deleted.", id));
                }
            }
            GameCommands::Purge { dry_run } => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM games WHERE deleted_at IS NOT NULL",
                    [], |r| r.get(0),
                ).unwrap_or(0);
                if count == 0 {
                    reporter.done("No soft-deleted games to purge.");
                } else if dry_run {
                    reporter.done(format!("Would purge {} soft-deleted game(s) (dry run).", count));
                } else {
                    let spinner = reporter.spinner();
                    spinner.set_message(format!("Purging {} soft-deleted game(s)…", count));
                    if !cli.json { spinner.tick(); }
                    conn.execute_batch(
                        "DELETE FROM positions
                            WHERE game_id IN (SELECT id FROM games WHERE deleted_at IS NOT NULL);
                         DELETE FROM game_collections
                            WHERE game_id IN (SELECT id FROM games WHERE deleted_at IS NOT NULL);
                         DELETE FROM game_study
                            WHERE game_id IN (SELECT id FROM games WHERE deleted_at IS NOT NULL);
                         DELETE FROM games WHERE deleted_at IS NOT NULL;"
                    )?;
                    spinner.finish_and_clear();
                    reporter.done(format!("Purged {} soft-deleted game(s).", count));
                }
            }
            GameCommands::Restore { id } => {
                let players: Option<(u32, u32, Option<String>)> = conn.query_row(
                    "SELECT white_id, black_id, CAST(deleted_at AS VARCHAR) FROM games WHERE id = ?",
                    duckdb::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                ).ok();
                let (white_id, black_id, was_deleted) = players
                    .with_context(|| format!("game {} not found", id))?;
                if was_deleted.is_none() {
                    reporter.done(format!("Game {} is not deleted.", id));
                } else {
                    conn.execute(
                        "UPDATE games SET deleted_at = NULL WHERE id = ?",
                        duckdb::params![id],
                    )?;
                    db::queries::recalculate_game_count_for(&conn, white_id)?;
                    if black_id != white_id {
                        db::queries::recalculate_game_count_for(&conn, black_id)?;
                    }
                    reporter.done(format!("Game {} restored.", id));
                }
            }
        },
        Commands::Players { subcommand } => match subcommand {
            PlayersCommands::UpdateGameCounts => {
                println!("Recalculating game counts for all players…");
                db::queries::recalculate_game_counts(&conn)?;
                println!("Done.");
            }
            PlayersCommands::Dedup { dry_run } => {
                dedup::dedup_players(&conn, dry_run, &reporter)?;
            }
            PlayersCommands::Merge { keep_id, drop_id, yes } => {
                do_merge_players(&conn, keep_id, drop_id, yes)?;
            }
            PlayersCommands::MergeByName { keep_name, drop_name, yes } => {
                let keep_id = search::player_id_by_exact_name(&conn, &keep_name)?;
                let drop_id = search::player_id_by_exact_name(&conn, &drop_name)?;
                do_merge_players(&conn, keep_id, drop_id, yes)?;
            }
            PlayersCommands::ApplyCorrections { path, yes } => {
                let mut rdr = csv::Reader::from_path(&path)
                    .with_context(|| format!("cannot read {}", path.display()))?;
                let mut ok = 0usize;
                let mut skipped = 0usize;
                for result in rdr.records() {
                    let record = result?;
                    let keep_name = record.get(0).unwrap_or("").trim();
                    let drop_name = record.get(1).unwrap_or("").trim();
                    if keep_name.is_empty() || drop_name.is_empty() { continue; }
                    let keep_id = match search::player_id_by_exact_name(&conn, keep_name) {
                        Ok(id) => id,
                        Err(e) => { eprintln!("  skip: {}", e); skipped += 1; continue; }
                    };
                    let drop_id = match search::player_id_by_exact_name(&conn, drop_name) {
                        Ok(id) => id,
                        Err(e) => { eprintln!("  skip: {}", e); skipped += 1; continue; }
                    };
                    match do_merge_players(&conn, keep_id, drop_id, yes) {
                        Ok(()) => ok += 1,
                        Err(e) => { eprintln!("  error merging {} → {}: {}", drop_name, keep_name, e); skipped += 1; }
                    }
                }
                println!("Corrections applied: {} merged, {} skipped.", ok, skipped);
            }
            PlayersCommands::Export { path } => {
                players::export(&conn, &path)?;
            }
            PlayersCommands::Import { path } => {
                players::import(&conn, &path, &reporter)?;
            }
            PlayersCommands::SetFideId { player_id, fide_id } => {
                do_set_fide_id(&conn, player_id, fide_id)?;
            }
            PlayersCommands::Normalise { dry_run } => {
                let fide_count: i64 =
                    conn.query_row("SELECT COUNT(*) FROM fide_players", [], |r| r.get(0))?;
                if fide_count == 0 {
                    reporter.done(
                        "No FIDE list loaded — run `chess-db fide refresh` first; nothing to normalise.",
                    );
                } else {
                    fide::normalise_from_local(&conn, dry_run, &reporter)?;
                }
            }
            PlayersCommands::ResolveFide { dry_run, service_url, service_key, no_service } => {
                reverse::resolve_fide(&conn, dry_run, service_url, service_key, no_service, &reporter)?;
            }
            PlayersCommands::ExportResolutions { path } => {
                let n = reverse::export_resolutions(&conn, &path)?;
                println!("Exported {} resolution(s) to {}", n, path.display());
            }
            PlayersCommands::ImportResolutions { path } => {
                reverse::import_resolutions(&conn, &path, &reporter)?;
            }
        },
        Commands::Search { subcommand } => match subcommand {
            SearchCommands::Games {
                name,
                fide_id,
                white,
                black,
                white_fide_id,
                black_fide_id,
                event,
                eco,
                first_moves,
                from,
                to,
                fen,
                collection,
                moves_stats,
                show_moves,
                limit,
                pgn,
                count,
            } => {
                if fen.is_some() && first_moves.is_some() {
                    eprintln!("error: --fen and --first-moves are mutually exclusive");
                    std::process::exit(1);
                }
                if moves_stats {
                    search::position_moves(
                        &conn,
                        fen.as_deref(),
                        first_moves.as_deref(),
                        name.as_deref(),
                        fide_id,
                        white.as_deref(),
                        black.as_deref(),
                        white_fide_id,
                        black_fide_id,
                        from.as_deref(),
                        to.as_deref(),
                    )?;
                } else {
                    search::games(
                        &conn,
                        name.as_deref(),
                        fide_id,
                        white.as_deref(),
                        black.as_deref(),
                        white_fide_id,
                        black_fide_id,
                        event.as_deref(),
                        eco.as_deref(),
                        first_moves.as_deref(),
                        from.as_deref(),
                        to.as_deref(),
                        fen.as_deref(),
                        collection.as_deref(),
                        show_moves,
                        limit,
                        pgn,
                        count,
                    )?;
                }
            }
            SearchCommands::Players { name, fide_id, exact, id_only } => {
                search::players(&conn, &name, fide_id, exact, id_only)?;
            }
        },
        Commands::Backup { collection, dir } => {
            do_backup(&conn, &collection, &dir, &reporter)?;
        }
        Commands::Fide { subcommand } => match subcommand {
            FideCommands::Refresh { file, url } => {
                match file {
                    Some(f) => fide::load_from_file(&conn, &f, &reporter)?,
                    None => fide::download_and_load(
                        &conn,
                        url.as_deref().unwrap_or(fide::FIDE_LIST_URL),
                        &reporter,
                    )?,
                };
                // Stamp the monthly clock so the scheduled refresh defers (#162).
                fide::record_refresh(&conn)?;
            }
        },
        Commands::Status => {
            db::queries::status(&conn, &cli.db)?;
        }
        Commands::Sources { subcommand } => match subcommand {
            SourcesCommands::List => {
                for s in sources::list_status(&conn)? {
                    let kind = match s.kind {
                        sources::SourceKind::Feed => "feed",
                        sources::SourceKind::Bulk => "bulk",
                    };
                    let window = match (s.from_date.as_deref(), s.to_date.as_deref()) {
                        (None, None) => "all dates".to_string(),
                        (f, t) => format!("{}..{}", f.unwrap_or("…"), t.unwrap_or("now")),
                    };
                    println!(
                        "{:<10} {:<22} {:<5} {:<8} items={:<7} window={:<22} {}",
                        s.key,
                        s.name,
                        kind,
                        if s.enabled { "on" } else { "off" },
                        s.items,
                        window,
                        s.last_status.as_deref().unwrap_or(""),
                    );
                }
            }
            SourcesCommands::Enable { key } => {
                sources::set_enabled(&conn, &key, true)?;
                println!("Enabled source '{key}'.");
            }
            SourcesCommands::Disable { key } => {
                sources::set_enabled(&conn, &key, false)?;
                println!("Disabled source '{key}'.");
            }
            SourcesCommands::Sync { key, fast, max_position_depth, skip_dedup } => {
                let src = sources::get(&key)
                    .ok_or_else(|| anyhow::anyhow!("unknown source '{key}'"))?;
                let dir = source_dir(&key);
                std::fs::create_dir_all(&dir)?;
                let depth = if max_position_depth == 0 { None } else { Some(max_position_depth as i16) };
                sources::download_feed(&conn, src, None, None, &dir, &reporter).await?;
                importer::import(&conn, &dir, src.key, src.collection, depth, 10, fast, skip_dedup, &reporter)?;
                sources::record_run(&conn, src.key, "ok")?;
                println!("{} synced.", src.name);
            }
            SourcesCommands::Window { key, from, to, exclude_undated } => {
                sources::set_window(&conn, &key, from.as_deref(), to.as_deref(), exclude_undated)?;
                println!("Updated date window for '{key}'.");
            }
            SourcesCommands::Overlap { a, b, by } => {
                do_sources_overlap(&conn, &a, &b, &by, cli.json)?;
            }
            SourcesCommands::Items { key, limit } => {
                do_sources_items(&conn, &key, limit, cli.json)?;
            }
            SourcesCommands::FideCoverage { collection, by } => {
                do_sources_fide_coverage(&conn, collection.as_deref(), &by, cli.json)?;
            }
        },
        Commands::Serve { .. } => {
            // Bind + token were resolved (and the token file written) BEFORE the
            // slow database open — see `serve_net` above (#247: the token must
            // exist the moment the service starts, not seconds later).
            let (addr, token) = serve_net.expect("serve_net is Some for Commands::Serve");
            // The server owns the database read-write: it runs every mutation as
            // an in-process job and serves queries from a pool of cloned read
            // connections (DuckDB MVCC). No separate writer process exists, so
            // there is no read-only reopen.
            serve::run(conn, addr, token, cli.db.clone()).await?;
        }
        // Handled before the database is opened (see the early returns above).
        Commands::Service { .. } | Commands::Reset { .. } => unreachable!(),
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_paths_honor_lpdo_data_dir() {
        // Override set → everything is rooted at it.
        std::env::set_var("LPDO_DATA_DIR", "/var/lib/lpdo");
        assert_eq!(default_db_path(), PathBuf::from("/var/lib/lpdo/chess.db"));
        assert_eq!(default_dir(), PathBuf::from("/var/lib/lpdo/twic"));
        assert_eq!(default_backup_dir(), PathBuf::from("/var/lib/lpdo/backup"));

        // Empty is treated as unset → falls back to ~/.chess-db.
        std::env::set_var("LPDO_DATA_DIR", "");
        assert!(default_db_path().ends_with(".chess-db/chess.db"));
        assert!(default_dir().ends_with(".chess-db/twic"));

        std::env::remove_var("LPDO_DATA_DIR");
        assert!(default_db_path().ends_with(".chess-db/chess.db"));
    }

    #[test]
    fn backup_writes_a_pgn_zip_that_round_trips() {
        use std::io::Read;

        let conn = duckdb::Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO collections (id, name, created_at) VALUES (9001, 'Test', NOW());
             INSERT INTO games (id, date, pgn) VALUES
                 (9001, '2020.01.01', '[Event \"A\"]\n\n1. e4 e5 1-0'),
                 (9002, '2021.06.02', '[Event \"B\"]\n\n1. d4 d5 0-1');
             INSERT INTO game_collections (game_id, collection_id) VALUES (9001, 9001), (9002, 9001);",
        )
        .unwrap();

        let dir = std::env::temp_dir().join(format!("lpdo-backup-test-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        do_backup(&conn, "Test", &dir, &reporter::Reporter::silent()).unwrap();

        // Exactly one `.pgn.zip` is produced (not a plain `.pgn`).
        let zip = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| p.to_string_lossy().ends_with(".pgn.zip"))
            .expect("a .pgn.zip backup file");

        // It holds a single `.pgn` entry containing both games — i.e. it
        // round-trips through the same zip reader the importer uses.
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&zip).unwrap()).unwrap();
        assert_eq!(archive.len(), 1, "one entry");
        let mut entry = archive.by_index(0).unwrap();
        assert!(entry.name().unwrap().ends_with(".pgn"), "entry is a .pgn");
        let mut text = String::new();
        entry.read_to_string(&mut text).unwrap();
        assert!(text.contains("1. e4 e5"), "first game present");
        assert!(text.contains("1. d4 d5"), "second game present");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn collection_signature_follows_what_a_backup_would_hold() {
        let conn = duckdb::Connection::open_in_memory().unwrap();
        crate::db::schema::init(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO collections (id, name, created_at) VALUES (9001, 'Test', NOW());
             INSERT INTO games (id, date, pgn) VALUES (9001, '2020.01.01', '[Event \"A\"]\n\n1. e4 e5 1-0');
             INSERT INTO game_collections (game_id, collection_id) VALUES (9001, 9001);",
        )
        .unwrap();
        let one = collection_signature(&conn, "Test").unwrap();
        assert_eq!(collection_signature(&conn, "Test").unwrap(), one, "unchanged, the same");

        conn.execute_batch("UPDATE games SET pgn = '[Event \"A\"]\n\n1. e4 c5 1-0' WHERE id = 9001").unwrap();
        let edited = collection_signature(&conn, "Test").unwrap();
        assert_ne!(edited, one, "a game edited");

        conn.execute_batch(
            "INSERT INTO games (id, date, pgn) VALUES (9002, '2021.06.02', '[Event \"B\"]\n\n1. d4 d5 0-1');
             INSERT INTO game_collections (game_id, collection_id) VALUES (9002, 9001);",
        )
        .unwrap();
        let added = collection_signature(&conn, "Test").unwrap();
        assert_ne!(added, edited, "a game added");

        conn.execute_batch("UPDATE games SET deleted_at = NOW() WHERE id = 9002").unwrap();
        assert_eq!(collection_signature(&conn, "Test").unwrap(), edited, "deleted again: as before");
    }

    /// `sources overlap` counts A-games that have a B-duplicate under the dedup
    /// match rule, and its denominator counts all dated A-games. Verify both the
    /// overlap SQL and the function run cleanly on real data.
    #[test]
    fn sources_overlap_counts_cross_collection_duplicates() {
        let conn = duckdb::Connection::open_in_memory().unwrap();
        db::schema::init(&conn).unwrap();

        conn.execute_batch(
            "INSERT INTO players (id, name, name_normalized) VALUES
                 (1, 'Alice', 'alice'), (2, 'Bob', 'bob');
             INSERT INTO collections (id, name, created_at) VALUES
                 (10, 'A', NOW()), (11, 'B', NOW());
             -- A has 2 games in 2020-01; game 1 duplicates game 100 in B.
             INSERT INTO games (id, white_id, black_id, date, result, move_count, opening_line, pgn, visibility) VALUES
                 (1,   1, 2, '2020-01-05', '1-0', 3, 'e4 e5 Nf3', '', 'public'),
                 (2,   1, 2, '2020-01-20', '0-1', 3, 'd4 d5 c4',  '', 'public'),
                 (100, 1, 2, '2020-01-05', '1-0', 4, 'e4 e5 Nf3 Nc6', '', 'public');
             INSERT INTO game_collections (game_id, collection_id) VALUES
                 (1, 10), (2, 10), (100, 11);",
        )
        .unwrap();

        // Overlap for A vs B: exactly game 1 (prefix-matches game 100 in B).
        let overlap: i64 = conn
            .query_row(
                "SELECT COUNT(DISTINCT a.id)
                 FROM games a
                 JOIN game_collections gca ON gca.game_id = a.id
                 JOIN collections ca ON ca.id = gca.collection_id AND ca.name = 'A'
                 JOIN games b
                   ON a.white_id = b.white_id AND a.black_id = b.black_id
                  AND a.date IS NOT NULL AND a.date = b.date
                  AND a.result IS NOT DISTINCT FROM b.result
                  AND (a.opening_line = b.opening_line
                       OR b.opening_line LIKE a.opening_line || ' %'
                       OR a.opening_line LIKE b.opening_line || ' %')
                 JOIN game_collections gcb ON gcb.game_id = b.id
                 JOIN collections cb ON cb.id = gcb.collection_id AND cb.name = 'B'
                 WHERE a.id <> b.id",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(overlap, 1, "only game 1 has a B-duplicate");

        // The command itself runs cleanly for every bucketing mode.
        for by in ["month", "year", "none"] {
            assert!(do_sources_overlap(&conn, "A", "B", by, false).is_ok());
            assert!(do_sources_overlap(&conn, "A", "B", by, true).is_ok());
        }
    }

    /// `sources fide-coverage` classifies games by how many players carry a FIDE
    /// ID and counts distinct players with one. Mirrors the Ajedrez case: some
    /// games fully identified, some partially, some not at all.
    #[test]
    fn sources_fide_coverage_classifies_games_and_players() {
        let conn = duckdb::Connection::open_in_memory().unwrap();
        db::schema::init(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO players (id, name, name_normalized, fide_id) VALUES
                 (1, 'Alpha', 'alpha', 1001),   -- has FIDE id
                 (2, 'Beta',  'beta',  1002),   -- has FIDE id
                 (3, 'Gamma', 'gamma', NULL),   -- no FIDE id
                 (4, 'Delta', 'delta', NULL);   -- no FIDE id
             INSERT INTO collections (id, name, created_at) VALUES (10, 'Ajedrez OTB', NOW());
             -- both-identified, one-identified, neither-identified.
             INSERT INTO games (id, white_id, black_id, date, result, move_count, opening_line, pgn, visibility) VALUES
                 (1, 1, 2, '2019-01-01', '1-0', 2, 'e4 e5', '', 'public'),
                 (2, 1, 3, '2020-01-01', '0-1', 2, 'd4 d5', '', 'public'),
                 (3, 3, 4, '2020-02-01', '1/2', 2, 'c4 c5', '', 'public');
             INSERT INTO game_collections (game_id, collection_id) VALUES (1, 10), (2, 10), (3, 10);",
        )
        .unwrap();

        // Game-level: 1 both, 1 one, 1 neither.
        let both: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM games g
                 JOIN players pw ON pw.id = g.white_id
                 JOIN players pb ON pb.id = g.black_id
                 WHERE pw.fide_id IS NOT NULL AND pb.fide_id IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(both, 1, "exactly one fully FIDE-identified game");

        // The command runs for both scopes and bucketings, JSON and table.
        for by in ["year", "none"] {
            assert!(do_sources_fide_coverage(&conn, Some("Ajedrez OTB"), by, false).is_ok());
            assert!(do_sources_fide_coverage(&conn, None, by, true).is_ok());
        }
    }
}
