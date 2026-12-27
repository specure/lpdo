// The drill (#327): the opponent's moves are played, chosen by how often
// they are played; one's own moves are entered on the board. Each of one's
// moves is a card — keyed by position and move, so it is the same card in
// every chapter and session it turns up in — on a spaced-repetition
// schedule: a card missed comes back in the same session, one known comes
// back later and later. A move never met is new: shown first, then asked;
// a day takes in only so many new moves, across the repertoire (`newToday`). See
// docs/design/opening-repertoire.md, "Training: study and drill". Works on
// the package alone, so the phone shares it.

import { Chess } from "chess.js";
import { bareSan, type LpdoChapter, type PNode, type Side, type Stats } from "./format";
import { chooseLines, type Session } from "./session";

/** A card's schedule. `box` 0 is due at once; each right answer moves it up
 *  a box, a wrong one back to 0. Times in ms since the epoch. `lapses`: the
 *  misses after learning; `hard`: a difficult move, in the backlog — looked
 *  at and tested first in the Study, whether due or not, until cleared;
 *  `since`: when it went in (absent on cards kept before: none, no, 0). */
export interface Card {
  box: number;
  due: number;
  right: number;
  wrong: number;
  last: number;
  lapses?: number;
  hard?: boolean;
  since?: number;
}

/** Days to the next review, by box. */
export const INTERVAL_DAYS = [0, 1, 3, 7, 14, 30, 60];
/** Misses after learning (with the card at box 1 or more) that put a move
 *  in the backlog of difficult moves. */
export const HARD_LAPSES = 3;
/** A move cleared from the backlog keeps this many of its lapses: two more
 *  misses put it back. */
export const CLEARED_LAPSES = HARD_LAPSES - 2;
const DAY = 24 * 60 * 60 * 1000;

/** A card after an answer. A right answer to a card not yet due — met on the
 *  way to one that is — keeps its schedule; a wrong one always sends it back.
 *  A miss after learning is a lapse; the third puts the move in the backlog
 *  of difficult moves, where it stays, whatever its answers, until cleared
 *  (`clear`). The server's drill.rs has the same rules. */
export function review(card: Card | undefined, correct: boolean, now: number): Card {
  const c: Card = card ?? { box: 0, due: now, right: 0, wrong: 0, last: now };
  if (!correct) {
    const lapses = c.box >= 1 ? (c.lapses ?? 0) + 1 : (c.lapses ?? 0);
    const hard = !!c.hard || lapses >= HARD_LAPSES;
    const since = hard && !c.hard ? now : c.since ?? 0;
    return { ...c, box: 0, due: now, wrong: c.wrong + 1, last: now, lapses, hard, since };
  }
  if (card && card.due > now) return { ...c, right: c.right + 1, last: now };
  const box = Math.min((card ? c.box : 0) + 1, INTERVAL_DAYS.length - 1);
  return { ...c, box, due: now + INTERVAL_DAYS[box] * DAY, right: c.right + 1, last: now };
}

/** A difficult move cleared — looked at, then right at the first answer of
 *  its test: learnt again (box 1, due tomorrow), CLEARED_LAPSES lapses kept.
 *  A move not in the backlog (cleared already, on another device): a right
 *  answer. */
export function clear(card: Card | undefined, now: number): Card {
  if (!card?.hard) return review(card, true, now);
  return { ...card, box: 1, due: now + INTERVAL_DAYS[1] * DAY, right: card.right + 1, last: now, lapses: CLEARED_LAPSES, hard: false, since: 0 };
}

/** A difficult move: missed three times after learning, in the backlog. */
export const isHard = (card: Card | undefined) => !!card?.hard;

export const isDue = (card: Card | undefined, now: number) => !card || card.due <= now;

/** A new move, shown for the first time: due again at once, so it is asked
 *  later in the same session — then on the schedule. */
export const introduce = (now: number): Card => ({ box: 0, due: now, right: 0, wrong: 0, last: now });

