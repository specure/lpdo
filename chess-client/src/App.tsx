import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import PlayerList from "./components/PlayerList";
import GameBoard from "./components/GameBoard";
import SetupWizard from "./components/SetupWizard";
import MaintenancePanel from "./components/MaintenancePanel";
import AddGameDialog from "./components/AddGameDialog";
import PrepView from "./components/prep/PrepView";
import PrepPlayerList from "./components/prep/PrepPlayerList";
import DirectoryBrowser from "./components/local/DirectoryBrowser";
import Flyout, { PinButton } from "./components/Flyout";
import LocalGameList from "./components/local/LocalGameList";
import GamesPage, { PLAYERS_RAIL_KEY } from "./components/GamesPage";
import PlayerProfileModal from "./components/PlayerProfileModal";
import MergePlayersDialog from "./components/MergePlayersDialog";
import RepertoirePage, { type RepertoireOpen } from "./components/RepertoirePage";
import { getChapter, documentOf, type ChapterDocument, type LineMatch } from "./lib/repertoire";
import { buildPlayback } from "./lib/useGamePgn";

/** An Analysis tab for a repertoire chapter (#327), fetched afresh. */
async function loadChapterTab(chapterId: number): Promise<AnalysisTab> {
  const c = await getChapter(chapterId);
  const game: GameSummary = {
    id: -c.id, white: c.name, black: c.book.name, white_elo: null, black_elo: null,
    event: c.book.name, date: null, result: null, eco: null, move_count: null, opening_line: null,
  };
  return {
    key: `c${c.id}`,
    game,
    loaded: { id: -c.id, white: c.name, black: c.book.name, result: null, date: null, event: c.book.name, pgn: c.pgn, gameUrl: null, ...buildPlayback(c.pgn) },
    fen: null,
    cursor: null,
    flipped: c.book.color === "black",
    document: documentOf(c),
  };
}
import AnalysisPage, { AnalysisTab } from "./components/AnalysisPage";
import { Group, Panel, Separator } from "react-resizable-panels";
import { useNeighbourResize, usePanelLayout, hitTarget } from "./lib/panelResize";
import { loadGamePgn } from "./lib/useGamePgn";
import { CursorPath } from "./lib/moveTreeNav";
import { setAppVersion as setCrashAppVersion, setCrashContext } from "./lib/crashLog";
import HomeEmptyState from "./components/HomeEmptyState";
import RecentGamesPage from "./components/RecentGamesPage";
import StudyPage from "./components/study/StudyPage";
import UpdateBanner, { EngineUpdateBanner } from "./components/UpdateBanner";

/** How many games the Analysis board holds at once. Each open game keeps its
 *  parsed PGN and draws a mini board in the rail, and the rail is meant to be
 *  read at a glance — twenty is a stack of games to work through or print,
 *  not a database. */
export const ANALYSIS_TAB_CAP = 20;
import ActivityIndicator from "./components/ActivityIndicator";
import { useDailyBackups } from "./lib/backup";
import { loadMyPlayer, myColorIn, resolveCurrentPlayer } from "./components/MyStatsWidget";
import { useUpdateCheck } from "./hooks/useUpdateCheck";
import { GameSummary, LocalGame, PlayerInfo, PrepContext, StatusInfo } from "./types";
import { isDefaultServer, serverUrl } from "./api";
import { openUrl } from "@tauri-apps/plugin-opener";

type ServerStatus = "checking" | "connected" | "disconnected" | "unauthorized";

// Status polling cadence: while CONNECTED the displayed numbers (games /
// players / counts) change after explicit user actions, not on a tick, so a
// slow 30-minute heartbeat suffices. While DISCONNECTED, retry fast: the
// server may simply still be starting (opening a multi-GB DuckDB takes
// seconds — e.g. launched from the installer's finish page right after the
// service was registered), and a single failed probe used to pin "Server
// offline" for up to 30 minutes until the app was restarted.
/** The top bar's places, in the order of the cards on Home. The names
 *  shown are not the modes': "analysis" is the board of opened games, shown
 *  as Boards; "study" is the analysis workflow (the cards), shown as
 *  Analysis. */
const NAV = [
  ["home", "Home"],
  ["mygames", "My games"],
  ["study", "Analysis"],
  ["prep", "Prep"],
  ["repertoire", "Repertoire"],
  ["recent", "Recent"],
  ["players", "Players"],
  ["games", "Games"],
  ["analysis", "Boards"],
  ["local", "PGNs"],
] as const;

const STATUS_POLL_INTERVAL_MS = 30 * 60 * 1000;
const STATUS_RETRY_OFFLINE_MS = 3 * 1000;

function useServerStatus() {
  const [status, setStatus] = useState<ServerStatus>("checking");
  const [info, setInfo] = useState<StatusInfo | null>(null);
  // Holds the latest `check` closure so callers (e.g. dialog onClose handlers)
  // can trigger an out-of-band refresh without waiting for the next tick.
  const checkRef = useRef<() => void>(() => {});

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      // Single self-rescheduling chain: a manual refresh() mid-wait replaces
      // the pending tick instead of forking a second polling chain.
      if (timer) clearTimeout(timer);
      let ok = false;
      try {
        const res = await fetch("/api/status");
        if (!res.ok) throw new Error();
        const data: StatusInfo = await res.json();
        // /status is deliberately unauthenticated (so "down" and "wrong token"
        // are distinguishable) — reaching it proves nothing about the token.
        // Probe one cheap authenticated endpoint; a 401 means the server is up
        // but rejecting us, which must NOT show as "Online" (#247 test finding:
        // wrong token displayed a green badge and cryptic per-panel errors).
        const authed = await fetch("/api/collections");
        if (authed.status === 401) {
          if (!cancelled) { setStatus("unauthorized"); setInfo(data); }
        } else if (!cancelled) {
          setStatus("connected"); setInfo(data); ok = true;
        }
      } catch {
        if (!cancelled) { setStatus("disconnected"); setInfo(null); }
      }
      if (!cancelled) {
        timer = setTimeout(check, ok ? STATUS_POLL_INTERVAL_MS : STATUS_RETRY_OFFLINE_MS);
      }
    }

    checkRef.current = check;
    check();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, []);

  // Stable identity so consumers can safely include `refresh` in dep arrays.
  const refresh = useCallback(() => { checkRef.current(); }, []);

  return { status, info, refresh };
}

function StatusBadge({ status }: { status: ServerStatus }) {
  // M3 assist chip — tonal container surface, no border, label-md type.
  // The game count moved to the Home screen's database card; the badge now
  // just signals reachability.
  const styles: Record<ServerStatus, string> = {
    checking: "bg-warning-container text-on-warning-container",
    connected: "bg-success-container text-on-success-container",
    disconnected: "bg-error-container text-on-error-container",
    unauthorized: "bg-warning-container text-on-warning-container",
  };
  const dots: Record<ServerStatus, string> = {
    checking: "bg-warning animate-pulse",
    connected: "bg-success",
    disconnected: "bg-error",
    unauthorized: "bg-warning",
  };
  const label: Record<ServerStatus, string> = {
    checking: "Connecting…",
    connected: "Online",
    disconnected: "Server offline",
    unauthorized: "Access denied",
  };
  // Hover explanation — the badge is the one place the connection state is
  // always visible, so it should say what the state MEANS and where to fix it.
  const hint: Record<ServerStatus, string> = {
    checking: "Contacting the server…",
    connected: "Connected — the server is reachable and the access token (if any) was accepted.",
    disconnected: "No server reachable at the configured address. Check Maintenance → Others → Server connection.",
    unauthorized: "The server rejected the access token. Enter the value from the server's access-token file under Maintenance → Others → Server connection.",
  };

  return (
    <span title={hint[status]} className={`inline-flex items-center gap-2 h-7 px-3 rounded-full text-label-md ${styles[status]}`}>
      <span className={`w-2 h-2 rounded-full ${dots[status]}`} />
      {label[status]}
    </span>
  );
}

