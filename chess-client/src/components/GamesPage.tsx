import { startTransition, useEffect, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { Chess } from "chess.js";
import { GameSummary, MoveStats, PlayerInfo } from "../types";
import PlayerPicker from "./PlayerPicker";
import PositionBoard from "./PositionBoard";
import PositionMoves from "./PositionMoves";
import type { MenuEntry } from "./games/GameMoreMenu";
import PrintDialog, { ExportableGame } from "./games/PrintDialog";
import { fetchPgns, savePgnFile } from "../lib/exportPgn";
import GamePreview from "./games/GamePreview";
import CloudEngine, { pvString } from "./CloudEngine";
import { useNeighbourResize, usePanelLayout, hitTarget } from "../lib/panelResize";
import { useGamePgn } from "../lib/useGamePgn";
import { EMPTY_PLAYER_VIEW, loadPlayerViewState, savePlayerViewState } from "../lib/playerViewState";
import { useArrowToggles, type CombinedMove } from "./HintArrows";
import { useShowEngineGames } from "../lib/engineGames";
import { STUDY_CHANGED, addToStudy, getStudyBoard, stageMark, type Stage } from "../lib/study";

// The Games page: a DB-wide analysis layout with every panel visible at once
// (#219). Six areas — A main position board, B opening-explorer moves, C engine
// (placeholder), D game list, E mini board of the selected game, F its compact
// move list — plus a collapsible filter rail. Read-only: editing lives on the
// future Analysis page (#220). The explorer (A+B) and the selected game (E+F)
// are independent contexts.

type ColorFilter = "any" | "white" | "black";
const PAGE = 100;
const OPPOSITE: Record<ColorFilter, ColorFilter> = { any: "any", white: "black", black: "white" };

const fromISO = (y: string) => (/^\d{4}$/.test(y) ? `${y}-01-01` : y);
const toISO = (y: string) => (/^\d{4}$/.test(y) ? `${y}-12-31` : y);

/** FEN after playing a SAN move sequence (empty = starting position). */
function fenFromMoves(moves: string[]): string {
  const chess = new Chess();
  for (const mv of moves) {
    try { chess.move(mv); } catch { break; }
  }
  return chess.fen();
}

// Games-page state that should survive leaving and returning to the page (and a
// restart) — the analysed line + applied filters. Persisted to localStorage; only
// for the Games page — the player-scoped Players view remembers its view per
// player instead (lib/playerViewState).
const GAMES_STATE_KEY = "gamesPageState";
interface PersistedGamesState {
  p1: PlayerInfo | null; p1Color: ColorFilter; p2: PlayerInfo | null; p2Color: ColorFilter;
  event: string; dateFrom: string; dateTo: string; filtersCollapsed: boolean;
  line: string[]; ply: number;
  selectedGame: GameSummary | null; selectedPly: number;
}
function loadGamesState(): Partial<PersistedGamesState> | null {
  try { const raw = localStorage.getItem(GAMES_STATE_KEY); return raw ? (JSON.parse(raw) as Partial<PersistedGamesState>) : null; } catch { return null; }
}

interface Props {
  scopePublicOnly: boolean;
  scopeCollectionId: number | null;
  scopeIncludeDeleted: boolean;
  /** Players mode: locks Player 1 to this player (chosen via the external player
   *  list) and scopes the games + explorer to them. Undefined on the Games page. */
  player?: PlayerInfo | null;
  /** Open the selected game in the editable Analysis board (#220). */
  onOpenInAnalysis?: (game: GameSummary) => void;
  /** Open several games there at once (Ctrl-click picks them). Resolves to
   *  how many would not fit — then nothing was opened — or 0. */
  onOpenManyInAnalysis?: (games: GameSummary[]) => Promise<number>;
  /** How many games the Analysis board holds, for the message when it is full. */
  analysisCapacity?: number;
  /** Available collections + a setter, to offer a collection filter in the rail. */
  collections?: { id: number; name: string; game_count: number }[];
  onCollectionChange?: (id: number | null) => void;
  /** Bump to re-run the games query — the rows changed underneath us (a merge
   *  moved games onto this player, an import added some). */
  reloadKey?: number;
  /** A rail the host wants as the first panel of the mosaic (the Players page's
   *  player list). It joins this panel group rather than nesting outside it, so
   *  dragging its divider resizes only it and the filters — a group of its own
   *  would rescale everything in here instead. */
  leadingPanel?: ReactNode;
  leadingPanelSize?: number;
}

// Dates are stored PGN-style with unknown parts as "??" ("2026-03-??"): show only
// the known part.
function displayDate(date: string | null): string {
  return date?.replace(/-?\?\?.*$/, "") ?? "";
}

// "?" and "-" are PGN for an unknown round.
function displayRound(round: string | null | undefined): string {
  return round && round !== "?" && round !== "-" ? round : "";
}

/** Where the players list's width (a percentage) is kept. */
export const PLAYERS_RAIL_KEY = "players-rail-size";

export default function GamesPage({ scopePublicOnly, scopeCollectionId, scopeIncludeDeleted, player, onOpenInAnalysis, onOpenManyInAnalysis, analysisCapacity, collections, onCollectionChange, reloadKey, leadingPanel, leadingPanelSize = 14 }: Props) {
  // Engine games counted or not (#296): one setting shared with Analysis.
  const [showEngines, setShowEngines] = useShowEngineGames();
  // A time class (#90): "" for all; "none" for games without a time control.
  const [timeClass, setTimeClass] = useState("");
  // The Study board's games only: "progress" (on it), "analysed" (done).
  const [studyFilter, setStudyFilter] = useState("");
  // Each game's place on the Study board, for the list's marks.
  const [studyMarks, setStudyMarks] = useState<Map<number, Stage>>(new Map());
  useEffect(() => {
    let live = true;
    const load = () => void getStudyBoard(true)
      .then((b) => { if (live) setStudyMarks(new Map(b.cards.map((c) => [c.id, c.stage]))); })
      .catch(() => { /* an older server: no marks */ });
    load();
    window.addEventListener(STUDY_CHANGED, load);
    return () => { live = false; window.removeEventListener(STUDY_CHANGED, load); };
  }, [reloadKey]);
  const playerScoped = player !== undefined;
  // Restore the Games page's last analysed line + filters (once, on mount). Never
  // for the player-scoped view — that always locks to the externally-chosen player.
  const restored = useRef<Partial<PersistedGamesState> | null>(playerScoped ? null : loadGamesState()).current;
  // The Players view instead starts from what it last showed for this player.
  // Read here, on mount, not only in the player effect below: the very first
  // render then already has the player's colour, so the effect that clears the
  // line under "Any" (it runs on mount too) can't wipe a restored line.
  const savedView = useRef(playerScoped && player ? loadPlayerViewState(player.id) : null).current;
  const initial: Partial<PersistedGamesState> | null = restored ?? savedView;
  // ── Filters ───────────────────────────────────────────────────────────────
  const [p1, setP1] = useState<PlayerInfo | null>(player ?? restored?.p1 ?? null);
  const [p1Color, setP1Color] = useState<ColorFilter>(initial?.p1Color ?? "any");
  const [p2, setP2] = useState<PlayerInfo | null>(initial?.p2 ?? null);
  const [p2Color, setP2Color] = useState<ColorFilter>(initial?.p2Color ?? "any");
  const [eventInput, setEventInput] = useState(initial?.event ?? "");
  const [dateFromInput, setDateFromInput] = useState(initial?.dateFrom ?? "");
  const [dateToInput, setDateToInput] = useState(initial?.dateTo ?? "");
  const [event, setEvent] = useState(initial?.event ?? "");
  const [dateFrom, setDateFrom] = useState(initial?.dateFrom ?? "");
  const [dateTo, setDateTo] = useState(initial?.dateTo ?? "");
  const [filtersCollapsed, setFiltersCollapsed] = useState(restored?.filtersCollapsed ?? true);

  // ── Game list (infinite scroll) ─────────────────────────────────────────────
  const [games, setGames] = useState<GameSummary[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const queryToken = useRef(0);
  // The offset of the page being (or last) fetched by loadMore: two scroll
  // events before the next render — a held ↓ — must not fetch it twice.
  const moreFrom = useRef(-1);
  const scrollRef = useRef<HTMLDivElement>(null);

  // ── Opening explorer (A + B), always on ─────────────────────────────────────
  // Cursor model: `line` is the full explored line, `ply` the current depth. The
  // active sequence (board position, filters, move-stats) is line[0..ply]. Back/
  // forward just move the cursor; clicking a new move from B branches from here.
  const [line, setLine] = useState<string[]>(initial?.line ?? []);
  const [ply, setPly] = useState(initial?.ply ?? 0);
  const moveSequence = line.slice(0, ply);
  function appendMove(mv: string) {
    setLine((prev) => (prev[ply] === mv ? prev : [...prev.slice(0, ply), mv]));
    setPly((p) => p + 1);
  }
  // Play a whole line prefix from the current position (clicking a move inside a
  // displayed engine line jumps to the position after that move).
  function appendLine(sans: string[]) {
    const clean = sans.map((s) => s.replace(/[+#]+$/, ""));
    setLine((prev) => [...prev.slice(0, ply), ...clean]);
    setPly((p) => p + clean.length);
  }
  const [moveStats, setMoveStats] = useState<MoveStats[]>([]);
  // The board's arrows: the engines' moves (from the Engine panel) and which
  // arrows show (see HintArrows).
  const [engineMoves, setEngineMoves] = useState<CombinedMove[]>([]);
  const arrowToggles = useArrowToggles("games");
  const [movesLoading, setMovesLoading] = useState(false);
  const movesAbortRef = useRef<AbortController | null>(null);

  // ── Selected game (E + F), independent of the explorer ──────────────────────
  const [selectedGame, setSelectedGame] = useState<GameSummary | null>(initial?.selectedGame ?? null);
  // Further games picked with Ctrl-click, to open on the Analysis board in one
  // go. Not remembered across visits: a stack of games is built and used.
  const [extras, setExtras] = useState<GameSummary[]>([]);
  const [analysisNote, setAnalysisNote] = useState<string | null>(null);
  useEffect(() => { setAnalysisNote(null); }, [selectedGame?.id, extras.length]);
  /** A click previews that game alone; Ctrl-click adds or removes one;
   *  Shift-click takes the run from the previewed game to this one. */
  function pickGame(game: GameSummary, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    if (e.shiftKey && selectedGame) {
      const from = games.findIndex((g) => g.id === selectedGame.id);
      const to = games.findIndex((g) => g.id === game.id);
      if (from >= 0 && to >= 0) {
        const [a, b] = from <= to ? [from, to] : [to, from];
        const run = games.slice(a, b + 1).filter((g) => g.id !== selectedGame.id);
        setExtras((prev) => (e.ctrlKey || e.metaKey ? [...prev, ...run.filter((g) => !prev.some((p) => p.id === g.id))] : run));
        return;
      }
    }
    const additive = e.ctrlKey || e.metaKey;
    if (!additive || !selectedGame || selectedGame.id === game.id) {
      setSelectedGame(game);
      setExtras([]);
      return;
    }
    setExtras((prev) => (prev.some((g) => g.id === game.id) ? prev.filter((g) => g.id !== game.id) : [...prev, game]));
  }
  // The selected games — one or several — can be printed or exported from
  // the preview's More menu, in the order the list shows them.
  const [printGames, setPrintGames] = useState<{ games: ExportableGame[]; primary: "print" | "save" } | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);
  useEffect(() => {
    if (!exportNote) return;
    const t = window.setTimeout(() => setExportNote(null), 4000);
    return () => window.clearTimeout(t);
  }, [exportNote]);
  const selectedInOrder = () => {
    const ids = new Set([selectedGame?.id, ...extras.map((g) => g.id)]);
    const inList = games.filter((g) => ids.has(g.id));
    // A selected game scrolled out of a reloaded list still counts.
    return [...inList, ...[selectedGame, ...extras].filter((g): g is GameSummary => !!g && !inList.some((x) => x.id === g.id))];
  };
  async function printSelected(primary: "print" | "save") {
    const list = selectedInOrder();
    try {
      const pgns = await fetchPgns(list.map((g) => g.id));
      setPrintGames({ games: list.map((g, i) => ({ ...g, pgn: pgns[i] })), primary });
    } catch (e) {
      setExportNote(`Could not load the games: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  async function exportSelectedPgn() {
    const list = selectedInOrder();
    try {
      const pgns = await fetchPgns(list.map((g) => g.id));
      if (await savePgnFile(list, pgns.filter((p): p is string => p !== null))) {
        setExportNote(list.length === 1 ? "Game saved as PGN" : `${list.length} games saved as PGN`);
      }
    } catch (e) {
      setExportNote(`Could not export: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const n = extras.length + 1;
  // The selected games not on the Study board yet: put there.
  const notOnBoard = [selectedGame, ...extras].filter((g): g is GameSummary => !!g && !studyMarks.has(g.id));
  async function studySelected() {
    try {
      const added = await addToStudy(notOnBoard.map((g) => g.id));
      setExportNote(added === 1 ? "Added to the Study board" : `${added} games added to the Study board`);
    } catch (e) {
      setExportNote(`Not added: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const studyEntries: MenuEntry[] = notOnBoard.length === 0 ? [] : [{
    label: notOnBoard.length === 1 ? "Add to study" : `Add the ${notOnBoard.length} selected to study`,
    onClick: () => void studySelected(),
    separated: true,
    title: "Put on the Study board, under To analyse",
  }];
  const selectionEntries = extras.length === 0 ? [] : [
    { label: `Print the ${n} selected…`, onClick: () => void printSelected("print") },
    { label: `Export the ${n} selected as PDF…`, onClick: () => void printSelected("save") },
    { label: `Export the ${n} selected as PGN…`, onClick: () => void exportSelectedPgn() },
  ];
  // Opening in Analysis heads the preview's More menu (Enter and a
  // double-click in the list do it too).
  const openEntries: MenuEntry[] = !selectedGame || !onOpenInAnalysis ? [] : [
    extras.length
      ? { label: `Open the ${extras.length + 1} selected in Analysis`, onClick: () => void openInAnalysis([selectedGame, ...extras]),
          title: "Open the selected games on the editable Analysis board, this one first" }
      : { label: "Open in Analysis", onClick: () => void openInAnalysis([selectedGame]),
          title: "Open this game on the editable Analysis board (Enter). Ctrl-click other games in the list to open several at once." },
    ...(onOpenManyInAnalysis && !extras.length && games.length > 1 && games.length <= (analysisCapacity ?? 0) && !loading
      ? [{ label: `Open all ${games.length} in Analysis`, onClick: () => void openInAnalysis([selectedGame, ...games.filter((g) => g.id !== selectedGame.id)]),
           title: "Open every game in the list on the Analysis board, this one first" }]
      : []),
  ];
  async function openInAnalysis(list: GameSummary[]) {
    if (!onOpenManyInAnalysis) { if (list[0]) onOpenInAnalysis?.(list[0]); return; }
    const left = await onOpenManyInAnalysis(list);
    if (left > 0) {
      setAnalysisNote(
        `${left === list.length ? "These games do" : `${left} of these games do`} not fit: the Analysis board holds ${analysisCapacity ?? "only so many"} games at once. Close some there first.`,
      );
    }
  }
  const [selectedPly, setSelectedPly] = useState(initial?.selectedPly ?? 0);
  // Bumped when the Details panel changed the game (visibility, collections).
  const [gameReloadKey, setGameReloadKey] = useState(0);
  const { game: loadedGame, loading: gameLoading } = useGamePgn(selectedGame?.id ?? null, gameReloadKey);
  // A newly selected game starts at its first move — unless it's a restored
  // selection, which brings its move along. (This also runs on mount, where it
  // used to overwrite the Games page's restored move with 0.)
  const pendingPlyRef = useRef<{ gameId: number; ply: number } | null>(
    initial?.selectedGame ? { gameId: initial.selectedGame.id, ply: initial.selectedPly ?? 0 } : null,
  );
  useEffect(() => {
    const pending = pendingPlyRef.current;
    pendingPlyRef.current = null;
    setSelectedPly(pending && pending.gameId === selectedGame?.id ? pending.ply : 0);
  }, [selectedGame?.id]);

  // Players mode: when the externally-selected player changes, lock Player 1 to
  // them and bring back everything last shown for this player — colour filters,
  // opponent, event and dates, the explored line, the selected game and move — or
  // a clean view for a player seen for the first time. Opening a game in Analysis
  // unmounts this view, and coming back used to lose all of it.
  // `viewOwner` is whose view is on screen: saving by it, not by `player`, means a
  // player switch can never file one player's view under another.
  const [viewOwner, setViewOwner] = useState<number | null>(null);
  useEffect(() => {
    if (!playerScoped) return;
    const v = (player ? loadPlayerViewState(player.id) : null) ?? EMPTY_PLAYER_VIEW;
    setP1(player ?? null);
    setP1Color(v.p1Color); setP2(v.p2); setP2Color(v.p2Color);
    setEventInput(v.event); setEvent(v.event);
    setDateFromInput(v.dateFrom); setDateFrom(v.dateFrom);
    setDateToInput(v.dateTo); setDateTo(v.dateTo);
    setLine(v.line); setPly(v.ply);
    pendingPlyRef.current = v.selectedGame ? { gameId: v.selectedGame.id, ply: v.selectedPly } : null;
    setSelectedGame(v.selectedGame);
    setSelectedPly(v.selectedPly);
    setViewOwner(player?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player?.id]);
  useEffect(() => {
    if (!playerScoped || viewOwner === null) return;
    savePlayerViewState(viewOwner, { p1Color, p2, p2Color, event, dateFrom, dateTo, line, ply, selectedGame, selectedPly });
  }, [playerScoped, viewOwner, p1Color, p2, p2Color, event, dateFrom, dateTo, line, ply, selectedGame, selectedPly]);

  const firstMovesStr = moveSequence.join(" ");

  function setP1C(c: ColorFilter) { setP1Color(c); setP2Color(OPPOSITE[c]); }
  function setP2C(c: ColorFilter) { setP2Color(c); setP1Color(OPPOSITE[c]); }

  // Players view, two states. With a colour chosen we're analysing what this
  // player played *as* that colour: board, engine and explorer all hang off the
  // position. With no colour there is no side to explore from and no position on
  // screen, so those areas would be meaningless furniture — the view collapses
  // to the player's whole game list plus the selected-game preview.
  const listOnly = playerScoped && p1Color === "any";
  // Entering that state drops the explored line: it filters the game list, and
  // with no board on screen nothing would explain why games are missing.
  useEffect(() => {
    if (!listOnly) return;
    setLine((prev) => (prev.length ? [] : prev));
    setPly((p) => (p ? 0 : p));
  }, [listOnly]);

  useEffect(() => { const t = setTimeout(() => setEvent(eventInput), 400); return () => clearTimeout(t); }, [eventInput]);
  useEffect(() => { const t = setTimeout(() => setDateFrom(dateFromInput), 400); return () => clearTimeout(t); }, [dateFromInput]);
  useEffect(() => { const t = setTimeout(() => setDateTo(dateToInput), 400); return () => clearTimeout(t); }, [dateToInput]);

  // Persist the analysed line + filters so leaving and returning to the Games page
  // (or restarting) restores them. Not for the player-scoped view (#—).
  useEffect(() => {
    if (playerScoped) return;
    const snapshot: PersistedGamesState = {
      p1, p1Color, p2, p2Color, event, dateFrom, dateTo, filtersCollapsed, line, ply, selectedGame, selectedPly,
    };
    try { localStorage.setItem(GAMES_STATE_KEY, JSON.stringify(snapshot)); } catch { /* quota — ignore */ }
  }, [playerScoped, p1, p1Color, p2, p2Color, event, dateFrom, dateTo, filtersCollapsed, line, ply, selectedGame, selectedPly]);

  // Build the games query at a given offset (shared by first page + load-more).
  function buildParams(off: number): URLSearchParams {
    const primary = p1 ?? p2;
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(off) });
    if (primary) {
      params.set("player_id", String(primary.id));
      params.set("color", p1 ? p1Color : p2Color);
      if (p1 && p2) params.set("opponent_id", String(p2.id));
    }
    if (event) params.set("event", event);
    if (dateFrom) params.set("from", fromISO(dateFrom));
    if (dateTo) params.set("to", toISO(dateTo));
    // Only join positions once a move is played — the root is "all games".
    if (moveSequence.length > 0) params.set("fen", fenFromMoves(moveSequence));
    if (scopePublicOnly) params.set("visibility", "public");
    if (scopeCollectionId !== null) params.set("collection_id", String(scopeCollectionId));
    if (scopeIncludeDeleted) params.set("include_deleted", "true");
    if (!showEngines) params.set("exclude_engines", "true");
    if (timeClass) params.set("time_class", timeClass);
    if (studyFilter) params.set("study", studyFilter);
    return params;
  }

  // First page (reset) whenever a filter changes; further pages append on scroll.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const sig = abortRef.current.signal;
    const token = ++queryToken.current;
    moreFrom.current = -1;
    setLoading(true);
    setError(null);
    setGames([]);
    setTotal(null);

    const params = buildParams(0);
    const countParams = new URLSearchParams(params);
    countParams.set("count", "true");

    Promise.all([
      fetch(`/api/games?${params}`, { signal: sig }).then((r) => { if (!r.ok) throw new Error(`Server error ${r.status}`); return r.json() as Promise<GameSummary[]>; }),
      fetch(`/api/games?${countParams}`, { signal: sig }).then((r) => { if (!r.ok) throw new Error(`Server error ${r.status}`); return r.json() as Promise<{ count: number }>; }),
    ])
      .then(([data, { count }]) => {
        if (token !== queryToken.current) return;
        setGames(data);
        setTotal(count);
        setLoading(false);
        scrollRef.current?.scrollTo({ top: 0 });
      })
      .catch((e) => {
        if (e instanceof DOMException && e.name === "AbortError") return;
        if (token === queryToken.current) { setError(e instanceof Error ? e.message : "Failed to load games"); setLoading(false); }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p1?.id, p1Color, p2?.id, p2Color, event, dateFrom, dateTo, firstMovesStr, scopePublicOnly, scopeCollectionId, scopeIncludeDeleted, reloadKey, showEngines, timeClass, studyFilter]);

  function loadMore() {
    if (loading || loadingMore || total === null || games.length >= total || moreFrom.current === games.length) return;
    const token = queryToken.current;
    const from = games.length;
    moreFrom.current = from;
    setLoadingMore(true);
    fetch(`/api/games?${buildParams(from)}`)
      .then((r) => { if (!r.ok) throw new Error(); return r.json() as Promise<GameSummary[]>; })
      .then((data) => { if (token !== queryToken.current) return; setGames((prev) => [...prev, ...data]); })
      .catch(() => { if (moreFrom.current === from) moreFrom.current = -1; })
      .finally(() => setLoadingMore(false));
  }

  function onScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) loadMore();
  }

  // Opening-explorer move stats (all games; side-to-move is intrinsic).
  useEffect(() => {
    if (listOnly) { setMoveStats([]); setMovesLoading(false); return; }   // explorer isn't on screen
    movesAbortRef.current?.abort();
    movesAbortRef.current = new AbortController();
    setMovesLoading(true);

    const params = new URLSearchParams();
    if (firstMovesStr) params.set("first_moves", firstMovesStr);
    if (dateFrom) params.set("from", fromISO(dateFrom));
    if (dateTo) params.set("to", toISO(dateTo));
    if (scopePublicOnly) params.set("visibility", "public");
    if (scopeCollectionId !== null) params.set("collection_id", String(scopeCollectionId));
    // Scope the explorer to the selected player (their repertoire), matching the
    // game list — DB-wide only when no player is chosen.
    const primary = p1 ?? p2;
    if (primary) { params.set("player_id", String(primary.id)); params.set("color", p1 ? p1Color : p2Color); }
    if (!showEngines) params.set("exclude_engines", "true");
    if (timeClass) params.set("time_class", timeClass);

    fetch(`/api/position/moves?${params}`, { signal: movesAbortRef.current.signal })
      .then((r) => { if (!r.ok) throw new Error(); return r.json() as Promise<MoveStats[]>; })
      .then((data) => { setMoveStats(data); setMovesLoading(false); })
      .catch((e) => { if (e instanceof DOMException && e.name === "AbortError") return; setMoveStats([]); setMovesLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listOnly, firstMovesStr, dateFrom, dateTo, scopePublicOnly, scopeCollectionId, p1?.id, p1Color, p2?.id, p2Color, showEngines, timeClass]);

  // Explorer move-number prefix: White to move → "N.", Black to move → "N...".
  const moveNo = Math.floor(moveSequence.length / 2) + 1;
  const movePrefix = moveSequence.length % 2 === 0 ? `${moveNo}.` : `${moveNo}...`;
  const currentFen = fenFromMoves(moveSequence);

  const colorBtn = (active: boolean) =>
    `text-label-md h-7 px-2.5 inline-flex items-center rounded-full transition-colors duration-short3 ease-standard ${
      active ? "bg-secondary-container text-on-secondary-container" : "text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12"
    }`;
  const textInput = "h-9 px-3 rounded-sm bg-transparent text-on-surface placeholder:text-on-surface-variant text-body-sm border border-outline focus:outline-none focus:border-primary transition-colors duration-short3 ease-standard";

  function colorRow(color: ColorFilter, set: (c: ColorFilter) => void) {
    return (
      <div className="flex gap-0.5">
        {(["any", "white", "black"] as ColorFilter[]).map((c) => (
          <button key={c} onClick={() => set(c)} className={colorBtn(color === c)}>
            {c === "any" ? "Any" : c === "white" ? "W" : "B"}
          </button>
        ))}
      </div>
    );
  }

  const panel = "bg-surface-container-low border border-outline/40 rounded-md overflow-hidden flex flex-col min-h-0 min-w-0 h-full w-full";
  const anyFilter = p1 || p2 || event || dateFrom || dateTo;
  // Resizable-panel dividers: thin, transparent, highlight on hover/drag.
  const vHandle = "w-1.5 bg-transparent hover:bg-primary/30 data-[separator=active]:bg-primary/50 transition-colors";
  const hHandle = "h-1.5 bg-transparent hover:bg-primary/30 data-[separator=active]:bg-primary/50 transition-colors";

  // Resizable game-list columns. White/Black/Result/Date/Round have user-draggable
  // widths (persisted); Event fills the remainder so no space is wasted.
  type ColKey = "white" | "black" | "result" | "date" | "round";
  const COL_ORDER: ColKey[] = ["white", "black", "result", "date", "round"];
  const COL_LABEL: Record<ColKey, string> = { white: "White", black: "Black", result: "Result", date: "Date", round: "Round" };
  const COL_MIN = 36;
  const [colW, setColW] = useState<Record<ColKey, number>>(() => {
    const defaults = { white: 170, black: 170, result: 48, date: 88, round: 52 };
    // Merge over the defaults: widths saved before a column existed lack its key.
    try { const s = localStorage.getItem("gamesColWidths"); if (s) return { ...defaults, ...JSON.parse(s) }; } catch { /* ignore */ }
    return defaults;
  });
  useEffect(() => { try { localStorage.setItem("gamesColWidths", JSON.stringify(colW)); } catch { /* ignore */ } }, [colW]);
  const gridCols = `${COL_ORDER.map((k) => `${colW[k]}px`).join(" ")} minmax(0,1fr)`;
  // A divider belongs to the two columns it separates: dragging it trades width
  // between that pair and leaves every other boundary where it is — the same
  // rule the panel dividers follow. (Growing one column and letting the trailing
  // Event column absorb it used to shift every boundary to the right.) The last
  // fixed column borders Event, which is flexible and absorbs the change itself.
  function startResize(key: ColKey, e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const next = COL_ORDER[COL_ORDER.indexOf(key) + 1] as ColKey | undefined;
    const startW = colW[key];
    const startNext = next ? colW[next] : 0;
    const onMove = (ev: MouseEvent) => {
      const raw = ev.clientX - startX;
      if (next) {
        // Clamp so neither of the pair drops below the minimum; their total is
        // constant, so nothing else moves.
        const dx = Math.max(COL_MIN - startW, Math.min(raw, startNext - COL_MIN));
        setColW((w) => ({ ...w, [key]: startW + dx, [next]: startNext - dx }));
      } else {
        setColW((w) => ({ ...w, [key]: Math.max(COL_MIN, startW + raw) }));
      }
    };
    const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  // Top-level group roster, in render order — the rail(s) share it with the
  // mosaic so a divider between them resizes only that pair.
  const roster = [
    ...(leadingPanel ? ["lead"] : []),
    ...(filtersCollapsed ? [] : ["filters"]),
    ...(listOnly ? [] : ["left"]),
    "right",
  ];
  const at = (key: string) => roster.indexOf(key);
  // The rest of the row, so the defaults add up to 100. (Percentages as
  // strings: a bare number is pixels — the players list's 13 had been 13px,
  // so it opened at its minimum.)
  const rightDefault = 100 - (leadingPanel ? leadingPanelSize : 0) - (filtersCollapsed ? 0 : 18) - (listOnly ? 0 : 30);
  // Layout persistence moved from autoSaveId to explicit storage wiring in v4.
  const savedCols = usePanelLayout("games-cols-v2", roster);
  // The players list's width, kept apart: the Players page shows it without
  // this page while no player is picked.
  const cols = {
    ...savedCols,
    onLayoutChanged: (...a: Parameters<typeof savedCols.onLayoutChanged>) => {
      const lead = a[0].lead;
      if (lead) { try { localStorage.setItem(PLAYERS_RAIL_KEY, String(lead)); } catch { /* not kept */ } }
      savedCols.onLayoutChanged(...a);
    },
  };
  const leftCol = useDefaultLayout({ id: "games-leftcol", storage: localStorage });
  const rightCol = usePanelLayout("games-right", listOnly ? ["bottom"] : ["explorer", "bottom"]);
  const explorer = useDefaultLayout({ id: "games-b", storage: localStorage });
  const bottom = useDefaultLayout({ id: "games-bottom", storage: localStorage });
  const rz = useNeighbourResize(roster);
  /** Divider that follows panel `key`. */
  const after = (key: string) => rz.separator(at(key));

  return (
    <div className="flex flex-1 overflow-hidden">
      {/* ── Collapsible filter rail ─────────────────────────────────────────── */}
      {filtersCollapsed ? (
        <button
          onClick={() => setFiltersCollapsed(false)}
          className="w-8 shrink-0 flex flex-col items-center gap-2 pt-3 bg-surface-container-low border-r border-outline/40 text-on-surface-variant hover:text-on-surface hover:bg-on-surface/4 transition-colors duration-short3 ease-standard"
          title="Show filters"
        >
          <span className="text-body-md">»</span>
          <span className="text-label-sm uppercase tracking-wider" style={{ writingMode: "vertical-rl" }}>Filters</span>
          {anyFilter && <span className="w-1.5 h-1.5 rounded-full bg-primary" title="Filters active" />}
        </button>
      ) : null}

      {/* ── 6-area mosaic (resizable, nested panel groups) ────────────────────── */}
      <div className="flex-1 min-w-0 min-h-0 p-1.5">
        <Group resizeTargetMinimumSize={hitTarget} orientation="horizontal" className="h-full w-full flex" defaultLayout={cols.defaultLayout} onLayoutChanged={cols.onLayoutChanged} onLayoutChange={rz.onLayout}>

          {leadingPanel && (
            <Panel id="lead"
                   defaultSize={`${leadingPanelSize}%`}
                   minSize={rz.floor("lead") ?? "8"}
                   maxSize="30">
              {leadingPanel}
            </Panel>
          )}
          {leadingPanel && <Separator className={vHandle} {...after("lead")} />}

          {!filtersCollapsed && (
          <Panel id="filters"
                 defaultSize="18"
                 minSize={rz.floor("filters") ?? "12"}
                 maxSize="34">
        <div className="h-full flex flex-col overflow-y-auto bg-surface-container-low border border-outline/40 rounded-md">
          <div className="px-3 py-2 flex items-center justify-between border-b border-outline/40">
            <span className="text-label-md text-on-surface-variant uppercase tracking-wider">Filters</span>
            <button onClick={() => setFiltersCollapsed(true)} className="h-7 px-2 inline-flex items-center rounded-full text-on-surface-variant hover:bg-on-surface/8 text-body-md" title="Hide filters">«</button>
          </div>
          <div className="p-3 space-y-3">
            <div>
              <div className="text-label-md text-on-surface-variant mb-1.5 flex items-center justify-between">
                <span>{playerScoped ? "Player" : "Player 1"}</span> {colorRow(p1Color, setP1C)}
              </div>
              {playerScoped ? (
                <div className="px-3 py-2 rounded-sm bg-surface-container text-body-md text-on-surface truncate">{p1?.name ?? "—"}</div>
              ) : (
                <PlayerPicker label="" value={p1} onPick={setP1} excludeId={p2?.id} />
              )}
            </div>
            <div>
              <div className="text-label-md text-on-surface-variant mb-1.5 flex items-center justify-between">
                <span>{playerScoped ? "Opponent" : "Player 2"}</span> {colorRow(p2Color, setP2C)}
              </div>
              <PlayerPicker label="" value={p2} onPick={setP2} excludeId={p1?.id} />
            </div>
            <input type="text" value={eventInput} onChange={(e) => setEventInput(e.target.value)} placeholder="Event…" className={`w-full ${textInput}`} />
            <div className="flex gap-2">
              <input type="text" value={dateFromInput} onChange={(e) => setDateFromInput(e.target.value)} placeholder="From (YYYY)" className={`flex-1 min-w-0 ${textInput}`} />
              <input type="text" value={dateToInput} onChange={(e) => setDateToInput(e.target.value)} placeholder="To (YYYY)" className={`flex-1 min-w-0 ${textInput}`} />
            </div>
            {onCollectionChange && collections && (
              <div>
                <div className="text-label-md text-on-surface-variant mb-1.5">Collection</div>
                <select
                  value={scopeCollectionId ?? ""}
                  onChange={(e) => onCollectionChange(e.target.value === "" ? null : Number(e.target.value))}
                  className={`w-full ${textInput} cursor-pointer`}
                >
                  <option value="">All collections</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.game_count})</option>
                  ))}
                </select>
              </div>
            )}
            {/* The time control (#90): online games carry one; most over-the-board
                games none. */}
            <div>
              <div className="text-label-md text-on-surface-variant mb-1.5">Time control</div>
              <select value={timeClass} onChange={(e) => setTimeClass(e.target.value)} className={`w-full ${textInput} cursor-pointer`}>
                <option value="">Any</option>
                <option value="bullet">Bullet</option>
                <option value="blitz">Blitz</option>
                <option value="rapid">Rapid</option>
                <option value="classical">Classical</option>
                <option value="correspondence">Correspondence</option>
                <option value="none">No time control</option>
              </select>
            </div>
            {/* The Study board's games: on it, or done with (Analysed). */}
            <div>
              <div className="text-label-md text-on-surface-variant mb-1.5">Study</div>
              <select value={studyFilter} onChange={(e) => setStudyFilter(e.target.value)} className={`w-full ${textInput} cursor-pointer`}>
                <option value="">Any</option>
                <option value="progress">On the Study board</option>
                <option value="analysed">Analysed</option>
                <option value="any">Ever on the Study board</option>
              </select>
            </div>
            {/* Engine games (#296) — the same switch as on Analysis and the
                Players list: off, they count nowhere. */}
            <label className="flex items-center gap-2 text-body-sm text-on-surface cursor-pointer"
              title="TCEC and the like, games rated above any human, and BOT-titled players. Off, they are left out of the games and the move statistics, here and on Analysis.">
              <input type="checkbox" checked={showEngines} onChange={(e) => setShowEngines(e.target.checked)} className="accent-primary" />
              <span>Include engine games</span>
            </label>
          </div>
        </div>
          </Panel>
          )}
          {!filtersCollapsed && <Separator className={vHandle} {...after("filters")} />}

          {/* Left column: A (board) over C (engine). Dropped in the list-only
              state — panels here carry explicit id/order because the set is
              conditional, which react-resizable-panels needs to track them. */}
          {!listOnly && (
          <Panel id="left"
                 defaultSize="30"
                 minSize={rz.floor("left") ?? "16"}>
            <Group resizeTargetMinimumSize={hitTarget} orientation="vertical" className="h-full w-full flex" defaultLayout={leftCol.defaultLayout} onLayoutChanged={leftCol.onLayoutChanged}>
              {/* A — position board (board only) */}
              <Panel defaultSize="60" minSize="20">
                <div className={panel}>
                  <PositionBoard
                    moveSequence={moveSequence}
                    onBack={() => setPly((p) => Math.max(0, p - 1))}
                    onReset={() => setPly(0)}
                    moveStats={moveStats}
                    selectedMoveSan={moveStats[0]?.mv ?? null}
                    showRelatedGame={false}
                    showMoves={false}
                    onMove={appendMove}
                    engineMoves={engineMoves}
                    arrowToggles={arrowToggles}
                  />
                </div>
              </Panel>
              <Separator className={hHandle} />
              {/* C — cloud engine evaluation (#221), shared with the Analysis view */}
              <Panel defaultSize="40" minSize="12">
                <div className={panel}>
                  <CloudEngine
                    fen={currentFen}
                    history={{ startFen: new Chess().fen(), sans: moveSequence }}
                    watchLabel={moveSequence.length ? pvString(new Chess().fen(), moveSequence) : "Starting position"}
                    onPlayLine={appendLine}
                    onEngineMoves={setEngineMoves}
                  />
                </div>
              </Panel>
            </Group>
          </Panel>
          )}

          {!listOnly && <Separator className={vHandle} {...after("left")} />}

          {/* Right area: B (B1|B2) over bottom (D | E/F) */}
          <Panel id="right"
                 defaultSize={`${rightDefault}%`}
                 minSize={rz.floor("right") ?? "30"}>
            <Group resizeTargetMinimumSize={hitTarget} orientation="vertical" className="h-full w-full flex" defaultLayout={rightCol.defaultLayout} onLayoutChanged={rightCol.onLayoutChanged}>
              {/* B — the opening explorer, tied to the board's position: gone
                  with it in the list-only state. */}
              {!listOnly && (
              <Panel id="explorer" defaultSize="34" minSize="15">
                <Group resizeTargetMinimumSize={hitTarget} orientation="horizontal" className="h-full w-full flex" defaultLayout={explorer.defaultLayout} onLayoutChanged={explorer.onLayoutChanged}>
                  {/* B1 — position-related moves (the played line + nav) */}
                  <Panel defaultSize="33" minSize="15">
                    <div className={panel}>
                      <div className="p-2 h-full min-h-0">
                        <PositionMoves
                          moveSequence={moveSequence}
                          fullLine={line}
                          onBack={() => setPly((p) => Math.max(0, p - 1))}
                          onReset={() => setPly(0)}
                          onForward={() => setPly((p) => Math.min(line.length, p + 1))}
                          onEnd={() => setPly(line.length)}
                          onJumpTo={(n) => setPly(Math.max(0, Math.min(line.length, n)))}
                        />
                      </div>
                    </div>
                  </Panel>
                  <Separator className={vHandle} />
                  {/* B2 — opening-explorer moves (stats over all matching games) */}
                  <Panel defaultSize="67" minSize="20">
                    <div className={panel}>
                      {movesLoading ? (
                        <div className="p-3 text-center text-on-surface-variant text-body-sm">Loading…</div>
                      ) : moveStats.length === 0 ? (
                        <div className="p-3 text-center text-on-surface-variant text-body-sm">No moves from this position</div>
                      ) : (
                        <div className="flex-1 overflow-y-auto p-2">
                          <div className="flex items-center text-label-sm text-on-surface-variant px-2 mb-1 select-none">
                            <span className="w-24">Move</span>
                            <span className="w-20 text-right">Games</span>
                            <span className="w-10 text-right">W%</span>
                            <span className="w-10 text-right">D%</span>
                            <span className="w-10 text-right">L%</span>
                            <span className="w-16 text-right">Last</span>
                            <span className="flex-1 min-w-0 pl-2" title="The highest-rated players (2500-3400) who played this move. The cap keeps engines out.">Played by</span>
                          </div>
                          {moveStats.map((stat) => (
                            <button
                              key={stat.mv}
                              onClick={() => appendMove(stat.mv)}
                              className="w-full flex items-center text-body-sm px-2 py-1 rounded-sm text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12 transition-colors duration-short3 ease-standard"
                            >
                              <span className="w-24 font-mono truncate text-left">{movePrefix}{stat.mv}</span>
                              <span className="w-20 text-right">{stat.games.toLocaleString()}</span>
                              <span className="w-10 text-right text-success">{Math.round(stat.w_pct)}</span>
                              <span className="w-10 text-right text-on-surface-variant">{Math.round(stat.d_pct)}</span>
                              <span className="w-10 text-right text-error">{Math.round(stat.l_pct)}</span>
                              <span className="w-16 text-right text-on-surface-variant">{stat.last_played?.slice(0, 4) ?? "—"}</span>
                              <span className="flex-1 min-w-0 truncate text-left pl-2 text-on-surface-variant" title={stat.elite ?? undefined}>{stat.elite ?? ""}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </Panel>
                </Group>
              </Panel>
              )}

              {!listOnly && <Separator className={hHandle} />}

              {/* Bottom: D (game list) | E-F (mini board over move list). The
                  whole area in the list-only state. */}
              <Panel id="bottom" defaultSize={listOnly ? "100" : "66"} minSize="25">
                <Group resizeTargetMinimumSize={hitTarget} orientation="horizontal" className="h-full w-full flex" defaultLayout={bottom.defaultLayout} onLayoutChanged={bottom.onLayoutChanged}>
                  {/* D — game list (resizable columns) */}
                  <Panel defaultSize="62" minSize="25">
                    <div className={panel}>
                      <div className="px-3 py-2 shrink-0 text-label-md border-b border-outline/40 truncate" title={p1?.name}>
                        {loading ? (
                          <span className="text-on-surface-variant">Loading…</span>
                        ) : p1 ? (
                          <>
                            <span className="text-on-surface">{p1.name}{p1Color === "white" ? " (White)" : p1Color === "black" ? " (Black)" : ""}</span>
                            {total !== null && <span className="text-on-surface-variant"> · {total.toLocaleString()} game{total !== 1 ? "s" : ""}</span>}
                          </>
                        ) : (
                          <span className="text-on-surface-variant">{total !== null ? `${total.toLocaleString()} game${total !== 1 ? "s" : ""}` : ""}</span>
                        )}
                      </div>
                      {/* Column header with drag-to-resize handles */}
                      <div className="shrink-0 grid items-center text-label-sm text-on-surface-variant border-b border-outline/40 select-none" style={{ gridTemplateColumns: gridCols }}>
                        {COL_ORDER.map((k) => (
                          <div key={k} className="relative px-3 py-1 truncate">
                            {COL_LABEL[k]}
                            <span
                              onMouseDown={(e) => startResize(k, e)}
                              className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-primary/40"
                            />
                          </div>
                        ))}
                        <div className="px-3 py-1 truncate">Event</div>
                      </div>
                      {/* Enter opens the selection in Analysis, like the preview's More
                          menu; a double-click opens the game clicked. ↑/↓ preview
                          the previous/next game, ←/→ step through its moves. */}
                      <div
                        ref={scrollRef}
                        onScroll={onScroll}
                        onKeyDown={(e) => {
                          if (e.altKey || e.ctrlKey || e.metaKey) return;
                          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                            e.preventDefault();
                            // Step from the focused row: focus moves at once, while
                            // the preview follows as a transition — a held key
                            // repeats faster than the board can render each game.
                            const focused = Number((document.activeElement as HTMLElement | null)?.dataset.gameId);
                            const fromId = Number.isFinite(focused) ? focused : selectedGame?.id;
                            const at = fromId != null ? games.findIndex((g) => g.id === fromId) : -1;
                            const next = at < 0 ? 0 : at + (e.key === "ArrowUp" ? -1 : 1);
                            const game = games[next];
                            if (!game) return;
                            const row = scrollRef.current?.querySelector<HTMLElement>(`[data-game-id="${game.id}"]`);
                            row?.focus({ preventScroll: true });
                            row?.scrollIntoView({ block: "nearest" });
                            startTransition(() => {
                              setSelectedGame(game);
                              setExtras([]);
                            });
                            return;
                          }
                          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                            if (!loadedGame) return;
                            e.preventDefault();
                            const last = loadedGame.moves.length;
                            setSelectedPly((p) => (e.key === "ArrowLeft" ? Math.max(0, p - 1) : Math.min(last, p + 1)));
                            return;
                          }
                          if (e.key !== "Enter" || !selectedGame || !onOpenInAnalysis) return;
                          e.preventDefault();
                          void openInAnalysis([selectedGame, ...extras]);
                        }}
                        className="flex-1 overflow-y-auto"
                      >
                        {error && <div className="p-4 text-center text-error text-body-md">{error}</div>}
                        {!error && !loading && games.length === 0 && (
                          <div className="p-4 text-center text-on-surface-variant text-body-md">No games found</div>
                        )}
                        {games.map((game) => {
                          const selected = selectedGame?.id === game.id || extras.some((g) => g.id === game.id);
                          const subText = selected ? "text-on-secondary-container/80" : "text-on-surface-variant";
                          return (
                            <button
                              key={game.id}
                              data-game-id={game.id}
                              onClick={(e) => pickGame(game, e)}
                              onDoubleClick={(e) => {
                                if (!onOpenInAnalysis || e.ctrlKey || e.metaKey || e.shiftKey) return;
                                void openInAnalysis([game]);
                              }}
                              title="Double-click or Enter opens the game in Analysis. Ctrl-click or Shift-click selects several."
                              style={{ display: "grid", gridTemplateColumns: gridCols }}
                              className={`w-full items-baseline text-body-sm text-left transition-colors duration-short3 ease-standard ${
                                selected ? "bg-secondary-container text-on-secondary-container" : "text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12"
                              }`}
                            >
                              <span className="px-3 py-1.5 truncate">{game.white}{game.white_elo ? <span className={subText}> {game.white_elo}</span> : null}</span>
                              <span className="px-3 py-1.5 truncate">{game.black}{game.black_elo ? <span className={subText}> {game.black_elo}</span> : null}</span>
                              <span className="px-3 py-1.5 truncate tabular-nums">{game.result ? (game.result === "1/2-1/2" ? "½-½" : game.result) : ""}</span>
                              <span className={`px-3 py-1.5 truncate tabular-nums ${subText}`}>{displayDate(game.date)}</span>
                              <span className={`px-3 py-1.5 truncate tabular-nums ${subText}`}>{displayRound(game.round)}</span>
                              <span className={`px-3 py-1.5 truncate ${subText}`}>
                                {studyMarks.has(game.id) && (
                                  <span className={`mr-1.5 px-1.5 rounded-full text-label-sm border ${studyMarks.get(game.id) === "done" ? "border-success/60 text-success" : "border-primary/60 text-primary"}`}
                                    title={`Study board: ${stageMark(studyMarks.get(game.id)!)}`}>{stageMark(studyMarks.get(game.id)!)}</span>
                                )}
                                {game.event ?? ""}
                              </span>
                            </button>
                          );
                        })}
                        {loadingMore && <div className="p-3 text-center text-on-surface-variant text-body-sm">Loading…</div>}
                      </div>
                    </div>
                  </Panel>
                  <Separator className={vHandle} />
                  {/* E over F */}
                  <Panel defaultSize="38" minSize="18">
                    <GamePreview
                      game={selectedGame}
                      loaded={loadedGame}
                      loading={gameLoading}
                      ply={selectedPly}
                      setPly={setSelectedPly}
                      onReload={() => setGameReloadKey((k) => k + 1)}
                      openEntries={openEntries}
                      menuExtras={[...selectionEntries, ...studyEntries]}
                      // One game: the board's own entries. Several: the
                      // "N selected" ones in menuExtras take over.
                      onExportPgn={extras.length === 0 ? () => void exportSelectedPgn() : undefined}
                      onExportPdf={extras.length === 0 ? () => void printSelected("save") : undefined}
                      onPrint={extras.length === 0 ? () => void printSelected("print") : undefined}
                      notes={<>
                        {exportNote && (
                          <div className="shrink-0 px-2 py-1 text-label-sm bg-surface-container-high text-on-surface">{exportNote}</div>
                        )}
                        {analysisNote && (
                          <div className="shrink-0 px-2 py-1 text-label-sm text-on-error-container bg-error-container">{analysisNote}</div>
                        )}
                      </>}
                      boardId="games-mini-board"
                      layoutId="games-ef"
                      panelClass={panel}
                    />
                  </Panel>
                </Group>
              </Panel>
            </Group>
          </Panel>
        </Group>
      </div>
      {printGames && (
        <PrintDialog games={printGames.games} primary={printGames.primary} flipped={false} onClose={() => setPrintGames(null)} />
      )}
    </div>
  );
}