/** Whether a move is to be practised now: met before and due, or new while
 *  the day still takes new moves. */
export const isWork = (card: Card | undefined, now: number, newAllowed: boolean) => (card ? card.due <= now : newAllowed);

/** What happened to a card: a new move shown, an answer, or a difficult
 *  move cleared. */
export type EventKind = "shown" | "right" | "wrong" | "cleared";

/** One event of the drill, as it is kept: on the desktop the server keeps
 *  every one, and works each card out from its events (chess-db's
 *  drill.rs, the same rules) — so devices drilling apart merge. `id`: the
 *  device's own, unique — an event sent twice counts once. */
export interface DrillEvent { id: string; card: string; at: number; kind: EventKind; played?: string }

/** A card after an event: a move shown met for the first time is due at
 *  once (met before, it keeps its card); an answer moves it on or back. */
export function applyEvent(card: Card | undefined, kind: EventKind, at: number): Card {
  if (kind === "shown") return card ?? introduce(at);
  if (kind === "cleared") return clear(card, at);
  return review(card, kind === "right", at);
}

/** An event made now, with an id of its own. */
export function drillEvent(card: string, kind: EventKind, at = Date.now(), played?: string): DrillEvent {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${at.toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return played ? { id, card, at, kind, played } : { id, card, at, kind };
}

/** The moves played instead at a miss, by card: each move (SAN) and how often. */
export type Played = Record<string, Record<string, number>>;

/** Where cards are kept: on the desktop the server, on the phone its
 *  database. `record`: an event kept, its card worked out as `applyEvent`
 *  has it. `newToday`, where the store knows: the new moves met since the
 *  day began (`since`, ms) — on every device, not only this one. */
export interface CardStore {
  all(): Promise<Record<string, Card>>;
  record(event: DrillEvent): Promise<void>;
  newToday?(since: number): Promise<number>;
  /** The moves played instead at a miss — on every device, where known. */
  played?(): Promise<Played>;
}

/** Cards in the browser's localStorage, under one key — the desktop's
 *  before the server kept them (brought to it once, then left as they were). */
export function localCardStore(key = "lpdoDrillCards"): CardStore {
  const read = (): Record<string, Card> => {
    try { return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}; } catch { return {}; }
  };
  return {
    all: async () => read(),
    record: async (e) => {
      const cards = read();
      cards[e.card] = applyEvent(cards[e.card], e.kind, e.at);
      try { localStorage.setItem(key, JSON.stringify(cards)); } catch { /* full or off: not kept */ }
    },
  };
}

/** A position the drill can be in: the moves to it, the FEN, the figures. */
export interface Spot {
  path: PNode[];
  fen: string;
  stats?: Stats;
}

/** A drill over a chapter: the session's lines, the positions on them, and
 *  each of one's own moves' card. */