const FONT_STEPS = [1, 1.25, 1.5, 1.75, 2];

function useFontScale() {
  const [step, setStep] = useState(() => {
    const saved = localStorage.getItem("fontStep");
    return saved !== null ? Number(saved) : 0;
  });

  useEffect(() => {
    const scale = FONT_STEPS[step];
    document.documentElement.style.fontSize = `${scale * 16}px`;
    localStorage.setItem("fontStep", String(step));
  }, [step]);

  return { step, setStep, max: FONT_STEPS.length - 1 };
}

function useHighContrast() {
  const [hc, setHc] = useState(() => localStorage.getItem("hc") === "1");
  return { hc, toggle: () => setHc((v) => { localStorage.setItem("hc", v ? "0" : "1"); return !v; }) };
}

type Scheme = "dark" | "light";

function initialScheme(): Scheme {
  const saved = localStorage.getItem("colorScheme");
  if (saved === "light" || saved === "dark") return saved;
  // First run — follow the OS preference. Tauri's webview honours this too.
  return typeof window !== "undefined"
    && window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? "light" : "dark";
}

function useColorScheme() {
  const [scheme, setScheme] = useState<Scheme>(initialScheme);
  useEffect(() => { localStorage.setItem("colorScheme", scheme); }, [scheme]);
  return { scheme, toggle: () => setScheme((s) => s === "dark" ? "light" : "dark") };
}

const RECENT_PLAYERS_KEY = "recentPlayers";
const RECENT_PLAYERS_MAX = 8;

