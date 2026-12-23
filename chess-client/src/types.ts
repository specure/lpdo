export interface GameSummary {
  id: number;
  white: string;
  black: string;
  white_elo: number | null;
  black_elo: number | null;
  event: string | null;
  date: string | null;
  result: string | null;
  eco: string | null;
  move_count: number | null;
  opening_line: string | null;
  visibility?: string | null;
  /** Soft-delete timestamp (ISO). Null = alive. Only populated when include_deleted=true. */
  deleted_at?: string | null;
  /** PGN Round tag ("5", "3.2", "?"). */
  round?: string | null;
  /** One's side in the game, when the caller knows it (the Recent games
   *  page: an online game is played under a handle, which the profile
   *  player's name does not match) — the board opens from that side. */
  my_color?: "white" | "black";
  move_number?: number | null;
}

/** One game as `/api/games/{id}` returns it: the headers, the PGN, and the
 *  game's visibility, collections and soft-delete state. */
export interface GameDetail {
  id: number;
  white: string;
  black: string;
  /** The players' ids — absent from an older server, and for a game not
   *  from the DB. */
  white_id?: number;
  black_id?: number;
  white_fide_id: number | null;
  black_fide_id: number | null;
  white_elo: number | null;
  black_elo: number | null;
  event: string | null;
  date: string | null;
  result: string | null;
  eco: string | null;
  move_count: number | null;
  pgn: string | null;
  visibility: string | null;
  collections: string[];
  deleted_at: string | null;
  /** Its place on the Study board, if it has been there; undefined from an
   *  older server. */
  study?: import("./lib/study").Study | null;
  study_stage?: import("./lib/study").Stage | null;
}

export interface PlayerInfo {
  id: number;
  name: string;
  fide_id: number | null;
  game_count: number;
  /** A handle on a platform (#90): "lichess" / "chesscom"; absent for a real name. */
  platform?: string | null;
}

export interface OpeningLine {
  line: string;
  games: number;
  w_pct: number;
  d_pct: number;
  l_pct: number;
  last_played: string | null;
}

export interface PlayerStats {
  total: number;
  as_white: number;
  as_black: number;
  white_w_pct: number;
  white_d_pct: number;
  white_l_pct: number;
  black_w_pct: number;
  black_d_pct: number;
  black_l_pct: number;
  top_openings_white: OpeningLine[];
  top_openings_black: OpeningLine[];
}

export interface MoveStats {
  mv: string;
  games: number;
  w_pct: number;
  d_pct: number;
  l_pct: number;
  elo_p25: number | null;
  elo_p50: number | null;
  elo_p75: number | null;
  perf: number | null;
  perf_se: number | null;
  elite: string | null;
  last_played: string | null;
}

export interface FidePlayer {
  fide_id: number | null;
  name: string | null;
  title: string | null;
  federation: string | null;
  rating: number | null;
  rapid_rating: number | null;
  blitz_rating: number | null;
  birthyear: number | null;
}

/** A single point in a player's FIDE standard-rating history, as published
 *  in the monthly rating list. `period` is "YYYY-MM". */
export interface RatingPoint {
  period: string;
  rating: number;
}

export interface FideActivity {
  classical: number;
  rapid: number;
  blitz: number;
}

export interface FideRecentGame {
  period: string;
  event: string | null;
  opponent: string;
  opponent_rating: number | null;
  opponent_rating_capped: boolean;
  color: string;
  result: string;
  rating_type: string;
}

// ── Tournament prep types ─────────────────────────────────────────────────────

export type ShortlistEntry =
  | { kind: "Individual"; id: string; name: string; url: string; my_snr: number; my_name: string; my_fide_id: number | null }
  | { kind: "Team"; id: string; name: string; url: string; my_team_name: string; home_black_board1: boolean };

export interface ParticipantDto {
  snr: number;
  name: string;
  rating: number | null;
}

export interface TeamDto {
  name: string;
  rtg_avg: number | null;
}

export interface TournamentMeta {
  id: string;
  name: string;
  kind: "individual" | "team";
}

export interface IndividualPrepResult {
  round: number;
  datetime: string | null;
  opponent_name: string | null;
  opponent_rating: number | null;
  opponent_fide_id: number | null;
  opponent_snr: number | null;
  my_color: string | null;
}

export interface TeamScheduleRound {
  round: number;
  date: string | null;
  time: string | null;
  is_played: boolean;
}

export interface LikelyOpponent {
  snr: number;
  name: string;
  rating: number | null;
  probability: number;
  fide_id: number | null;
  tournament_points: string | null;
  performance: number | null;
}

export interface TeamPrepResult {
  round: number;
  datetime: string | null;
  my_team: string;
  opponent_team: string;
  my_team_rank: number | null;
  opp_team_rank: number | null;
  my_elo_avg: number | null;
  opp_elo_avg: number | null;
  color: string | null;
  opponents: LikelyOpponent[];
}

export interface PrepContext {
  tournamentName: string;
  round: number;
  datetime: string | null;
  color: string | null;
  board: number | null;
  opponentTeam: string | null;
  opponents: LikelyOpponent[];
}

// ── Local PGN browser types ──────────────────────────────────────────────────