export interface Drill {
  chapter: LpdoChapter;
  color: Side;
  session: Session;
  /** The moves on the session's lines. */
  inSession: Set<PNode>;
  /** The FEN before each move on them. */
  fenBefore: Map<PNode, string>;
  /** One's own moves on them, with their cards' keys. */
  cardOf: Map<PNode, string>;
  startFen: string;
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const fenKey = (fen: string) => fen.split(" ").slice(0, 3).join(" ");

/** Each move of a chapter: the FEN before it and, for one's own moves, its
 *  card's key. Worked out once per chapter — one walk of the tree, each move
 *  played once — and kept for as long as the chapter object lives: replaying
 *  every line from the start took seconds on a big chapter, the shared
 *  openings played over and over. */
const positions = new WeakMap<LpdoChapter, Map<PNode, { fen: string; card?: string }>>();

function positionsOf(chapter: LpdoChapter): Map<PNode, { fen: string; card?: string }> {
  const known = positions.get(chapter);
  if (known) return known;
  const out = new Map<PNode, { fen: string; card?: string }>();
  const color = chapter.book.color;
  const own = (fen: string) => (fen.split(" ")[1] === "w" ? "white" : "black") === color;
  // Kept with the chapter (storePositions): read, nothing replayed.
  const read = (level: PNode[]): boolean => level.every((n) => {
    if (!n.before) return false;
    out.set(n, own(n.before) ? { fen: n.before, card: n.card ?? `${fenKey(n.before)}:${n.uci}` } : { fen: n.before });
    return read(n.children);
  });
  if (chapter.tree.length && read(chapter.tree)) {
    positions.set(chapter, out);
    return out;
  }
  out.clear();
  const board = new Chess(START_FEN);
  const walk = (level: PNode[]) => {
    for (const n of level) {
      const fen = board.fen();
      const mover: Side = board.turn() === "w" ? "white" : "black";
      // The package's key where the server knew the position; else the
      // position's own — stable either way across sends.
      out.set(n, mover === color ? { fen, card: n.card ?? `${fenKey(fen)}:${n.uci}` } : { fen });
      try { board.move(n.san); } catch { continue; } // the chapter's moves are legal
      walk(n.children);
      board.undo();
    }
  };
  walk(chapter.tree);
  positions.set(chapter, out);
  return out;
}

/** The chapter with the position before each move kept on it (`before`),
 *  for the drill to open it without replaying it: the phone does this when
 *  it saves a chapter. */
export function storePositions(chapter: LpdoChapter): LpdoChapter {
  for (const [n, p] of positionsOf(chapter)) n.before = p.fen;
  return chapter;
}

export function buildDrill(chapter: LpdoChapter, coverage: number, cut = false): Drill {
  const session = chooseLines(chapter, { coverage }, undefined, cut);
  const color = chapter.book.color;
  const at = positionsOf(chapter);
  const inSession = new Set<PNode>();
  const fenBefore = new Map<PNode, string>();
  const cardOf = new Map<PNode, string>();
  for (const line of session.lines) {
    for (const n of line.path) {
      if (inSession.has(n)) continue;
      inSession.add(n);
      const p = at.get(n);
      if (!p) break;
      fenBefore.set(n, p.fen);
      if (p.card) cardOf.set(n, p.card);
    }
  }
  return { chapter, color, session, inSession, fenBefore, cardOf, startFen: START_FEN };
}

/** The session's moves from a position (`path` its moves; the start when
 *  empty), in the chapter's order. */
export function nextMoves(d: Drill, path: PNode[]): PNode[] {
  const level = path.length ? path[path.length - 1].children : d.chapter.tree;
  return level.filter((n) => d.inSession.has(n));
}

/** Whose move it is after `path`. */
export const sideToMove = (path: PNode[]): Side => (path.length % 2 === 0 ? "white" : "black");

/** A move to practise at or below this one, on the session's lines: a
 *  card due, or a new one while new moves are `newAllowed`. */
export function hasWork(d: Drill, node: PNode, cards: Record<string, Card>, now: number, newAllowed = true): boolean {
  const key = d.cardOf.get(node);
  if (key && isWork(cards[key], now, newAllowed)) return true;
  return node.children.some((c) => d.inSession.has(c) && hasWork(d, c, cards, now, newAllowed));
}

/** The cards on the session's lines: how many, how many due now (the
 *  difficult ones apart), how many never answered, how many difficult (and
 *  of those, due — a chapter's drill asks them too). */
export function cardCounts(d: Drill, cards: Record<string, Card>, now: number) {
  const keys = new Set(d.cardOf.values());
  let due = 0, fresh = 0, hard = 0, hardDue = 0;
  for (const k of keys) {
    if (!cards[k]) fresh++;
    else if (cards[k].hard) { hard++; if (cards[k].due <= now) hardDue++; }
    else if (cards[k].due <= now) due++;
  }
  return { total: keys.size, due, fresh, hard, hardDue };
}

/** What happens at a position (`path` its moves): the opponent to reply;
 *  one's own move to answer (`ask`) or — new — to be shown first (`show`); a
 *  move known and not due played by itself towards a move to practise
 *  further on (`auto`); or the line done (nothing to practise below). With
 *  `anyLine` every line and move counts, the schedule aside. */
export type Step = { kind: "opponent" } | { kind: "ask" | "show" | "auto"; move: PNode } | { kind: "done" };

export function nextStep(d: Drill, path: PNode[], cards: Record<string, Card>, now: number, newAllowed: boolean, anyLine: boolean): Step {
  const moves = nextMoves(d, path);
  if (!moves.length) return { kind: "done" };
  if (sideToMove(path) !== d.color) {
    if (!anyLine && !moves.some((n) => hasWork(d, n, cards, now, newAllowed))) return { kind: "done" };
    return { kind: "opponent" };
  }
  const card = (n: PNode) => cards[d.cardOf.get(n) ?? ""];
  if (anyLine) return { kind: card(moves[0]) ? "ask" : "show", move: moves[0] };
  const ask = moves.find((n) => isWork(card(n), now, newAllowed));
  if (ask) return { kind: card(ask) ? "ask" : "show", move: ask };
  const on = moves.find((n) => hasWork(d, n, cards, now, newAllowed));
  return on ? { kind: "auto", move: on } : { kind: "done" };
}

/** The opponent's reply: one of the session's moves here that leads to a
 *  move to practise (any of them when `anyLine`), chosen at random by its
 *  share of the games; null when there is none — the line is done. */
export function opponentMove(d: Drill, path: PNode[], cards: Record<string, Card>, now: number, anyLine: boolean, newAllowed = true, rnd = Math.random): PNode | null {
  const moves = nextMoves(d, path).filter((n) => anyLine || hasWork(d, n, cards, now, newAllowed));
  if (!moves.length) return null;
  const stats = path.length ? path[path.length - 1].stats : d.chapter.start.stats;
  const weights = moves.map((n) => {
    const m = stats?.moves.find(([s]) => bareSan(s) === bareSan(n.san));
    return m ? Math.max(m[1], 0.005) : 1 / moves.length;
  });
  let r = rnd() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < moves.length; i++) {
    r -= weights[i];
    if (r <= 0) return moves[i];
  }
  return moves[moves.length - 1];
}