function useRecentPlayers() {
  const [recent, setRecent] = useState<PlayerInfo[]>(() => {
    try {
      const raw = localStorage.getItem(RECENT_PLAYERS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  function add(player: PlayerInfo) {
    // Skip synthetic stub players (id===0 means "not in DB"); they'd be unselectable later.
    if (player.id === 0) return;
    setRecent((prev) => {
      const next = [player, ...prev.filter((p) => p.id !== player.id)].slice(0, RECENT_PLAYERS_MAX);
      localStorage.setItem(RECENT_PLAYERS_KEY, JSON.stringify(next));
      return next;
    });
  }

  function remove(id: number) {
    setRecent((prev) => {
      const next = prev.filter((p) => p.id !== id);
      localStorage.setItem(RECENT_PLAYERS_KEY, JSON.stringify(next));
      return next;
    });
  }

  // Re-resolve every stored entry against the live DB so the list reflects
  // merges/purges: a merged-away or deleted player is dropped, a renamed one is
  // refreshed, and duplicate entries that now resolve to the same player (e.g.
  // two rows sharing a FIDE id) collapse into one. Names/counts are refreshed
  // too. A network error on an entry leaves it untouched — an offline blip must
  // never wipe the list. Runs when the Players view opens (see App effect).
  const reconcile = useCallback(async () => {
    let stored: PlayerInfo[];
    try {
      const raw = localStorage.getItem(RECENT_PLAYERS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      stored = Array.isArray(parsed) ? parsed : [];
    } catch {
      return;
    }
    if (stored.length === 0) return;

    // Per entry: a fresh PlayerInfo (resolved), null (server says it's gone), or
    // "keep" (couldn't reach the server — preserve the stored snapshot).
    const resolved = await Promise.all(
      stored.map(async (p): Promise<PlayerInfo | null | "keep"> => {
        try {
          const url = p.fide_id != null
            ? `/api/players?fide_id=${p.fide_id}`
            : `/api/players?name=${encodeURIComponent(p.name)}`;
          const resp = await fetch(url);
          if (!resp.ok) return "keep";
          const list = (await resp.json()) as PlayerInfo[];
          return p.fide_id != null
            ? (list[0] ?? null)
            : (list.find((x) => x.name === p.name) ?? null);
        } catch {
          return "keep";
        }
      }),
    );

    const seen = new Set<number>();
    const next: PlayerInfo[] = [];
    resolved.forEach((r, i) => {
      const p = r === "keep" ? stored[i] : r;
      if (!p || p.id === 0 || seen.has(p.id)) return;
      seen.add(p.id);
      next.push(p);
    });

    // Only touch state/storage if something actually changed, so a no-op
    // reconcile doesn't trigger a needless re-render.
    const changed =
      next.length !== stored.length ||
      next.some((p, i) => p.id !== stored[i].id || p.name !== stored[i].name || p.game_count !== stored[i].game_count);
    if (changed) {
      setRecent(next);
      localStorage.setItem(RECENT_PLAYERS_KEY, JSON.stringify(next));
    }
  }, []);

  return { recent, add, remove, reconcile };
}

// ── Analysis tab cursors ─────────────────────────────────────────────────────

function sameCursor(a: CursorPath | null, b: CursorPath | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.index !== b.index || a.steps.length !== b.steps.length) return false;
  return a.steps.every((s, i) => s.node === b.steps[i].node && s.varIdx === b.steps[i].varIdx);
}

/** Validate a cursor read back from localStorage — it outlives the code that
 *  wrote it, and a malformed one would be handed straight to the board. */
function readCursor(raw: unknown): CursorPath | null {
  if (!raw || typeof raw !== "object") return null;
  const { steps, index } = raw as Partial<CursorPath>;
  if (!Array.isArray(steps) || typeof index !== "number" || !Number.isFinite(index)) return null;
  if (!steps.every((s) => s && typeof s.node === "number" && typeof s.varIdx === "number")) return null;
  return { steps, index };
}

const vHandle = "w-1.5 bg-transparent hover:bg-primary/30 data-[separator=active]:bg-primary/50 transition-colors";

const RECENT_PGN_KEY = "recentPgnFiles";
const RECENT_PGN_MAX = 8;

interface RecentPgnFile {
  path: string;
  gameCount: number;
}

function useRecentPgnFiles() {
  const [recent, setRecent] = useState<RecentPgnFile[]>(() => {
    try {
      const raw = localStorage.getItem(RECENT_PGN_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  function add(path: string, gameCount: number) {
    if (!path || gameCount <= 0) return;
    setRecent((prev) => {
      // Avoid an unnecessary write when the entry is already at the head with
      // the same count — prevents a localStorage write on every onGameCount tick.
      if (prev[0]?.path === path && prev[0]?.gameCount === gameCount) return prev;
      const next = [
        { path, gameCount },
        ...prev.filter((r) => r.path !== path),
      ].slice(0, RECENT_PGN_MAX);
      localStorage.setItem(RECENT_PGN_KEY, JSON.stringify(next));
      return next;
    });
  }

  return { recent, add };
}

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

export default function App() {
  const { status, info, refresh: refreshServerStatus } = useServerStatus();
  // The daily automatic backups (Maintenance → Backup) run while the app is
  // open, whichever page is showing.
  useDailyBackups(status === "connected");
  const { step, setStep, max } = useFontScale();
  const { hc, toggle: toggleHc } = useHighContrast();
  const { scheme, toggle: toggleScheme } = useColorScheme();
  const { show: showUpdate, state: updateState, dismiss: dismissUpdate } = useUpdateCheck(info);
  const { recent: recentPlayers, add: addRecentPlayer, remove: removeRecentPlayer, reconcile: reconcileRecentPlayers } = useRecentPlayers();
  const { recent: recentPgnFiles, add: addRecentPgnFile } = useRecentPgnFiles();
  const playerSearchRef = useRef<HTMLInputElement | null>(null);
  const [selectedPlayer, setSelectedPlayer] = useState<PlayerInfo | null>(null);
  // Additional players Ctrl/Cmd-clicked alongside the anchor (for merging two).
  const [selectedExtras, setSelectedExtras] = useState<PlayerInfo[]>([]);
  const [playersCollapsed, setPlayersCollapsed] = useState(false);
  // Per-player tools that used to hang off the old player header (#219 replaced
  // it with the analysis mosaic and they went with it): the FIDE profile, and
  // merging the anchor with one Ctrl/Cmd-clicked co-selection.
  // Whose profile is open: the Players page's player, or one of the players
  // of a game on the Analysis board.
  const [profilePlayer, setProfilePlayer] = useState<PlayerInfo | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  // Everyone Ctrl/Cmd-clicked alongside the anchor. A player can reach the
  // database under several spellings, so any number of them can be merged at
  // once; the dialog picks which record survives.
  const mergeGroup = selectedPlayer ? [selectedPlayer, ...selectedExtras] : [];
  // Prefer keeping the FIDE-linked record, then the one with the most games —
  // the dialog's "Keep instead" can override.
  const mergeKeep = [...mergeGroup].sort(
    (a, b) => Number(!!b.fide_id) - Number(!!a.fide_id) || b.game_count - a.game_count,
  )[0] ?? null;
  const playerChip = "shrink-0 inline-flex items-center h-7 px-3 rounded-full text-label-md border border-outline text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12 transition-colors duration-short3 ease-standard";

  // Analysis board (#220): several games open at once as mini-board tabs.
  const [analysisTabs, setAnalysisTabs] = useState<AnalysisTab[]>([]);
  const [activeAnalysisKey, setActiveAnalysisKey] = useState<string | null>(null);
  const analysisTabsRef = useRef(analysisTabs);
  analysisTabsRef.current = analysisTabs;
  async function openInAnalysis(game: GameSummary) {
    await openManyInAnalysis([game]);
  }
  /** Open several games at once, in the order given, then show the Analysis
   *  page. Games already open are only focused. The board holds
   *  ANALYSIS_TAB_CAP games — each keeps its parsed PGN and draws a mini
   *  board, and the rail is a stack to work through, not a database — so when
   *  the games do not all fit, none is opened and the number that would not
   *  fit is returned, for the caller to say so. 0 means they are all open. */
  /** A chapter a game went into (the Analysis page's Repertoire tab), opened
   *  on the Repertoire page where the game left it. */
  function openRepertoireChapter(m: LineMatch, moves: string[]) {
    setRepertoireOpen((r) => ({ chapterId: m.chapter_id, key: m.at_key, moves, seq: (r?.seq ?? 0) + 1 }));
    setMode("repertoire");
  }
  async function openManyInAnalysis(games: GameSummary[]): Promise<number> {
    const open = analysisTabsRef.current;
    const fresh = games.filter((g, i) => !open.some((t) => t.key === `g${g.id}`) && games.findIndex((x) => x.id === g.id) === i);
    const room = Math.max(0, ANALYSIS_TAB_CAP - open.length);
    if (fresh.length > room) return fresh.length - room;
    setMode("analysis");
    if (games.length) setActiveAnalysisKey(`g${games[0].id}`);
    // A game already open, with one's side now known (the Recent page):
    // the tab learns the side and turns to it.
    const sided = games.filter((g) => g.my_color && open.some((t) => t.key === `g${g.id}`));
    if (sided.length) {
      setAnalysisTabs((prev) => prev.map((t) => {
        const g = sided.find((x) => t.key === `g${x.id}`);
        return g ? { ...t, game: { ...t.game, my_color: g.my_color }, flipped: g.my_color === "black" } : t;
      }));
    }
    const loaded = await Promise.all(fresh.map(async (game) => {
      // One of the user's own games opens from their side.
      try { return { key: `g${game.id}`, game, loaded: await loadGamePgn(game.id), fen: null, cursor: null, flipped: (game.my_color ?? myColorIn(game)) === "black" } as AnalysisTab; }
      catch { return null; }   // load failure → the tab simply doesn't appear
    }));
    const tabs = loaded.filter((t): t is AnalysisTab => t !== null);
    if (tabs.length) {
      setAnalysisTabs((prev) => [...prev, ...tabs.filter((t) => !prev.some((p) => p.key === t.key))]);
    }
    return 0;
  }
  /** Move a tab one place up or down the rail — the order games print in. */
  function moveAnalysisTab(key: string, delta: -1 | 1) {
    setAnalysisTabs((prev) => {
      const i = prev.findIndex((t) => t.key === key);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }
  function closeAnalysisTabs(keys: string[]) {
    const gone = new Set(keys);
    setAnalysisTabs((prev) => {
      const next = prev.filter((t) => !gone.has(t.key));
      setActiveAnalysisKey((cur) => (cur && gone.has(cur) ? next[next.length - 1]?.key ?? null : cur));
      return next;
    });
  }
  // Per-tab view state (analysed position + cursor, board orientation) reported
  // by the Analysis board. Returns `prev` untouched when nothing actually
  // changed — the board re-reports its position on every render pass of the
  // reporting effect, and a fresh array each time would loop.
  const updateAnalysisTab = useCallback((key: string, patch: { fen?: string; cursor?: CursorPath; flipped?: boolean }) => {
    setAnalysisTabs((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (t.key !== key) return t;
        const merged = { ...t, ...patch };
        if (merged.fen === t.fen && merged.flipped === t.flipped && sameCursor(merged.cursor, t.cursor)) return t;
        changed = true;
        return merged;
      });
      return changed ? next : prev;
    });
  }, []);
  function closeAnalysisTab(key: string) {
    setAnalysisTabs((prev) => {
      const next = prev.filter((t) => t.key !== key);
      setActiveAnalysisKey((cur) => (cur === key ? next[next.length - 1]?.key ?? null : cur));
      return next;
    });
  }
  // Persist open Analysis tabs across restarts. We store the game summaries,
  // the active tab, and each tab's view state (analysed position + board
  // orientation); the parsed PGN (loaded) is re-fetched on restore. Edits persist
  // via the DB (saved on Done/switch); in-progress unsaved edits are not restored.
  const analysisRestored = useRef(false);
  useEffect(() => {
    const raw = localStorage.getItem("analysisTabs");
    let persisted: { tabs: { key: string; game: GameSummary; fen?: string | null; cursor?: unknown; flipped?: boolean; document?: ChapterDocument }[]; activeKey: string | null } | null = null;
    try { persisted = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
    if (!persisted?.tabs?.length) { analysisRestored.current = true; return; }
    Promise.all(persisted.tabs.map(async (p) => {
      try {
        if (p.document) {
          const tab = await loadChapterTab(p.document.id);
          return { ...tab, fen: p.fen ?? null, cursor: readCursor(p.cursor), flipped: p.flipped ?? tab.flipped } as AnalysisTab;
        }
        return { key: p.key, game: p.game, loaded: await loadGamePgn(p.game.id), fen: p.fen ?? null, cursor: readCursor(p.cursor), flipped: p.flipped ?? false } as AnalysisTab;
      }
      catch { return null; }
    })).then((results) => {
      const tabs = results.filter((t): t is AnalysisTab => t !== null);
      setAnalysisTabs(tabs);
      const wanted = persisted!.activeKey;
      setActiveAnalysisKey(wanted && tabs.some((t) => t.key === wanted) ? wanted : tabs[0]?.key ?? null);
      analysisRestored.current = true;
    });
  }, []);
  useEffect(() => {
    if (!analysisRestored.current) return;
    localStorage.setItem("analysisTabs", JSON.stringify({
      tabs: analysisTabs.map((t) => ({ key: t.key, game: t.game, fen: t.fen, cursor: t.cursor, flipped: t.flipped, document: t.document })),
      activeKey: activeAnalysisKey,
    }));
  }, [analysisTabs, activeAnalysisKey]);
  const [showSetup, setShowSetup] = useState(false);
  const [showAddGame, setShowAddGame] = useState(false);
  // A chapter asked for from Analysis, until the Repertoire page has opened it.
  const [repertoireOpen, setRepertoireOpen] = useState<RepertoireOpen | null>(null);
  const [mode, setMode] = useState<"home" | "players" | "prep" | "games" | "analysis" | "repertoire" | "recent" | "study" | "local" | "maintenance">("home");
  // When set, focuses the player search input on the next render (used so the
  // Home screen's "Search a player" card can switch tabs and focus in one step).
  const [pendingSearchFocus, setPendingSearchFocus] = useState(false);
  const [prepContext, setPrepContext] = useState<PrepContext | null>(null);
  const [localSelectedFile, setLocalSelectedFile] = useState<string | null>(null);
  const [localSelectedGame, setLocalSelectedGame] = useState<LocalGame | null>(null);
  const [localGameCount, setLocalGameCount] = useState<number | null>(null);

  // Open a PGN in the local browser: switch to the PGNs page and select the file.
  // It lands at the top of "recent" via the existing onGameCount → addRecentPgnFile
  // path once it loads. Shared by the file-association open (below).
  const openLocalFile = useCallback((path: string) => {
    setMode("local");
    setLocalSelectedFile(path);
    setLocalSelectedGame(null);
    setLocalGameCount(null);
  }, []);

  // File association (#104/#210): open a .pgn passed on launch (`lpdo file.pgn`,
  // or a double-click), and — while already running — a second launch that the
  // single-instance plugin forwards here as an "open-pgn-file" event.
  useEffect(() => {
    invoke<string | null>("take_launch_file").then((p) => { if (p) openLocalFile(p); }).catch(() => {});
    const unlisten = listen<string>("open-pgn-file", (e) => openLocalFile(e.payload));
    return () => { void unlisten.then((off) => off()); };
  }, [openLocalFile]);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [gameListCollapsed, setGameListCollapsed] = useState(false);
  // The collapsed files, out for a moment over the games in a flyout (the
  // strip that opened them, while open): a file is picked once and then
  // worked in for a long while, like a repertoire book.
  const [filesOut, setFilesOut] = useState<HTMLElement | null>(null);
  useEffect(() => { setFilesOut(null); }, [filesCollapsed, mode]);

  // PGNs page panels: the two lists collapse to a strip but stay mounted, so
  // collapse is driven imperatively rather than by unmounting the panel.
  const showPgnGamesPanel = !!localSelectedFile && localGameCount !== 1;
  const pgnRz = useNeighbourResize(
    showPgnGamesPanel ? ["files", "games", "board"] : ["files", "board"],
    [...(filesCollapsed ? ["files"] : []), ...(gameListCollapsed && showPgnGamesPanel ? ["games"] : [])],
  );
  // This view is mounted the whole time and merely hidden, so the group measures
  // zero on mount and falls back to an equal split, ignoring each Panel's
  // defaultSize. An explicit starting layout does not depend on measurement.
  const pgnLayout = usePanelLayout("pgn-cols", showPgnGamesPanel ? ["files", "games", "board"] : ["files", "board"]);
  const pgnDefaultLayout = pgnLayout.defaultLayout
    ?? (showPgnGamesPanel ? { files: 16, games: 20, board: 64 } : { files: 16, board: 84 });

  const [scopePublicOnly, setScopePublicOnly] = useState<boolean>(
    () => localStorage.getItem("scopePublicOnly") === "1",
  );
  const [scopeCollectionId, setScopeCollectionId] = useState<number | null>(() => {
    const v = localStorage.getItem("scopeCollectionId");
    return v && v !== "null" ? Number(v) : null;
  });
  const [scopeIncludeDeleted] = useState<boolean>(
    () => localStorage.getItem("scopeIncludeDeleted") === "1"
  );
  const [collectionsList, setCollectionsList] = useState<{ id: number; name: string; game_count: number }[]>([]);
  // Bumped whenever a game is mutated (soft-delete, restore, future edits) so
  // the GameList re-fetches and reflects the change.
  const [gameMutationKey, setGameMutationKey] = useState(0);
  const onGameMutated = () => setGameMutationKey((k) => k + 1);
  // Bumped after a player merge so the player search list re-fetches.
  const [playerReloadKey, setPlayerReloadKey] = useState(0);
  // Merging a duplicate away changes the kept player's games and deletes the
  // dropped record — refresh everything that could still be showing it.
  const handlePlayersMerged = (_keepId: number, dropIds: number[]) => {
    const dropped = dropIds;
    refreshServerStatus();
    onGameMutated();                       // kept player's games changed
    setPlayerReloadKey((k) => k + 1);      // refresh player search results
    dropped.forEach(removeRecentPlayer);   // the dropped players no longer exist
    if (selectedPlayer && dropped.includes(selectedPlayer.id)) setSelectedPlayer(null);
    setSelectedExtras([]);
  };
  useEffect(() => {
    localStorage.setItem("scopePublicOnly", scopePublicOnly ? "1" : "0");
  }, [scopePublicOnly]);
  useEffect(() => {
    localStorage.setItem("scopeCollectionId", scopeCollectionId === null ? "null" : String(scopeCollectionId));
  }, [scopeCollectionId]);
  useEffect(() => {
    localStorage.setItem("scopeIncludeDeleted", scopeIncludeDeleted ? "1" : "0");
  }, [scopeIncludeDeleted]);
  // Load the collection list (used by the player-filter dropdown and "My games").
  // Stable identity so it can be a dep / an event handler.
  const refreshCollections = useCallback(() => {
    fetch("/api/collections").then((r) => r.ok ? r.json() : []).then(setCollectionsList).catch(() => {});
  }, []);
  // Re-fetch on every game mutation so newly-created collections (added via
  // the DetailsPanel "+ Add to collection" chip) appear in the filter list.
  useEffect(() => { refreshCollections(); }, [gameMutationKey, refreshCollections]);


  function handleSelectPlayer(player: PlayerInfo, additive?: boolean) {
    // Ctrl/Cmd-click toggles a second selection without changing the anchor view.
    if (additive && selectedPlayer) {
      if (player.id === selectedPlayer.id) return;
      setSelectedExtras((prev) =>
        prev.some((p) => p.id === player.id)
          ? prev.filter((p) => p.id !== player.id)
          : [...prev, player],
      );
      return;
    }
    // Plain click: this player becomes the anchor; clear any multi-selection.
    setSelectedPlayer(player);
    setSelectedExtras([]);
    addRecentPlayer(player);
  }

  // A recent player carries a persisted (possibly stale) id — re-resolve it to
  // the current DB row before selecting, so a purge+reimport can't make it open a
  // different player's games. Drops the entry if that person is gone.
  async function handleSelectRecent(player: PlayerInfo, additive?: boolean) {
    const fresh = await resolveCurrentPlayer(player);
    if (!fresh) {
      removeRecentPlayer(player.id);
      return;
    }
    if (fresh.id !== player.id) removeRecentPlayer(player.id); // drop the stale entry; handleSelectPlayer re-adds the fresh one
    handleSelectPlayer(fresh, additive);
  }

  // Revalidate the in-memory selection when the DB mutates underneath it
  // (#249): a merge can delete the very id it points at mid-session — and on
  // servers predating the id high-water mark, a later import could even
  // reissue that id to a different player, silently rebinding the view to
  // someone else's games. Check the id directly; if it's gone or renamed,
  // fall back to the stable-key resolver (fide_id / exact name).
  useEffect(() => {
    if (!selectedPlayer) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/players/${selectedPlayer.id}`);
        if (cancelled) return;
        if (r.ok) {
          const cur = (await r.json()) as PlayerInfo;
          if (cancelled || cur.name === selectedPlayer.name) {
            // Same player — just refresh the count if it moved (e.g. absorbed
            // a merged duplicate's games).
            if (!cancelled && cur.game_count !== selectedPlayer.game_count) setSelectedPlayer(cur);
            return;
          }
        } else if (r.status !== 404) {
          return; // server error/unreachable — don't churn the selection
        }
        // Id gone (merged away) or owned by someone else: re-resolve the
        // *person*; clearing the selection honestly beats showing wrong games.
        const fresh = await resolveCurrentPlayer(selectedPlayer);
        if (cancelled) return;
        setSelectedPlayer(fresh);
        setSelectedExtras([]);
        if (fresh) addRecentPlayer(fresh);
      } catch {
        // offline blip — leave the selection alone
      }
    })();
    return () => { cancelled = true; };
    // Deliberately keyed on mutations only, not on selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameMutationKey]);

  // Home "My games" card: open the Players view scoped to the user's configured
  // profile player. No longer filters by a "My games" collection — that
  // collection may not exist — so this is just the player's games. The Home card
  // is disabled when no profile is set, so myPlayer is normally present; the
  // guard keeps it safe if that ever changes.
  // The profile player, read each render (Home's widget sets it), and whether
  // Players is showing that player — then the menu's "My games" is the lit one.
  const myPlayer = loadMyPlayer();
  const onMyGames = mode === "players" && myPlayer !== null && selectedPlayer !== null
    && (myPlayer.fide_id != null ? selectedPlayer.fide_id === myPlayer.fide_id : selectedPlayer.name === myPlayer.name);

  async function handleMyGames() {
    const myPlayer = loadMyPlayer();
    if (!myPlayer) return;
    setScopePublicOnly(false);      // include the user's own private games
    setScopeCollectionId(null);     // no collection scoping — just the player
    // The stored profile carries a persisted (possibly stale) id — re-resolve
    // by stable key before selecting (#249). Falls back to the stored snapshot
    // when offline so the card still opens.
    const fresh = await resolveCurrentPlayer(myPlayer);
    handleSelectPlayer(fresh ?? myPlayer);
    setMode("players");
  }

  function handleShowGameInPlayers(player: PlayerInfo, _game: GameSummary) {
    // Clear any prep-context overlay so the normal Players view shows up and pick
    // the player. (Pre-selecting the specific game is a follow-up once GamesPage
    // accepts an initial selection.)
    setPrepContext(null);
    handleSelectPlayer(player);
    setMode("players");
  }

  // Resolve the pending focus request once Players mode is active and the
  // input is reachable. Runs after commit, so the input is in the live DOM.
  // Breadcrumbs for the crash log: which screen was open, and whether this is a
  // remote (LAN) server — the failure modes differ and the entry should say.
  useEffect(() => { setCrashContext({ view: mode }); }, [mode]);
  useEffect(() => {
    setCrashContext({ server: isDefaultServer() ? "local" : "remote" });
    getVersion().then(setCrashAppVersion).catch(() => {});
  }, []);

  useEffect(() => {
    if (pendingSearchFocus && mode === "players") {
      playerSearchRef.current?.focus();
      setPendingSearchFocus(false);
    }
  }, [pendingSearchFocus, mode]);

  // Prune/refresh the Recent players list against the live DB whenever the
  // Players view opens (and once connected): drops entries merged or purged
  // away and collapses duplicates that now resolve to the same player, so the
  // list can't show stale rows (e.g. pre-merge Karpov variants). See reconcile.
  useEffect(() => {
    if (mode === "players" && status === "connected") void reconcileRecentPlayers();
  }, [mode, status, reconcileRecentPlayers]);

  // Entering the Players view with nothing selected: auto-select the most
  // recent player so the board area isn't empty. The recent list on the left
  // stays available for switching; skipped during a prep-context flow.
  useEffect(() => {
    if (mode === "players" && !prepContext && !selectedPlayer && recentPlayers.length > 0) {
      void handleSelectRecent(recentPlayers[0]);
    }
  }, [mode, prepContext, selectedPlayer, recentPlayers]);


  return (
    <div className={`flex flex-col h-screen bg-surface text-on-surface${scheme === "light" ? " light" : ""}${hc ? " hc" : ""}`}>
      {/* Header — M3 Expressive top app bar */}
      {/* Labels never wrap ("My games" on two lines); a window too narrow
          for them all scrolls the bar sideways rather than squeeze them. */}
      <header className="flex items-center justify-between gap-4 px-4 h-14 bg-surface-container shrink-0 overflow-x-auto">
        <span className="text-title-lg tracking-tight shrink-0">LPDO</span>
        <div className="flex items-center gap-3 shrink-0">
          {/* Icon buttons — circular with state-layer overlays */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              disabled={step === 0}
              className="w-8 h-8 inline-flex items-center justify-center rounded-full text-on-surface-variant text-label-md hover:bg-on-surface/8 active:bg-on-surface/12 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors duration-short3 ease-standard"
              title="Decrease font size"
            >A−</button>
            <button
              onClick={() => setStep((s) => Math.min(max, s + 1))}
              disabled={step === max}
              className="w-8 h-8 inline-flex items-center justify-center rounded-full text-on-surface-variant text-label-md hover:bg-on-surface/8 active:bg-on-surface/12 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors duration-short3 ease-standard"
              title="Increase font size"
            >A+</button>
            <button
              onClick={toggleScheme}
              className="w-8 h-8 inline-flex items-center justify-center rounded-full text-on-surface-variant text-label-md hover:bg-on-surface/8 active:bg-on-surface/12 transition-colors duration-short3 ease-standard"
              title={scheme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >{scheme === "dark" ? "☀" : "☾"}</button>
            <button
              onClick={toggleHc}
              className={`w-8 h-8 inline-flex items-center justify-center rounded-full transition-colors duration-short3 ease-standard ${
                hc
                  ? "bg-primary text-on-primary"
                  : "text-on-surface-variant hover:bg-on-surface/8 active:bg-on-surface/12"
              }`}
              title="Toggle high contrast"
            >
              {/* Half-filled circle — the standard "contrast" glyph, as a crisp
                  SVG so it's legible at this size (the ◑ character rendered tiny). */}
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
                <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" />
              </svg>
            </button>
          </div>

          {/* Segmented mode switcher — outlined pill. The same places, in the
              same order, as the cards on Home. "My games" is not a mode of its
              own: it is Players with the profile player picked, and lights up
              (instead of Players) while that player is the one shown. */}
          <div className="shrink-0 inline-flex items-center h-9 rounded-full border border-outline overflow-hidden">
            {NAV.map(([m, label]) => {
              const active = m === "mygames" ? onMyGames : m === "players" ? mode === "players" && !onMyGames : mode === m;
              const disabled = m === "mygames" && myPlayer === null;
              return (
                <button
                  key={m}
                  onClick={() => (m === "mygames" ? void handleMyGames() : setMode(m))}
                  disabled={disabled}
                  title={disabled ? "Set your player on the Home page first" : undefined}
                  className={`px-3.5 h-full text-label-lg whitespace-nowrap transition-colors duration-short3 ease-standard ${
                    active
                      ? "bg-secondary-container text-on-secondary-container"
                      : disabled
                      ? "text-on-surface/38 cursor-not-allowed"
                      : "text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Filled button — primary action */}
          <button
            onClick={() => setShowAddGame(true)}
            className="shrink-0 inline-flex items-center h-9 px-4 rounded-full bg-primary text-on-primary text-label-lg whitespace-nowrap hover:brightness-110 active:brightness-95 transition-all duration-short3 ease-standard"
            title="Add games to the database — from scratch, paste, or PGN file"
          >+ Add games</button>

          {/* Filled tonal button — secondary action. Toggles the full-screen
              Maintenance view (a mode, not a modal). */}
          <button
            onClick={() => { setMode("maintenance"); refreshServerStatus(); }}
            className={`shrink-0 inline-flex items-center h-9 px-4 rounded-full text-label-lg whitespace-nowrap transition-all duration-short3 ease-standard ${
              mode === "maintenance"
                ? "bg-secondary text-on-secondary"
                : "bg-secondary-container text-on-secondary-container hover:brightness-110"
            }`}
            title="Database maintenance"
          >Maintenance</button>

          {/* A background job finishing (e.g. an onboarding import) can create or
              populate collections and change the game/player counts — refresh the
              collection list and Home tiles so the player-filter dropdown and
              stats don't sit stale until the next 30-min poll. */}
          <ActivityIndicator onSettled={() => { refreshCollections(); refreshServerStatus(); }} />
          <StatusBadge status={status} />
        </div>
      </header>

      {showUpdate && updateState && (
        <UpdateBanner state={updateState} onDismiss={dismissUpdate} />
      )}
      <EngineUpdateBanner serverVersion={status === "connected" ? info?.version ?? null : null} />

      {/* Body */}

      {/* Local view — works without server, always mounted.
          Files | games | board as sibling panels, with the same collapse
          affordance as the other pages: « in the panel header, » on the strip.
          Both lists stay mounted while collapsed — the browser keeps its
          directory, and the game list is what reports the file's game count. */}
      <div className={mode !== "local" ? "hidden" : "flex flex-1 overflow-hidden"}>
        <div className="flex-1 min-w-0 min-h-0 p-1.5">
          <Group resizeTargetMinimumSize={hitTarget}
            orientation="horizontal"
            className="h-full w-full flex"
            defaultLayout={pgnDefaultLayout}
            onLayoutChanged={pgnLayout.onLayoutChanged}
            onLayoutChange={pgnRz.onLayout}
          >
            <Panel
              id="files"
              defaultSize="16"
              minSize={filesCollapsed ? "2" : (pgnRz.floor("files") ?? "11")}
              maxSize={filesCollapsed ? "2" : "34"}
            >
              <div className="h-full flex flex-col overflow-hidden bg-surface-container-low border border-outline/40 rounded-md">
                {filesCollapsed ? (
                  <button
                    onClick={(e) => { const el = e.currentTarget; setFilesOut((v) => (v ? null : el)); }}
                    className="flex-1 flex flex-col items-center gap-2 pt-3 text-on-surface-variant hover:text-on-surface hover:bg-on-surface/4 transition-colors duration-short3 ease-standard"
                    title="Show files"
                  >
                    <span className="text-body-md">»</span>
                    <span className="text-label-sm uppercase tracking-wider" style={{ writingMode: "vertical-rl" }}>Files</span>
                  </button>
                ) : (<div className="px-3 py-2 flex items-center justify-between border-b border-outline/40">
                    <span className="text-label-md text-on-surface-variant uppercase tracking-wider">Files</span>
                    <PinButton pinned onClick={() => setFilesCollapsed(true)} title="Unpin: fold the files to a strip" />
                  </div>)}
                {/* One browser at a time — here, or out in the flyout. */}
                {!filesOut && (
                  <div className={filesCollapsed ? "hidden" : "flex-1 min-h-0 overflow-hidden flex flex-col"}>
                    <DirectoryBrowser
                      selectedFile={localSelectedFile}
                      onSelectFile={(path) => { setLocalSelectedFile(path); setLocalSelectedGame(null); setLocalGameCount(null); }}
                      recentFiles={recentPgnFiles}
                    />
                  </div>
                )}
                {filesOut && (
                  <Flyout anchor={filesOut} label="Files" onClose={() => setFilesOut(null)}>
                    <div className="h-full flex flex-col overflow-hidden bg-surface-container-low border border-outline/40 rounded-md">
                      <div className="px-3 py-2 flex items-center gap-1 border-b border-outline/40">
                        <span className="flex-1 text-label-md text-on-surface-variant uppercase tracking-wider">Files</span>
                        <PinButton pinned={false} onClick={() => { setFilesOut(null); setFilesCollapsed(false); }} title="Keep the files open beside the games" />
                        <button onClick={() => setFilesOut(null)} className="h-7 px-2 inline-flex items-center rounded-full text-on-surface-variant hover:bg-on-surface/8 text-body-md" title="Hide files">«</button>
                      </div>
                      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                        <DirectoryBrowser
                          selectedFile={localSelectedFile}
                          onSelectFile={(path) => { setLocalSelectedFile(path); setLocalSelectedGame(null); setLocalGameCount(null); setFilesOut(null); }}
                          recentFiles={recentPgnFiles}
                        />
                      </div>
                    </div>
                  </Flyout>
                )}
              </div>
            </Panel>

            <Separator className={vHandle} {...pgnRz.separator(0)} />

            {showPgnGamesPanel && (
              <Panel
                id="games"
                defaultSize="20"
                minSize={gameListCollapsed ? "2" : (pgnRz.floor("games") ?? "12")}
                maxSize={gameListCollapsed ? "2" : "40"}
              >
                <div className="h-full flex flex-col overflow-hidden bg-surface-container-low border border-outline/40 rounded-md">
                  {gameListCollapsed ? (
                    <button
                      onClick={() => setGameListCollapsed(false)}
                      className="flex-1 flex flex-col items-center gap-2 pt-3 text-on-surface-variant hover:text-on-surface hover:bg-on-surface/4 transition-colors duration-short3 ease-standard"
                      title="Show games"
                    >
                      <span className="text-body-md">»</span>
                      <span className="text-label-sm uppercase tracking-wider" style={{ writingMode: "vertical-rl" }}>Games</span>
                    </button>
                  ) : (<div className="px-3 py-2 flex items-center justify-between border-b border-outline/40">
                      <span className="text-label-md text-on-surface-variant uppercase tracking-wider">Games</span>
                      <button onClick={() => setGameListCollapsed(true)} className="h-7 px-2 inline-flex items-center rounded-full text-on-surface-variant hover:bg-on-surface/8 text-body-md" title="Hide games">«</button>
                    </div>)}
                  <div className={gameListCollapsed ? "hidden" : "flex-1 min-h-0 overflow-hidden flex flex-col"}>
                    <LocalGameList
                      filePath={localSelectedFile!}
                      selectedId={localSelectedGame?.id ?? null}
                      onSelect={setLocalSelectedGame}
                      onGameCount={(count) => {
                        setLocalGameCount(count);
                        // Track files that actually parsed (count > 0) so the
                        // empty-state chips reflect "files I've successfully opened".
                        if (localSelectedFile) addRecentPgnFile(localSelectedFile, count);
                      }}
                    />
                  </div>
                </div>
              </Panel>
            )}
            {showPgnGamesPanel && <Separator className={vHandle} {...pgnRz.separator(1)} />}

            <Panel id="board" defaultSize="64" minSize={pgnRz.floor("board") ?? "30"}>
        <div className="h-full flex overflow-hidden">
          {localSelectedGame ? (
            <GameBoard game={localSelectedGame} pgn={localSelectedGame.pgn} />
          ) : localSelectedFile ? (
            <div className="flex-1 flex items-center justify-center text-on-surface-variant text-body-md">
              Select a game
            </div>
          ) : recentPgnFiles.length > 0 ? (
            /* No file selected — surface recently opened PGNs as chips. */
            <div className="flex-1 overflow-y-auto bg-surface">
              <div className="max-w-3xl mx-auto px-8 py-12 space-y-3">
                <h2 className="text-label-md text-on-surface-variant uppercase tracking-wider">Recent</h2>
                <div className="flex flex-wrap gap-2">
                  {recentPgnFiles.map((f) => (
                    <button
                      key={f.path}
                      onClick={() => { setLocalSelectedFile(f.path); setLocalSelectedGame(null); setLocalGameCount(null); }}
                      title={f.path}
                      className="inline-flex items-center gap-2 h-9 px-4 rounded-full bg-tertiary-container text-on-tertiary-container text-label-md hover:brightness-110 active:brightness-95 transition-all duration-short3 ease-standard"
                    >
                      <span>{basename(f.path)}</span>
                      <span className="text-label-sm opacity-70">
                        {f.gameCount.toLocaleString()} {f.gameCount === 1 ? "game" : "games"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-on-surface-variant text-body-md">
              Browse to a PGN file
            </div>
          )}
        </div>
            </Panel>
          </Group>
        </div>
      </div>

      {/* Home view — server-independent welcome screen */}
      {mode === "home" && (
        <HomeEmptyState
          status={info}
          onMyGames={handleMyGames}
          onSearchPlayer={() => { setMode("players"); setPendingSearchFocus(true); }}
          onOpenTournament={() => setMode("prep")}
          onOpenRepertoire={() => setMode("repertoire")}
          onOpenRecent={() => setMode("recent")}
          onOpenGames={() => setMode("games")}
          onOpenAnalysis={() => setMode("analysis")}
          onBrowseLocal={() => setMode("local")}
          onRunWizard={() => setShowSetup(true)}
        />
      )}

      {/* Maintenance view — full-screen, server-status aware. Mutations inside
          re-poll status (and refresh open game lists) via onMutated. */}
      {mode === "recent" && (
        <RecentGamesPage
          onOpenChapter={(chapterId, key, moves) => {
            setRepertoireOpen((r) => ({ chapterId, key, moves, seq: (r?.seq ?? 0) + 1 }));
            setMode("repertoire");
          }}
          onOpenGame={openManyInAnalysis}
        />
      )}
      {mode === "study" && status === "connected" && (
        <StudyPage onOpenGame={openManyInAnalysis} onMyGames={myPlayer ? () => void handleMyGames() : undefined} />
      )}
      {mode === "maintenance" && (
        <MaintenancePanel
          onRunWizard={() => setShowSetup(true)}
          status={info}
          connection={status}
          onMutated={() => { refreshServerStatus(); onGameMutated(); }}
        />
      )}

      {(status === "disconnected" || status === "unauthorized") && (mode === "players" || mode === "prep" || mode === "games" || mode === "analysis" || mode === "repertoire" || mode === "study") ? (
        <div className="flex-1 flex items-center justify-center bg-surface-dim">
          {/* M3 outlined card — Expressive uses xl (28px) corners */}
          <div className="max-w-md p-8 rounded-xl bg-surface-container-high text-center space-y-3">
            {status === "unauthorized" ? (
              <>
                <div className="text-headline-sm text-on-surface">The server rejected the access token</div>
                <div className="text-body-md text-on-surface-variant">
                  The server is reachable but requires a valid access token. Enter the
                  value from its <code className="bg-surface-container-highest text-on-surface px-2 py-0.5 rounded-sm">access-token</code>{" "}
                  file under <span className="text-on-surface">Maintenance → Others → Server connection</span>.
                </div>
              </>
            ) : !isDefaultServer() ? (
              <>
                <div className="text-headline-sm text-on-surface">No server reachable at {serverUrl()}</div>
                <div className="text-body-md text-on-surface-variant">
                  Check the address under <span className="text-on-surface">Maintenance → Others → Server connection</span>,
                  that the server machine is running, that its server has network access
                  enabled, and that its firewall allows the port.
                </div>
                <button
                  onClick={() => { void openUrl("https://github.com/specure/lpdo/blob/main/docs/remote-server.md"); }}
                  className="h-9 px-4 rounded-full bg-secondary-container text-on-secondary-container text-label-md hover:brightness-110 transition-all duration-short3 ease-standard"
                >
                  How to set up a remote server
                </button>
              </>
            ) : (
              <>
                <div className="text-headline-sm text-on-surface">LPDO server not reachable</div>
                <div className="text-body-md text-on-surface-variant">
                  The app connects to the LPDO server, which runs as a background
                  service. Make sure it's running — on Linux:{" "}
                  <code className="bg-surface-container-highest text-on-surface px-2 py-0.5 rounded-sm">sudo systemctl start lpdo-server</code>
                  {" "}— or install the LPDO server if it isn't installed. For a server
                  on another machine, check the address under{" "}
                  <span className="text-on-surface">Maintenance → Others → Server connection</span>.
                </div>
              </>
            )}
          </div>
        </div>
      ) : (mode === "players" || mode === "prep") ? (
        <>
          {/* Prep view — always mounted to preserve state, hidden when not active */}
          <div className={mode !== "prep" ? "hidden" : "flex flex-1 overflow-hidden"}>
            <PrepView
              onOpponentsReady={(ctx) => {
                setPrepContext(ctx);
                setMode("players");
              }}
              onShowGame={handleShowGameInPlayers}
            />
          </div>

          {/* Players view — always mounted, hidden when prep is active.
              Read-only analysis layout (#219) scoped to the selected player, with
              a collapsible player list on the left (filters collapse inside it). */}
          <div className={mode === "prep" ? "hidden" : "flex flex-1 overflow-hidden"}>
            {/* Collapsible player list (prep opponents or normal search). When
                expanded it is handed to GamesPage as the mosaic's first panel, so
                its divider resizes it against the filters and nothing else; a
                group of its own here would rescale the whole mosaic instead. */}
            {playersCollapsed && (
              <button
                onClick={() => setPlayersCollapsed(false)}
                className="w-8 shrink-0 flex flex-col items-center gap-2 pt-3 bg-surface-container-low border-r border-outline/40 text-on-surface-variant hover:text-on-surface hover:bg-on-surface/4 transition-colors duration-short3 ease-standard"
                title="Show players"
              >
                <span className="text-body-md">»</span>
                <span className="text-label-sm uppercase tracking-wider" style={{ writingMode: "vertical-rl" }}>Players</span>
              </button>
            )}
            {(() => {
              const playersRail = playersCollapsed ? null : (
              <div className="h-full overflow-hidden flex flex-col bg-surface-container-low border border-outline/40 rounded-md">
                <div className="px-3 py-2 flex items-center justify-between border-b border-outline/40">
                  <span className="text-label-md text-on-surface-variant uppercase tracking-wider">{prepContext ? "Opponents" : "Players"}</span>
                  <button onClick={() => setPlayersCollapsed(true)} className="h-7 px-2 inline-flex items-center rounded-full text-on-surface-variant hover:bg-on-surface/8 text-body-md" title="Hide players">«</button>
                </div>
                {prepContext ? (
                  <PrepPlayerList
                    context={prepContext}
                    onSelectPlayer={handleSelectPlayer}
                    onBack={() => { setPrepContext(null); setMode("prep"); }}
                    onClose={() => setPrepContext(null)}
                  />
                ) : (
                  <PlayerList
                    selectedId={selectedPlayer?.id ?? null}
                    selectedIds={selectedPlayer ? [selectedPlayer.id, ...selectedExtras.map((p) => p.id)] : []}
                    onSelect={handleSelectPlayer}
                    onSelectRecent={handleSelectRecent}
                    inputRef={playerSearchRef}
                    recentPlayers={recentPlayers}
                    onRemoveRecent={removeRecentPlayer}
                    reloadKey={playerReloadKey}
                    collectionId={scopeCollectionId}
                  />
                )}
              </div>
              );
              return (
            <>
            {/* Analysis mosaic scoped to the selected player, under a slim row
                carrying the per-player tools (profile, merge). */}
            {selectedPlayer ? (
              <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                <div className="shrink-0 px-3 py-1.5 flex items-center gap-2 border-b border-outline/40 bg-surface-container-low">
                  <span className="text-label-lg text-on-surface truncate">{selectedPlayer.name}</span>
                  <button
                    onClick={() => setProfilePlayer(selectedPlayer)}
                    className={playerChip}
                    title="FIDE profile, rating history and activity"
                  >
                    Profile
                  </button>
                  {selectedExtras.length > 0 ? (
                    <button onClick={() => setMergeOpen(true)} className={playerChip}>
                      Merge these {selectedExtras.length + 1} players…
                    </button>
                  ) : (
                    <span className="text-label-md text-on-surface-variant truncate">
                      Ctrl-click a second player to merge duplicates
                    </span>
                  )}
                </div>
                <GamesPage
                  player={selectedPlayer}
                  scopePublicOnly={scopePublicOnly}
                  scopeCollectionId={scopeCollectionId}
                  scopeIncludeDeleted={scopeIncludeDeleted}
                  collections={collectionsList}
                  onCollectionChange={setScopeCollectionId}
                  onOpenInAnalysis={openInAnalysis}
                  onOpenManyInAnalysis={openManyInAnalysis}
                  analysisCapacity={ANALYSIS_TAB_CAP}
                  reloadKey={gameMutationKey}
                  leadingPanel={playersRail}
                  leadingPanelSize={13}
                />
              </div>
            ) : (
              <>
                {/* As wide as beside a player's games (what was dragged last, else
                    the default), so picking a player doesn't move it. */}
                {playersRail && <div className="shrink-0 p-1.5" style={{ width: `${Number(localStorage.getItem(PLAYERS_RAIL_KEY)) || 13}%` }}>{playersRail}</div>}
                <div className="flex-1 flex items-center justify-center text-on-surface-variant text-body-md">
                  {prepContext ? "Select an opponent to view their games" : "Search for a player"}
                </div>
              </>
            )}
            </>
              );
            })()}
          </div>
        </>
      ) : mode === "games" ? (
        <GamesPage
          scopePublicOnly={scopePublicOnly}
          scopeCollectionId={scopeCollectionId}
          scopeIncludeDeleted={scopeIncludeDeleted}
          collections={collectionsList}
          onCollectionChange={setScopeCollectionId}
          onOpenInAnalysis={openInAnalysis}
          onOpenManyInAnalysis={openManyInAnalysis}
          analysisCapacity={ANALYSIS_TAB_CAP}
        />
      ) : mode === "repertoire" ? (
        <RepertoirePage onOpenGame={openManyInAnalysis} open={repertoireOpen} onOpened={() => setRepertoireOpen(null)} />
      ) : mode === "analysis" ? (
        <AnalysisPage
          tabs={analysisTabs}
          activeKey={activeAnalysisKey}
          onActivate={setActiveAnalysisKey}
          onClose={closeAnalysisTab}
          onCloseMany={closeAnalysisTabs}
          onMove={moveAnalysisTab}
          capacity={ANALYSIS_TAB_CAP}
          onOpenGame={openManyInAnalysis}
          onTabState={updateAnalysisTab}
          onGameMutated={onGameMutated}
          onOpenProfile={setProfilePlayer}
          onOpenRepertoire={openRepertoireChapter}
        />
      ) : null}
      {profilePlayer && (
        <PlayerProfileModal
          player={profilePlayer}
          onClose={() => setProfilePlayer(null)}
          onPlayersMerged={handlePlayersMerged}
        />
      )}
      {mergeOpen && mergeKeep && selectedExtras.length > 0 && (
        <MergePlayersDialog
          initialKeep={mergeKeep}
          initialDrops={mergeGroup.filter((p) => p.id !== mergeKeep.id)}
          onClose={() => setMergeOpen(false)}
          onMerged={handlePlayersMerged}
        />
      )}
      {/* Each of these dialogs can mutate database contents (import/dedup/purge),
          so re-poll status on close so the Home Database section + empty-DB CTA
          reflect the new state without waiting for the 30-min polling tick. */}
      {showSetup && (
        <SetupWizard
          onClose={() => { setShowSetup(false); refreshServerStatus(); }}
          onFinish={() => { setShowSetup(false); refreshServerStatus(); setMode("home"); }}
        />
      )}
      {showAddGame && (
        <AddGameDialog
          onClose={() => { setShowAddGame(false); refreshServerStatus(); }}
          onImported={onGameMutated}
        />
      )}
    </div>
  );
}