export interface DirEntry {
  name: string;
  is_dir: boolean;
  size: number;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  entries: DirEntry[];
}

export interface LocalGame extends GameSummary {
  pgn: string;
  deleted_at: string | null;
}

// ── Status ───────────────────────────────────────────────────────────────────

export interface StatusInfo {
  /** Server build version, for the update-available check. Absent on old servers. */
  version?: string;
  /** API contract version; absent on old servers. */
  api_version?: number;
  /** Absolute path of the DB file the connected server has open (its real path,
   *  not a client guess) — e.g. /var/lib/lpdo/.chess-db/chess.db. Newer servers only. */
  db_path?: string;
  /** Directory containing the database (and the `twic/` cache). Newer servers only. */
  data_dir?: string;
  games: number;
  players: number;
  /** TWIC issues actually imported (excludes local PGN imports and undownloaded ids). */
  issues: number;
  /** Local PGN files imported (Megabase, Bundesliga, …); absent on old servers. */
  local_imports?: number;
  positions: number;
  /** Soft-deleted games (newer servers only). */
  deleted_games?: number;
  /** Number of the most recently imported TWIC issue (e.g. 1649). */
  last_twic_issue?: number | null;
  /** TWIC's own publication date of `last_twic_issue` (e.g. "2026-06-15"). */
  last_twic_published?: string | null;
  /** ISO timestamp at which `last_twic_issue` was imported. */
  last_twic_imported?: string | null;
  /** First-run setup readiness (#40 C4): "empty" (fresh, no games), "preparing"
   *  (the import/maintenance pipeline is running), "failed" (interrupted/errored —
   *  offer Reset), or "ready". Absent on older servers. */
  setup_status?: "empty" | "preparing" | "failed" | "ready";
}

// ── Sources (multi-source import catalog, #40) ────────────────────────────────

/** One curated import source's catalog metadata + this database's state for it.
 *  Mirrors the server's `/sources` payload. */
export interface SourceStatus {
  key: string;
  name: string;
  kind: "feed" | "bulk";
  description: string;
  homepage: string;
  /** Attribution line shown in the acknowledgment gate. */
  credit: string;
  /** Collection games from this source are grouped into (1:1). */
  collection: string;
  enabled: boolean;
  /** Whether the attribution/license was acknowledged (gates enabling). */
  credit_acked: boolean;
  /** Inclusive game-date window (ISO YYYY-MM-DD); null = unbounded. */
  from_date: string | null;
  to_date: string | null;
  exclude_undated: boolean;
  /** Display-only start for the coverage timeline (approx first-issue date);
   *  null → fall back to from_date. Feeds import all games, so this places their
   *  bars sensibly instead of drawing from the far left. */
  coverage_from: string | null;
  /** ISO timestamp of the last sync, and its outcome ("ok" / error text). */
  last_run: string | null;
  last_status: string | null;
  /** Items (issues/files) imported for this source. */
  items: number;
  /** Total games imported from this source across all items (pre-dedup, #176). */
  imported_games: number;
  /** The most recently imported item — TWIC issue / Lichess month / Ajedrez part
   *  last ingested, with its date and game count (#176). Null if none yet. */
  last_import: LastImport | null;
}

/** The update-check schedule + FIDE-list refresh status (#194). */
export interface ScheduleInfo {
  /** Off-peak daily check time, minutes past local midnight (0–1439). */
  daily_minute: number;
  /** Next occurrence of that time (local ISO) — when feeds are next checked. */
  next_check: string;
  /** When the local FIDE list was last refreshed (ISO), or null. */
  fide_last_refreshed: string | null;
  /** Whether a FIDE-list refresh is currently due (monthly cadence). */
  fide_due: boolean;
}

export interface LastImport {
  /** Source-native id: a TWIC issue number, a Lichess `YYYY-MM`, an Ajedrez part. */
  external_id: string;
  /** The item's own publication date (ISO), if the feed exposes one. */
  published_at: string | null;
  /** When it was ingested (ISO timestamp). */
  imported_at: string | null;
  /** Games this item contributed. */
  game_count: number;
}

// ── Background jobs (the daemon's job pipeline, #40 C3) ────────────────────────

/** One job tracked by the daemon's JobManager. Mirrors `GET /jobs`. */
export interface Job {
  id: string;
  /** Job kind, e.g. "sources_sync" | "update" | "index_positions" | "backup". */
  type: string;
  status: "queued" | "running" | "waiting" | "done" | "error" | "cancelled";
  value: number;
  total: number;
  message: string;
  /** False for appender (fast) writes that must not be interrupted. */
  interruptible: boolean;
  /** True when a running job honours cooperative cancellation (stops on a
   *  committed boundary). Drives whether the Cancel button is shown. */
  cancellable?: boolean;
  path?: string;
  error?: string;
  /** Epoch-ms when the job started running / reached a terminal state (#170).
   *  Live-session only — the daemon's job registry is cleared on restart. */
  started_at?: number;
  ended_at?: number;
  /** Epoch-ms of the next auto-retry while status is "waiting" for a network
   *  connection (#206) — drives the "retry in ~X min" countdown. */
  retry_at?: number;
  /** Submission params, used to label a job by what it operates on. */
  params?: Record<string, unknown>;
}