/** One's own move played on the board, against the session's moves here:
 *  the move it is, or null when it is not one of them. */
export function matchOwn(d: Drill, path: PNode[], uci: string): PNode | null {
  return nextMoves(d, path).find((n) => n.uci === uci) ?? null;
}

/** "Nf3 — 62% of games, scores 55%": the book's move here with the
 *  database's figures for it, where it has them. */
export function describeBookMove(node: PNode, stats: Stats | undefined): string {
  const m = stats?.moves.find(([s]) => bareSan(s) === bareSan(node.san));
  if (!m) return node.san;
  return `${node.san} — ${Math.round(m[1] * 100)}% of games, scores ${Math.round(m[2] * 100)}%`;
}

/** The FEN after `path` — from the position kept before its last move
 *  when the move is on the session's lines, else played through from the
 *  start (a line of the chapter outside the session). */
export function fenAfter(d: Drill, path: PNode[]): string {
  if (!path.length) return d.startFen;
  const last = path[path.length - 1];
  const before = d.fenBefore.get(last);
  const board = new Chess(before ?? d.startFen);
  try {
    if (before) board.move(last.san);
    else for (const n of path) board.move(n.san);
  } catch { /* the chapter's moves are legal */ }
  return board.fen();
}

/** How a line's last position ends the game, if it does — nothing there for
 *  Stockfish to evaluate (the server leaves such ends out). */
export function lineOver(d: Drill, moves: PNode[]): "checkmate" | "stalemate" | null {
  const board = new Chess(fenAfter(d, moves));
  return board.isCheckmate() ? "checkmate" : board.isStalemate() ? "stalemate" : null;
}

// ── The session's coverage ───────────────────────────────────────────────────

/** The share of the games staying in the chapter that the session's lines
 *  take in, by default: Pareto's 80% — the few lines most games follow. */
export const COVERAGE = 0.8;
export const COVERAGE_CHOICES = [0.8, 0.95, 1];
const COVERAGE_KEY = "lpdoDrillCoverage";

/** The coverage chosen on this device, else the default. */
export function drillCoverage(): number {
  try { const v = Number(localStorage.getItem(COVERAGE_KEY)); return COVERAGE_CHOICES.includes(v) ? v : COVERAGE; } catch { return COVERAGE; }
}

export function saveCoverage(c: number): void {
  try { localStorage.setItem(COVERAGE_KEY, String(c)); } catch { /* not kept */ }
  settingsChanged();
}

/** Whether the lines' rare ends are cut (`cutRare`), as chosen on this
 *  device; on by default. */
const CUT_KEY = "lpdoDrillCut";
export function drillCut(): boolean {
  try { return localStorage.getItem(CUT_KEY) !== "0"; } catch { return true; }
}
export function saveCut(on: boolean): void {
  try { localStorage.setItem(CUT_KEY, on ? "1" : "0"); } catch { /* not kept */ }
  settingsChanged();
}

// ── New moves a day ──────────────────────────────────────────────────────────

/** New moves a day, by default; 0 for no limit. */
export const NEW_PER_DAY = 15;
export const NEW_PER_DAY_CHOICES = [5, 10, 15, 25, 0];

/** Today's new moves, across the whole repertoire: how many were met, and
 *  how many more the day was given ("Learn 15 more today"). Kept in this
 *  device's storage; where the store knows the day's count from every
 *  device (`CardStore.newToday`), that is `met`. */
export interface NewToday { day: string; met: number; extra: number }

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const DAY_KEY = "lpdoDrillNewTodayAll";
const PER_DAY_KEY = "lpdoDrillNewPerDay";

/** When this device's day began, in ms: the day's new moves are counted from it. */
export function dayStart(): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function newToday(): NewToday {
  try {
    const t = JSON.parse(localStorage.getItem(DAY_KEY) ?? "null") as NewToday | null;
    if (t && t.day === today()) return t;
  } catch { /* not kept */ }
  return { day: today(), met: 0, extra: 0 };
}

export function saveNewToday(t: NewToday): void {
  try { localStorage.setItem(DAY_KEY, JSON.stringify(t)); } catch { /* not kept */ }
}

export function newPerDay(): number {
  try { const v = Number(localStorage.getItem(PER_DAY_KEY)); return localStorage.getItem(PER_DAY_KEY) !== null && Number.isFinite(v) ? v : NEW_PER_DAY; } catch { return NEW_PER_DAY; }
}

export function saveNewPerDay(n: number): void {
  try { localStorage.setItem(PER_DAY_KEY, String(n)); } catch { /* not kept */ }
  settingsChanged();
}

// ── The settings, shared ─────────────────────────────────────────────────────

/** The drill's settings as the server keeps them, one for every device
 *  (chess-db's drill.rs `Settings`). */
export interface DrillSettings { coverage: number; cut: boolean; new_per_day: number }

/** This device's settings, as the drill reads them. */
export const currentSettings = (): DrillSettings => ({ coverage: drillCoverage(), cut: drillCut(), new_per_day: newPerDay() });

/** The server's settings taken in: written where the drill reads them,
 *  without telling the server back. A coverage the drill does not offer
 *  is left as it was. */
export function applySettings(s: DrillSettings): void {
  try {
    if (COVERAGE_CHOICES.includes(s.coverage)) localStorage.setItem(COVERAGE_KEY, String(s.coverage));
    localStorage.setItem(CUT_KEY, s.cut ? "1" : "0");
    localStorage.setItem(PER_DAY_KEY, String(s.new_per_day));
  } catch { /* not kept */ }
}

let settingsSink: ((s: DrillSettings) => void) | null = null;
/** Where a change of the settings goes besides this device: the server. */
export function setSettingsSink(f: ((s: DrillSettings) => void) | null): void { settingsSink = f; }
function settingsChanged(): void { settingsSink?.(currentSettings()); }

