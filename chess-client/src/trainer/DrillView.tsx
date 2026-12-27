// The drill on a chapter's package (#327): the session's lines up to a
// coverage of the games; the opponent's moves played by their share, one's
// own entered on the board. Only what is to be practised is asked: a move due
// again, or a new one — shown first (the book's move with an arrow, to be
// played), asked later in the session, then on the schedule. A move known and
// not due is played by itself, quickly, so a line starts where the work is. A
// day takes in only so many new moves (across the repertoire); once met, more
// can be added for the day. A miss shows the book's move with the database's
// figures, to be played; its card comes back in the session. A line with a
// miss stops at its end, for one of two: tested again — the same moves, the
// opponent's played, one's own asked where due or new and played by
// themselves where known, a miss counting as one — or reviewed: stepped
// through by hand (⏮ ◀ ▶ ⏭, the arrow keys, a swipe on the phone, a move
// tapped in the text) with the chapter's comments, the moves' figures and
// Stockfish at the end, nothing asked. Test and review are switched at any
// point of a line, from where one is; the session's lines are walked back
// and forth (‹ Previous · Next ›) at any point, the next after the last
// being a new line of the drill. What there is to know is in tabs — the
// line, the comments, the engine, the database's figures, the session.
// Shared by the desktop (the Repertoire page) and the phone trainer.

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { bareSan, hasComments, type Eval, type LpdoChapter, type PNode } from "./format";
import {
  COVERAGE_CHOICES, NEW_PER_DAY_CHOICES, applyEvent, buildDrill, cardCounts, dayStart, describeBookMove, drillCoverage, drillCut, drillEvent, fenAfter, lineOver,
  matchOwn, newPerDay, newToday, nextMoves, nextStep, opponentMove, saveCoverage, saveCut, saveNewPerDay, saveNewToday, sideToMove,
  type Card, type CardStore, type EventKind, type NewToday, type Played,
} from "./drill";
import DrillBoard, { BRANCH_COLOR, HINT_COLOR } from "./DrillBoard";
import { DRAW_COLORS } from "../lib/parseAnnotations";
import MoveStats from "./MoveStats";
import { outsideNote, rankStretches } from "./bookReview";
import type { LogSession } from "./studyLog";
import { stretchFrom, stretchOf } from "./stretch";
import { sanOf } from "./difficult";

/** One of one's moves at a position where one's books disagree: the move,
 *  and the books and chapters that play it. */
export interface OtherMove { san: string; uci: string; sources: { book_id: number; book: string; chapter_id: number; chapter: string }[] }

interface Props {
  chapter: LpdoChapter;
  /** The cards as they stand, where the caller has them: the drill drawn at
   *  once (the store read again all the same). */
  initialCards?: Record<string, Card>;
  store: CardStore;
  onClose?: () => void;
  /** A step of a book's study (StudyRun): on the session's lines (Lines
   *  and Cut rare ends, as a chapter's drill), only the moves due among
   *  `keys` (the round's share of them in this chapter) — or, where
   *  `learn`, the new moves `newKeys` in that order, and those met here
   *  asked again.
   *  `label`: where the study is ("Study · round 1 · review 2 of 4");
   *  `onNext`: on to the next step, with what this one did — offered once
   *  it is done, taken by itself with Auto on; `outside`: the book's moves
   *  due only on lines the settings leave out, not asked — told. */
  study?: {
    learn: boolean; keys?: Set<string>; newKeys?: string[]; label: string;
    onNext?: (done: { reviewed: number; fresh: number; right: number; wrong: number }) => void; nextLabel?: string; outside?: number;
    /** The round: which, what its steps before this one did, the moves due
     *  it asks and the new ones it takes (Infinity: no limit). */
    round?: { n: number; reviewed: number; fresh: number; reviews: number; news: number; right?: number; wrong?: number; chapter?: { n: number; of: number }; difficult?: { cleared: number; missed: number };
      /** The round as it stands now (kept as the answers come, on the
       *  device): its moves reviewed and new, its first answers — over the
       *  figures above, which are as the step began. */
      now?: () => { reviewed: number; fresh: number; right?: number; wrong?: number } };
    /** The step's lines from before (the step left by ‹ Previous or ›
     *  Next, and come back to): kept, and the first or the last of them
     *  opened, tested or reviewed — the drill not begun again. */
    open?: { lines: LineRec[]; at: "first" | "last"; review: boolean };
    /** The step's lines as they change: kept by the study, to come back to. */
    onLines?: (lines: LineRec[]) => void;
    /** ‹ Previous before the first line: the step before (its last line),
     *  tested or reviewed as here. Absent: none before. */
    onPrevStep?: (review: boolean) => void;
    /** › Next after the last line of a step come back to: the step after
     *  (its first line). Absent: this is where the round is — the lines go
     *  on. */
    onNextStep?: (review: boolean) => void;
    /** The last step of the moves due, the new ones next: it stops at its
     *  end even with Auto on — to look back over the lines first. */
    pauseAfter?: boolean;
    /** The book's moves due and new (on the drill's lines), as the cards stand. */
    book?: (cards: Record<string, Card>) => { due: number; fresh: number; hard?: number };
  };
  /** Where one's books disagree on one's move, by position (its hash, as in
   *  a card's key): another book's move played here is a miss all the same,
   *  the note saying whose it is. */
  conflicts?: Map<string, OtherMove[]>;
  /** One's move at the end of `path` made the main one at its position —
   *  the chapter changed where it is kept, and the package in place (its
   *  nodes kept). Absent: not offered. */
  onPromote?: (path: PNode[]) => Promise<void>;
  /** Where the session's answers are logged (studyLog). */
  log?: LogSession;
  /** The position after `node` (`fen`) evaluated by the server's Stockfish:
   *  put on the node, the chapter kept. Absent: no server. */
  onEvaluate?: (node: PNode, fen: string) => Promise<void>;
}

/** own: a move to answer; show: a new move shown, to be played; missed: a
 *  miss, the book's move to be played; auto: a move known and not due,
 *  played by itself; opponent: the opponent's reply coming; lineEnd: a line
 *  with a miss done — test it again, review it, or the next; review: a line
 *  being reviewed; replayEnd: a test or a review done. */
type Phase = "loading" | "own" | "show" | "missed" | "auto" | "opponent" | "lineDone" | "lineEnd" | "review" | "replayEnd" | "sessionDone";

/** How a line is gone through: tested — the drill, or the same moves again —
 *  or reviewed, nothing asked. */
type Mode = "test" | "review";

/** A line of the session: its moves, and where it had a miss (plies). */
export interface LineRec { moves: PNode[]; missed: number[] }

type Tab = "line" | "tree" | "comments" | "engine" | "reference" | "session";
const TABS: { id: Tab; label: string }[] = [
  { id: "line", label: "Line" }, { id: "tree", label: "Tree" }, { id: "comments", label: "Comments" }, { id: "engine", label: "Engine" },
  { id: "reference", label: "Moves" }, { id: "session", label: "Session" },
];
const TAB_KEY = "lpdoDrillTab";
/** At a line's end: on to the next by itself (Auto on), or a stop there —
 *  test it again, review it, or the next (Auto off). Kept per device. */
const AUTO_NEXT_KEY = "lpdoDrillAutoNext";
const readAutoNext = (): boolean => { try { return localStorage.getItem(AUTO_NEXT_KEY) !== "0"; } catch { return true; } };
const readTab = (): Tab => { try { const v = localStorage.getItem(TAB_KEY); return TABS.some((t) => t.id === v) ? (v as Tab) : "line"; } catch { return "line"; } };

/** A line as text, "1.c4 e5 2.g3 Nc6 …": the moves missed marked, and the
 *  one the replay is at; a move tapped goes there (`onPick`, its index). With
 *  `more`, the line goes on past what is shown (a test's moves to come). */
function LineText({ moves, missed, at, onPick, more }: { moves: PNode[]; missed: number[]; at?: number; onPick?: (i: number) => void; more?: boolean }) {
  return (
    <div className="font-mono text-label-md leading-relaxed">
      {moves.map((m, i) => (
        <span key={i}>
          {i % 2 === 0 ? `${i / 2 + 1}.` : i === 0 ? "1…" : ""}
          <span onClick={onPick && (() => onPick(i))}
            className={`${missed.includes(i) ? "text-error font-semibold" : ""} ${at === i ? "underline underline-offset-2" : ""} ${onPick ? "cursor-pointer rounded-sm hover:bg-on-surface/8" : ""}`}>
            {m.san}
          </span>{" "}
        </span>
      ))}
      {moves.length === 0 && <span className="text-on-surface-variant">The start position </span>}
      {more && <span className="text-on-surface-variant">…</span>}
    </div>
  );
}

/** The chapter's tree (the Tree tab): a line's moves in a row, each
 *  variation on its own line under it, indented, in the chapter's order.
 *  The line at hand in bold, the session's other lines plain, lines the
 *  coverage leaves out greyed, switched-off ones struck. The move at hand is
 *  marked and scrolled to. A move tapped: `pick` with the moves to it. */
export function Tree({ nodes, path, inSession, onLine, at, pick, depth = 0 }: {
  nodes: PNode[]; path: PNode[]; inSession: Set<PNode>; onLine: Set<PNode>; at: PNode | null; pick: (path: PNode[]) => void; depth?: number;
}) {
  const main: PNode[] = [];
  const variations: { prefix: PNode[]; nodes: PNode[] }[] = [];
  let level = nodes, prefix = path;
  while (level.length) {
    const n = level[0];
    main.push(n);
    if (level.length > 1) variations.push({ prefix, nodes: level.slice(1) });
    prefix = [...prefix, n];
    level = n.children;
  }
  return (
    <div className={depth ? "pl-2.5 ml-1 border-l border-outline/30" : ""}>
      <div className="font-mono text-label-md leading-relaxed">
        {main.map((n, i) => {
          const p = path.length + i;
          const num = p % 2 === 0 ? `${p / 2 + 1}.` : i === 0 ? `${Math.floor(p / 2) + 1}…` : "";
          const here = n === at;
          const tone = n.off ? "line-through text-on-surface-variant/50" : onLine.has(n) ? "font-semibold text-primary" : inSession.has(n) ? "text-on-surface" : "text-on-surface-variant/50";
          return (
            <span key={n.uci + i}>
              <span className="text-on-surface-variant/70">{num}</span>
              <span onClick={() => pick([...path, ...main.slice(0, i + 1)])}
                ref={here ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                className={`cursor-pointer rounded-sm hover:bg-on-surface/8 ${tone} ${here ? "underline underline-offset-2 bg-primary/15" : ""}`}>
                {n.san}
              </span>{" "}
            </span>
          );
        })}
      </div>
      {variations.map((v) => v.nodes.map((n) => (
        <Tree key={`${v.prefix.length}-${n.uci}`} nodes={[n]} path={v.prefix} inSession={inSession} onLine={onLine} at={at} pick={pick} depth={depth + 1} />
      )))}
    </div>
  );
}

/** The replay's steps, drawn: as characters iOS shows them as emoji. */
/** Learning: how long ▶ stays (disabled) at the stretch's end before it
 *  becomes Test. */
const TEST_DELAY_MS = 2000;

export const STEP_ICONS = {
  first: "M6 5h2v14H6zM19 5v14L9 12z",
  back: "M17 5v14L6 12z",
  on: "M7 5v14l11-7z",
  last: "M5 5v14l10-7zM16 5h2v14h-2z",
};

/** The chapter's other moves drawn as arrows in a review, the most played;
 *  the rest are only listed. */
const BRANCH_ARROWS = 3;

/** A review's arrows: the book's (its arrows and circles on the move just
 *  played) or the moves here (the line's and the chapter's others) — one at
 *  a time, the two together being a muddle. The choice is kept. */
type Layer = "book" | "moves";
const LAYER_KEY = "lpdoReviewArrows";
const readLayer = (): Layer | null => { try { const v = localStorage.getItem(LAYER_KEY); return v === "book" || v === "moves" ? v : null; } catch { return null; } };

/** A PGN colour code ("G", "R"…) as the desktop draws it. */
const bookColor = (code: string) => (DRAW_COLORS.find((d) => d.code === code) ?? DRAW_COLORS[0]).rgba;
const squares = (uci: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4) });
/** "+0.35", "−1.20", "#3", "−#2": an evaluation from White's side. */
export const fmtEval = (e: Eval) => ("mate" in e
  ? `${e.mate > 0 ? "" : "−"}#${Math.abs(e.mate)}`
  : `${e.cp > 0 ? "+" : e.cp < 0 ? "−" : ""}${(Math.abs(e.cp) / 100).toFixed(2)}`);

export default function DrillView({ chapter, initialCards, store, onClose, study, conflicts, onPromote, log, onEvaluate }: Props) {
  const [coverage, setCoverage] = useState(() => drillCoverage());
  const [cut, setCut] = useState(() => drillCut());
  // A study step: the moves it may ask as due (the round's, and the new
  // ones met here), and how many new moves it has taught.
  const studyKeys = useRef(new Set(study?.keys ?? []));
  const taught = useRef(0);
  // The moves met before and answered in this step, and the new ones met here.
  const reviewed = useRef(new Set<string>());
  const metHere = useRef(new Set<string>());
  // Bumped when one's move was made the main one (the package changed in
  // place): the drill built again, the session going on from where it is.
  const [rev, setRev] = useState(0);
  const keepPlace = useRef(false);
  const drill = useMemo(() => buildDrill(chapter, coverage, cut), [chapter, coverage, cut, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const chapterId = chapter.chapter.id;
  const [perDay, setPerDay] = useState(() => newPerDay());
  const [today, setToday] = useState<NewToday>(() => newToday());
  const [cards, setCards] = useState<Record<string, Card> | null>(initialCards ?? null);
  const [path, setPath] = useState<PNode[]>([]);
  const [phase, setPhase] = useState<Phase>("loading");
  // The move the phase is about: to answer, shown, missed, or played by itself.
  const [target, setTarget] = useState<PNode | null>(null);
  // After the session: keep drilling, the schedule aside.
  const [anyLine, setAnyLine] = useState(false);
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(null);
  const [note, setNote] = useState<{ text: string; tone: "good" | "bad" | "info" } | null>(null);
  const [tally, setTally] = useState({ right: 0, wrong: 0, fresh: 0 });
  // The cards answered in this line: a retry after a miss does not count.
  const answered = useRef(new Set<string>());
  // Where this run of the line had a miss (its plies).
  const [missedPlies, setMissedPlies] = useState<number[]>([]);
  // The session's lines so far, in order, and which of them is at hand —
  // null while the drill's own line is in progress (it joins them when it
  // is done, or left).
  const [lines, setLines] = useState<LineRec[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  // The lines as they change, kept by the study.
  useEffect(() => { study?.onLines?.(lines); }, [lines]); // eslint-disable-line react-hooks/exhaustive-deps
  // The moves of the line tested again or reviewed (null: drilling).
  const [replaying, setReplaying] = useState<PNode[] | null>(null);
  // The line reviewed (stepped through), not tested.
  const [reviewing, setReviewing] = useState(false);
  const [layer, setLayer] = useState<Layer | null>(readLayer);
  // A stretch being learnt (stretch.ts): walked through from the ply
  // `start` — its comments, the book's arrows, the opponent's replies —
  // then tested (Test it); `keys`: one's moves in it, the new ones met as
  // the test begins; `again`: a stretch learnt before, learnt again.
  const [learning, setLearning] = useState<{ start: number; keys: string[]; again: boolean } | null>(null);
  // In its test: one's moves of the stretch asked, known or not, a right
  // answer counting as in the drill.
  const learnAsk = useRef(new Set<string>());
  const learnTest = useRef(false);
  const endLearning = () => { setLearning(null); learnAsk.current = new Set(); learnTest.current = false; };
  const [tab, setTab] = useState<Tab>(readTab);
  const [autoNext, setAutoNext] = useState(readAutoNext);
  const toggleAutoNext = () => {
    const on = !autoNext;
    try { localStorage.setItem(AUTO_NEXT_KEY, on ? "1" : "0"); } catch { /* per-device convenience only */ }
    setAutoNext(on);
    // Turned on at a line's end (or a step's): on at once, as Auto would have.
    if (on && (phase === "lineEnd" || (phase === "replayEnd" && !reviewing && !learning))) nextLine();
    else if (on && phase === "sessionDone" && !anyLine && study?.onNext && !study.pauseAfter) nextStudyStep();
  };
  // On the phone: the board shrunk to give the panel room, while one reads.
  const [roomy, setRoomy] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number; t: number; onBoard: boolean } | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  // The moves played instead at misses, by card (all devices', where known).
  const [playedBy, setPlayedBy] = useState<Played>({});
  useEffect(() => {
    void store.played?.().then(setPlayedBy, () => {});
    void store.all().then((cs) => {
      // The store may have brought the settings shared with the other
      // devices: the drill as they set it.
      setCoverage(drillCoverage());
      setCut(drillCut());
      setPerDay(newPerDay());
      // Given at the start: kept — the drill already began from them.
      if (!initialCards) setCards(cs);
    }, (e) => setLoadError(String(e)));
    // The day's new moves as the store counts them — on every device.
    void store.newToday?.(dayStart()).then((met) => setToday((t) => { const n = { ...t, met }; saveNewToday(n); return n; }), () => {});
  }, [store]);

  const color = drill.color;
  const budget = perDay === 0 ? Infinity : perDay + today.extra;
  const allowed = (t: NewToday = today, any = anyLine) => (study
    ? any || study.learn
    : any || perDay === 0 || t.met < perDay + t.extra);
  // The new moves in the order to learn them: a study step's, or the
  // chapter's own — the position with the most games first (rankNew), as
  // the cards stood when the drill began.
  const newOrder = useMemo(() => (study ? study.newKeys ?? [] : rankStretches([drill], cards ?? {}).map((m) => m.key)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drill, cards === null]);
  /** The cards as the drill sees them. In a study, a move due that is not
   *  the step's to ask is as one not due (played by itself on the way); with
   *  `news`, only the next new move in the order is new — the others are
   *  as known and not due, played by themselves until their turn. */
  const asked = (cs: Record<string, Card>, news: boolean): Record<string, Card> => {
    const now = Date.now();
    const next = news ? newOrder.find((k) => !cs[k]) : undefined;
    let out: Record<string, Card> | null = null;
    for (const k of drill.cardOf.values()) {
      const c = cs[k];
      if (c) {
        if (study && c.due <= now && !studyKeys.current.has(k)) (out ??= { ...cs })[k] = { ...c, due: Infinity };
      } else if (news && k !== next) {
        (out ??= { ...cs })[k] = { box: 0, due: Infinity, right: 0, wrong: 0, last: 0 };
      }
    }
    return out ?? cs;
  };

  /** What happens at `p`, and the move it is about. Tested again: the
   *  line's next move — the opponent's played; one's own asked where due,
   *  shown where never met, played by itself where known and not due (all
   *  asked when every line counts). Reviewed: nothing until a step. */
  const phaseAt = (p: PNode[], all: Record<string, Card>, any: boolean, t: NewToday, rp: PNode[] | null, rv = reviewing): { phase: Phase; target: PNode | null } => {
    const cs = asked(all, !rp && !any);
    if (rp) {
      if (p.length >= rp.length) return { phase: "replayEnd", target: null };
      const move = rp[p.length];
      if (rv) return { phase: "review", target: move };
      if (sideToMove(p) !== color) return { phase: "opponent", target: move };
      const key = drill.cardOf.get(move);
      const card = key ? cs[key] : undefined;
      // A line tested again (gone back to, or at its end): every move of
      // one's own asked — a right answer before a move is due keeps its
      // schedule. A stretch being learnt asks its own moves, the way to
      // it played.
      const kind: Phase = !key ? "own" : !card ? "show" : !learning || any || learnAsk.current.has(key) || card.due <= Date.now() ? "own" : "auto";
      return { phase: kind, target: move };
    }
    const step = nextStep(drill, p, cs, Date.now(), allowed(t, any), any);
    if (step.kind === "done") return { phase: "lineDone", target: null };
    if (step.kind === "opponent") return { phase: "opponent", target: null };
    return { phase: step.kind === "ask" ? "own" : step.kind, target: step.move };
  };

  const go = (p: PNode[], cs: Record<string, Card> = cards ?? {}, any = anyLine, t: NewToday = today, rp: PNode[] | null = replaying, rv = reviewing) => {
    setPath(p);
    setLastMove(p.length ? squares(p[p.length - 1].uci) : null);
    const next = phaseAt(p, cs, any, t, rp, rv);
    // A new move: its stretch walked through first, then tested.
    if (next.phase === "show" && !rp && next.target) {
      const st = stretchFrom(drill, p, cs);
      const full = [...p, ...st.moves];
      learnAsk.current = new Set();
      learnTest.current = false;
      setLearning({ start: p.length, keys: st.newKeys, again: false });
      setReplaying(full);
      setReviewing(true);
      setNote(null);
      setPhase("review");
      setTarget(full[p.length] ?? null);
      return;
    }
    setPhase(next.phase);
    setTarget(next.target);
  };

  /** `moves` on down the chapter's main continuation, to the end of the line. */
  const extend = (moves: PNode[]) => {
    const out = [...moves];
    for (let next = nextMoves(drill, out)[0]; next; next = nextMoves(drill, out)[0]) out.push(next);
    return out;
  };

  /** A new line of the drill. */
  const startLine = (cs: Record<string, Card>, any: boolean, t: NewToday = today) => {
    endLearning();
    answered.current = new Set();
    setReplaying(null);
    setReviewing(false);
    setMissedPlies([]);
    setCursor(null);
    const first = phaseAt([], cs, any, t, null, false);
    // Nothing to do from the start: the session is over.
    if (first.phase === "lineDone") { setPhase("sessionDone"); setTarget(null); setPath([]); setLastMove(null); return; }
    setNote(null);
    go([], cs, any, t, null, false);
  };

  /** The line tested again from the ply `at` (its start by default): one's
   *  moves asked where due, the opponent's played; a miss counts — once a
   *  move, as in the drill. */
  const testAgain = (moves: PNode[], at = 0) => {
    answered.current = new Set();
    setReplaying(moves);
    setReviewing(false);
    setMissedPlies([]);
    setNote(null);
    go(moves.slice(0, at), cards ?? {}, anyLine, today, moves, false);
  };

  /** The line reviewed, from the ply `at` (its start by default). */
  const reviewLine = (moves: PNode[], at = 0) => {
    setReplaying(moves);
    setReviewing(true);
    setNote(null);
    go(moves.slice(0, at), cards ?? {}, anyLine, today, moves, true);
  };

  /** The line at hand among the session's lines — the drill's line in
   *  progress joins them (its moves so far on down the chapter's main
   *  continuation): the lines, and its index. */
  const keepLine = (): { ls: LineRec[]; i: number } => {
    if (cursor !== null) return { ls: lines, i: cursor };
    const ls = [...lines, { moves: replaying ?? extend(path), missed: missedPlies }];
    setLines(ls);
    setCursor(ls.length - 1);
    return { ls, i: ls.length - 1 };
  };

  /** One of the session's lines, in the mode at hand. */
  const openLine = (ls: LineRec[], i: number) => {
    endLearning();
    setCursor(i);
    if (reviewing) reviewLine(ls[i].moves); else testAgain(ls[i].moves);
  };

  const canPrev = (cursor !== null ? cursor > 0 : lines.length > 0) || !!study?.onPrevStep;
  // In a study, Next only after going back (a line skipped is not
  // practised): to the lines after, then on with the drill — or the step
  // after, from a step come back to.
  const canNext = phase !== "loading" && (study
    ? (cursor !== null && (cursor + 1 < lines.length || !!study.onNextStep || phase !== "sessionDone")) || (phase === "sessionDone" && !!study.onNext)
    : (cursor !== null && cursor + 1 < lines.length) || phase !== "sessionDone");

  /** The line before this one — the drill's line in progress kept, to come
   *  back to. */
  const prevLine = () => {
    let ls = lines, i = cursor ?? lines.length;
    if (cursor === null && path.length) ({ ls, i } = keepLine());
    if (i <= 0) {
      // Before the first: the step before, this one's lines kept.
      if (study?.onPrevStep) { study.onLines?.(ls); study.onPrevStep(reviewing); }
      return;
    }
    openLine(ls, i - 1);
  };

  /** The line after this one; after the last, a new line of the drill. */
  const nextLine = () => {
    if (!cards) return;
    if (cursor !== null && cursor + 1 < lines.length) { openLine(lines, cursor + 1); return; }
    // After the last line of a step come back to: the step after.
    if (study?.onNextStep) { study.onLines?.(lines); study.onNextStep(reviewing); return; }
    // The step done: on to the study's next.
    if (phase === "sessionDone" && study?.onNext) { nextStudyStep(); return; }
    if (cursor === null && path.length && phase !== "sessionDone") keepLine();
    startLine(cards, anyLine);
  };

  /** Test or review, from where one is in the line. A review stays where
   *  the board is, the line's end included (the steps go back); a test at
   *  the line's end (or the mode already on, at its end) starts again. */
  const setMode = (m: Mode) => {
    if (!cards || phase === "loading") return;
    let at: { ls: LineRec[]; i: number } | null;
    if (phase === "sessionDone" && cursor === null) at = lines.length ? { ls: lines, i: lines.length - 1 } : null;
    else at = keepLine();
    if (!at) return;
    const moves = replaying ?? at.ls[at.i].moves;
    const over = atEnd || phase === "sessionDone" || path.length >= moves.length;
    if (m === "review") {
      if (reviewing) return;
      reviewLine(moves, Math.min(path.length, moves.length));
    } else {
      if (!reviewing && !over) return; // testing already
      testAgain(moves, over ? 0 : path.length);
    }
  };

  // Learning, at the stretch's end: ▶ turns into Test only after a moment,
  // so taps stepping through do not run on into the test by mistake.
  const atStretchEnd = !!learning && reviewing && !!replaying && path.length >= replaying.length;
  const [testReady, setTestReady] = useState(false);
  useEffect(() => {
    setTestReady(false);
    if (!atStretchEnd) return;
    const t = window.setTimeout(() => setTestReady(true), TEST_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [atStretchEnd, replaying]);

  /** A step through the line reviewed, to the ply `to` (clamped). */
  const step = (to: number) => {
    if (!replaying || !reviewing) return;
    const at = Math.max(learning?.start ?? 0, Math.min(replaying.length, to));
    if (at !== path.length) go(replaying.slice(0, at));
  };

  /** The stretch walked through, tested: its new moves met (shown), then
   *  the line replayed from its first move — the way to the stretch played
   *  by itself (a move due there asked) — and its moves of one's own asked. */
  const testIt = () => {
    if (!learning || !replaying || !cards) return;
    const cs = { ...cards };
    let met = 0;
    for (const k of learning.keys) {
      studyKeys.current.add(k);
      if (cs[k]) continue;
      const e = drillEvent(k, "shown");
      cs[k] = applyEvent(undefined, "shown", e.at);
      void store.record(e);
      metHere.current.add(k);
      taught.current++;
      log?.shown(k);
      met++;
    }
    let t = today;
    if (met) {
      t = { ...today, met: today.met + met };
      setToday(t);
      saveNewToday(t);
      setTally((x) => ({ ...x, fresh: x.fresh + met }));
    }
    setCards(cs);
    const moves = replaying;
    answered.current = new Set();
    setMissedPlies([]);
    setNote(null);
    setReviewing(false);
    learnAsk.current = new Set(learning.keys);
    learnTest.current = true;
    go([], cs, anyLine, t, moves, false);
  };

  /** The stretch of the line at hand that the board is in, learnt again:
   *  walked through, then tested — one's moves in it all asked. */
  const learnAgain = () => {
    const moves = replaying ?? atLine?.moves;
    if (!moves?.length || !cards) return;
    if (cursor === null && path.length && !replaying) keepLine();
    const { start, end } = stretchOf(drill, moves, Math.min(path.length, moves.length - 1));
    const full = moves.slice(0, Math.max(end, start + 1));
    const keys = full.slice(start).flatMap((n) => drill.cardOf.get(n) ?? []);
    learnAsk.current = new Set();
    learnTest.current = false;
    setLearning({ start, keys, again: true });
    setReplaying(full);
    setReviewing(true);
    setNote(null);
    go(full.slice(0, start), cards, anyLine, today, full, true);
  };

  // A test of a line done, with Auto on: on to the next line by itself, as
  // at the drill's line end. A stretch's test done: learnt — a new one goes
  // on likewise; one learnt again stays (test it again, review it).
  useEffect(() => {
    if (phase !== "replayEnd" || reviewing || !cards) return;
    if (learnTest.current) {
      const again = learning?.again;
      // A new stretch's line joins the session's lines (‹ Previous); one
      // learnt again is one of them already.
      if (!again && replaying) {
        const ls = [...lines, { moves: extend(replaying), missed: missedPlies }];
        setLines(ls);
        setCursor(ls.length - 1);
      }
      endLearning();
      if (again || !autoNext) return;
      const t = window.setTimeout(() => startLine(cards, anyLine), 1100);
      return () => window.clearTimeout(t);
    }
    if (!autoNext) return;
    const t = window.setTimeout(nextLine, 1100);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // The arrow keys, Home and End step through a review.
  useEffect(() => {
    if (!replaying || !reviewing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, select, textarea")) return;
      const to = e.key === "ArrowLeft" ? path.length - 1 : e.key === "ArrowRight" ? path.length + 1
        : e.key === "Home" ? 0 : e.key === "End" ? replaying.length : null;
      if (to === null) return;
      e.preventDefault();
      step(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaying, reviewing, path]);

  // A new session: the cards read, or the lines changed. A move made the
  // main one: the session goes on, the move at hand asked again.
  useEffect(() => {
    if (!cards) return;
    if (keepPlace.current) {
      keepPlace.current = false;
      go(path);
      return;
    }
    setAnyLine(false);
    setTally({ right: 0, wrong: 0, fresh: 0 });
    // A step come back to: its lines kept, one of them opened.
    const back = study?.open;
    if (back?.lines.length) {
      const i = back.at === "last" ? back.lines.length - 1 : 0;
      setLines(back.lines);
      setCursor(i);
      if (back.review) reviewLine(back.lines[i].moves); else testAgain(back.lines[i].moves);
      return;
    }
    setLines([]);
    startLine(cards, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards === null, drill]);

  // The opponent's move, after a moment; a known move, quickly.
  useEffect(() => {
    if (!cards) return;
    if (phase === "opponent" && replaying && target) {
      const t = window.setTimeout(() => go([...path, target]), 450);
      return () => window.clearTimeout(t);
    }
    if (phase === "opponent") {
      const t = window.setTimeout(() => {
        const pick = opponentMove(drill, path, asked(cards, !anyLine), Date.now(), anyLine, allowed());
        if (!pick) { setPhase("lineDone"); return; }
        go([...path, pick]);
      }, 450);
      return () => window.clearTimeout(t);
    }
    if (phase === "auto" && target) {
      const t = window.setTimeout(() => go([...path, target]), 250);
      return () => window.clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, path]);

  // The drill's line done: it joins the session's lines, to come back to
  // (‹ Previous); with Auto off it waits — test it again, review it, or the
  // next; with Auto on the next one, after a moment, a miss or none.
  useEffect(() => {
    if (phase !== "lineDone" || !cards) return;
    // On to its end — where the run stopped (nothing further due) the
    // chapter's main continuation, to the end of the line.
    const ls = [...lines, { moves: extend(path), missed: missedPlies }];
    setLines(ls);
    setCursor(ls.length - 1);
    if (!autoNext) { setPhase("lineEnd"); return; }
    const t = window.setTimeout(() => startLine(cards, anyLine), 1100);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  /** On to the study's next step, with what this one did. */
  const nextStudyStep = () => study?.onNext?.({ reviewed: reviewed.current.size, fresh: taught.current, right: tally.right, wrong: tally.wrong });

  // A study step done: with Auto on, on to the next by itself.
  useEffect(() => {
    if (phase !== "sessionDone" || anyLine || !autoNext || !study?.onNext || study.pauseAfter) return;
    const t = window.setTimeout(nextStudyStep, 1100);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, anyLine, autoNext]);

  /** An event kept, and the card as it now stands (`played`: at a miss, the
   *  move played instead). */
  const keep = (key: string, kind: EventKind, played?: string) => {
    const e = drillEvent(key, kind, Date.now(), played);
    const next = { ...(cards ?? {}), [key]: applyEvent(cards?.[key], kind, e.at) };
    setCards(next);
    void store.record(e);
    return next;
  };

  /** One's move answered: its card on, or back. */
  const answer = (node: PNode, correct: boolean, played?: string) => {
    const key = drill.cardOf.get(node);
    if (!key || !cards || answered.current.has(key)) return cards ?? {};
    answered.current.add(key);
    if (!metHere.current.has(key)) reviewed.current.add(key);
    log?.answer(key, correct);
    setTally((t) => (correct ? { ...t, right: t.right + 1 } : { ...t, wrong: t.wrong + 1 }));
    if (!correct && played) {
      setPlayedBy((p) => ({ ...p, [key]: { ...(p[key] ?? {}), [played]: (p[key]?.[played] ?? 0) + 1 } }));
    }
    return keep(key, correct ? "right" : "wrong", played);
  };

  /** A miss: what the history says — the move played instead before. */
  const missHint = (asked: PNode, played: string | undefined): string => {
    const key = drill.cardOf.get(asked);
    if (!key || !played) return "";
    const parts: string[] = [];
    const before = playedBy[key]?.[played] ?? 0;
    if (before >= 1) parts.push(`You have played ${played} here ${before + 1} times.`);
    return parts.length ? ` ${parts.join(" ")}` : "";
  };


  /** The figures of the position at hand: the moves from it. */
  const statsHere = () => (path.length ? path[path.length - 1].stats : chapter.start.stats);

  const onMove = (uci: string): boolean => {
    // In a test of a line, its move is the one asked; another of the
    // session's moves here is a miss.
    const node = replaying ? (target?.uci === uci ? target : null) : matchOwn(drill, path, uci);
    if (phase === "show") {
      // A new move: played as shown, it is met — asked later in the session.
      if (!node || node !== target) return false;
      const key = drill.cardOf.get(node);
      let cs = cards ?? {};
      let t = today;
      if (key && !cs[key]) {
        studyKeys.current.add(key);
        metHere.current.add(key);
        taught.current++;
        log?.shown(key);
        cs = keep(key, "shown");
        t = { ...today, met: today.met + 1 };
        setToday(t);
        saveNewToday(t);
        setTally((x) => ({ ...x, fresh: x.fresh + 1 }));
      }
      if (key) answered.current.add(key);
      setNote(null);
      go([...path, node], cs, anyLine, t);
      return true;
    }
    if (phase === "missed") {
      if (!node) return false;
      setNote(null);
      go([...path, node]);
      return true;
    }
    if (phase !== "own") return false;
    if (node) {
      // Right. Tested again, a move right moves no card on — it was just seen.
      const cs = replaying && !learnTest.current ? cards ?? {} : answer(node, true);
      setNote({ text: `✓ ${node.san}`, tone: "good" });
      go([...path, node], cs);
      return true;
    }
    // A miss: the move asked comes back, shown with its figures; the line
    // stops at its end, to be replayed.
    const main = target ?? nextMoves(drill, path)[0];
    if (!main) return false;
    // Another book's (or chapter's) move here, where one's books disagree:
    // a miss all the same — the move asked is this chapter's — said whose.
    const other = otherMove(main, uci);
    const whoseNote = other ? (() => {
      const src = other.sources.find((x) => x.chapter_id !== chapterId) ?? other.sources[0];
      const whose = src.book === chapter.book.name ? `the chapter “${src.chapter}”` : `“${src.book}”`;
      return ` ${other.san} is ${whose}'s move here; this chapter plays ${main.san}.`;
    })() : "";
    const played = sanOf(drill.fenBefore.get(main), uci);
    const hint = whoseNote + missHint(main, played);
    answer(main, false, played);
    setMissedPlies((m) => (m.includes(path.length) ? m : [...m, path.length]));
    const book = `The book move is ${describeBookMove(main, statsHere())}`;
    setNote({ text: hint ? `${book}${/[.!?)]$/.test(book) ? "" : "."}${hint}` : book, tone: "bad" });
    setPhase("missed");
    setTarget(main);
    return false;
  };

  /** The moves one's books disagree on at the position of `asked` (one's
   *  own move, by its card's position), where they do. */
  const disagreed = (asked: PNode | null | undefined): OtherMove[] | undefined => {
    const key = asked ? drill.cardOf.get(asked) : undefined;
    return key && conflicts ? conflicts.get(key.split(":")[0]) : undefined;
  };
  /** Another source's move here, played instead of the one asked. */
  function otherMove(asked: PNode, uci: string): OtherMove | undefined {
    return disagreed(asked)?.find((m) => m.uci === uci && m.uci !== asked.uci && m.sources.some((x) => x.chapter_id !== chapterId));
  }

  const counts = cards ? cardCounts(drill, cards, Date.now()) : null;
  // A chapter's drill: the moves it has to do, as the cards stood when it
  // began — those due, and the new ones the day still takes.
  const planned = useMemo(() => {
    if (!counts || study) return 0;
    const fresh = perDay === 0 ? counts.fresh : Math.min(counts.fresh, Math.max(0, budget - today.met));
    return counts.due + counts.hardDue + fresh;
  }, [cards === null, study]); // eslint-disable-line react-hooks/exhaustive-deps
  /** A new move where one has learnt another of one's own before, in the
   *  same position — the book's move changed: that move, in SAN. */
  // The move: one shown, or — a stretch walked through — one's new move
  // just played; `before`, the moves to its position.
  const knewInstead = useMemo(() => {
    if (!cards) return null;
    const last = path.length ? path[path.length - 1] : null;
    const walked = learning && reviewing && last && path.length > learning.start && sideToMove(path) !== color ? last : null;
    const move = phase === "show" ? target : walked;
    const before = phase === "show" ? path : path.slice(0, -1);
    if (!move) return null;
    const key = drill.cardOf.get(move);
    if (!key || key.indexOf(":") < 0 || (walked && cards[key])) return null;
    const pos = key.slice(0, key.indexOf(":") + 1);
    const other = Object.entries(cards).find(([k, c]) => k !== key && k.startsWith(pos) && c.right + c.wrong > 0);
    if (!other) return null;
    const uci = other[0].slice(pos.length);
    try {
      return { was: new Chess(fenAfter(drill, before)).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san, now: move.san };
    } catch { return null; }
  }, [phase, target, cards, drill, path, learning, reviewing, color]);
  const fen = fenAfter(drill, path);
  const promotions = Object.fromEntries((replaying ? replaying.slice(path.length, path.length + 1) : nextMoves(drill, path)).filter((n) => n.uci.length === 5).map((n) => [n.uci.slice(0, 4), n.uci[4]]));
  const s = drill.session;
  const hint = (phase === "show" || phase === "missed") && target ? squares(target.uci) : null;
  // In a review, where the chapter branches: the line's move and the
  // chapter's others here (not those switched off), the most played first.
  const here = path.length ? path[path.length - 1].children : chapter.tree;
  const shareHere = (n: PNode) => statsHere()?.moves.find(([san]) => bareSan(san) === bareSan(n.san))?.[1] ?? 0;
  const branches = phase === "review" && target
    ? here.filter((n) => n !== target && !n.off).sort((a, b) => shareHere(b) - shareHere(a))
    : [];
  const movesLayer = branches.length > 0 && !!target;
  // The book's arrows and circles on the move just played.
  const lastPlayed = path.length ? path[path.length - 1] : null;
  const bookArrows = reviewing && lastPlayed ? (lastPlayed.arrows ?? []).map((c) => ({ from: c.slice(1, 3), to: c.slice(3, 5), color: bookColor(c[0]) })) : [];
  const bookCircles = reviewing && lastPlayed ? (lastPlayed.circles ?? []).map((c) => ({ square: c.slice(1, 3), color: bookColor(c[0]) })) : [];
  const bookLayer = bookArrows.length + bookCircles.length > 0;
  // Both: the kept choice, else the book's (the author's own); one: that one.
  // A stretch being learnt: the book's own, where it has them.
  const shown: Layer | null = bookLayer && movesLayer ? (learning ? "book" : layer ?? "book") : bookLayer ? "book" : movesLayer ? "moves" : null;
  const arrows = shown === "book" ? bookArrows
    : shown === "moves" && target
      // The line's last: drawn on top.
      ? [...branches.slice(0, BRANCH_ARROWS).map((n) => ({ ...squares(n.uci), color: BRANCH_COLOR })), { ...squares(target.uci), color: HINT_COLOR }]
      : [];
  const pickLayer = (l: Layer) => { setLayer(l); try { localStorage.setItem(LAYER_KEY, l); } catch { /* per-device convenience only */ } };
  const pickTab = (t: Tab) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* per-device convenience only */ } };
  /** The chapter's line through the moves `p`: on down its main
   *  continuation (switched-off moves aside), joining the session's lines —
   *  the drill's line in progress kept first — and reviewed from the ply
   *  `at` (a test, if one is on, is left). */
  const openLineThrough = (p: PNode[], at: number) => {
    if (!cards) return;
    const moves = [...p];
    for (let next = moves[moves.length - 1]?.children.find((c) => !c.off); next; next = next.children.find((c) => !c.off)) moves.push(next);
    let ls = lines;
    if (cursor === null && path.length) ({ ls } = keepLine());
    const next = [...ls, { moves, missed: [] }];
    setLines(next);
    setCursor(next.length - 1);
    reviewLine(moves, at);
  };
  /** One of the chapter's moves here played: the line's own, a step on in
   *  its review; another, its line reviewed from there instead (a stretch
   *  being learnt left — its new moves come again). */
  const reviewBranch = (n: PNode) => {
    if (reviewing && replaying?.[path.length] === n) { step(path.length + 1); return; }
    endLearning();
    openLineThrough([...path, n], path.length + 1);
  };
  const budgetUsed = perDay > 0 && today.met >= budget;
  // A line being tested (the drill, a test again, a stretch's test): the
  // tabs hidden, where the session stands below the board instead.
  const testing = !reviewing && (phase === "own" || phase === "missed" || phase === "auto" || phase === "opponent");
  const done = reviewed.current.size + taught.current;
  // The round's figures: as kept now, where the study keeps them; else as
  // the step began, with this step's.
  const now = study?.round?.now?.();
  const roundReviewed = now ? now.reviewed : (study?.round?.reviewed ?? 0) + reviewed.current.size;
  const roundFresh = now ? now.fresh : (study?.round?.fresh ?? 0) + taught.current;
  const roundRight = now ? now.right ?? 0 : (study?.round?.right ?? 0) + tally.right;
  const roundWrong = now ? now.wrong ?? 0 : (study?.round?.wrong ?? 0) + tally.wrong;
  const progress = study?.round
    ? (study.learn
      ? `New ${Math.min(roundFresh, study.round.news)}${Number.isFinite(study.round.news) ? ` of ${study.round.news}` : ""}`
      : `Move ${Math.min(roundReviewed + (testing ? 1 : 0), study.round.reviews)} of ${study.round.reviews}`)
    : planned
      ? `Move ${Math.min(done + (testing ? 1 : 0), planned)} of ${planned}`
      : null;
  const boardActive = phase === "own" || phase === "show" || phase === "missed";
  const mode: Mode = reviewing ? "review" : "test";
  const atEnd = phase === "lineEnd" || phase === "replayEnd";
  // The line at hand, as a record: the one replayed or the drill's just done.
  const atLine = cursor !== null ? lines[cursor] : null;
  // The line's moves, when they are known: in a replay, or the drill's done
  // (in progress, the opponent may still turn either way).
  const lineMoves = replaying ?? (atEnd ? atLine?.moves ?? null : null);
  // The line at hand's moves, for the tree: the drill's in progress on
  // down the main continuation.
  const onLine = useMemo(() => new Set(lineMoves ?? (cursor !== null ? atLine?.moves ?? [] : extend(path))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lineMoves, cursor, atLine, path, drill]);

  // One's books disagreeing at the move asked: the chapter's own move is
  // asked, and the status says whose.
  const split = phase === "own" ? disagreed(target ?? nextMoves(drill, path)[0]) : undefined;
  const status = phase === "loading" ? (loadError ? `Your cards could not be read: ${loadError}` : "Reading your cards…")
    : learning && reviewing ? `${learning.again ? "Learning again" : `Learning new moves${study?.round && Number.isFinite(study.round.news) ? ` (${roundFresh} of ${study.round.news} learnt)` : ""}`} — ${path.length < (replaying?.length ?? 0) ? "step through (▶), then Test" : "now Test"}`
    : phase === "review" ? "" // the toggle and the steps say it
    : phase === "own" ? (split ? `Your move — as in ${chapter.book.name}` : (() => {
      const k = target ? drill.cardOf.get(target) : undefined;
      return k && cards?.[k]?.hard ? "Your move — a difficult one" : "Your move";
    })())
    : phase === "show" ? "New move — play it"
    : phase === "missed" ? "Play the book move"
    : phase === "opponent" || phase === "auto" ? "…"
    : phase === "lineDone" ? "Line done"
    : phase === "lineEnd" ? "Line done — Test it again, Review it, or Next"
    : phase === "replayEnd" ? (reviewing ? "End of the line — Test it, or Next" : "Test done — again, Review it, or Next")
    : anyLine ? "Every line drilled" : study?.pauseAfter ? "Done reviewing moves" : study ? "Done in this chapter" : "Done for today";
  // The review done, the new moves next: a pause, with only the way on.
  const pausing = phase === "sessionDone" && !anyLine && !!cards && !!study?.onNext && !!study.pauseAfter;
  // The chapter's comment on the move at hand — in a review, the move just
  // played, where the line is being understood; in the drill and a test, the
  // move shown or missed (before, it could give away the move).
  const commentOn = reviewing ? lastPlayed : phase === "missed" || phase === "show" ? target : null;
  const comment = reviewing && !lastPlayed ? chapter.start.comment : commentOn?.comment;
  const pre = commentOn?.pre;
  const pill = "h-8 px-3 rounded-full text-label-md hover:brightness-110";
  const tool = "h-8 px-2 rounded-md text-label-md text-primary hover:bg-primary/8 disabled:opacity-35 disabled:hover:bg-transparent";
  const withComments = useMemo(() => hasComments(chapter), [chapter]);
  // The chapter's moves from the position on the board — the main move
  // first, then its alternatives, every line of the chapter, not only the
  // one drilled — where it has more than one; while one's own move here is
  // asked too, before it is played. `bookNext`: the line's move from here,
  // marked — in the book's moves and the database's — where it is known:
  // shown, missed, or the line reviewed.
  const bookHere = (lastPlayed ? lastPlayed.children : chapter.tree).filter((n) => !n.off);
  const bookChoice = bookHere.length > 1 ? bookHere : [];
  const bookNext = reviewing ? replaying?.[path.length] ?? null : (phase === "show" || phase === "missed") ? target : null;
  const mineHere = lastPlayed ? lastPlayed.mine : chapter.start.mine;
  const evalHere = statsHere()?.eval;

  // The position asked of the server's Stockfish: under way, what went wrong.
  const [evaluating, setEvaluating] = useState(false);
  const [, setEvaluated] = useState(0);
  const [evalError, setEvalError] = useState<string | null>(null);
  useEffect(() => setEvalError(null), [path]);
  const evaluate = async () => {
    const node = lastPlayed;
    if (!onEvaluate || !node || evaluating) return;
    setEvaluating(true);
    setEvalError(null);
    try {
      // Put on the node: the board shown again, the drill and its place
      // untouched (a new revision would rebuild the drill, and start over).
      await onEvaluate(node, fen);
      setEvaluated((n) => n + 1);
    } catch (e) {
      setEvalError(e instanceof Error ? e.message : String(e));
    } finally {
      setEvaluating(false);
    }
  };

  // One's move made the main one: which is being saved, and what went wrong.
  const [promoting, setPromoting] = useState<PNode | null>(null);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  useEffect(() => setPromoteError(null), [path]);
  const ownHere = sideToMove(path) === color;
  const promote = async (n: PNode) => {
    if (!onPromote || promoting) return;
    const main = bookHere[0];
    if (!window.confirm(`Play ${n.san} here from now on?\n\nIt becomes the main move of “${chapter.name}” on the server${main ? `; ${main.san} an alternative` : ""}.`)) return;
    setPromoting(n);
    setPromoteError(null);
    try {
      await onPromote([...path, n]);
      keepPlace.current = true;
      setRev((r) => r + 1);
    } catch (e) {
      setPromoteError(e instanceof Error ? e.message : String(e));
    } finally {
      setPromoting(null);
    }
  };


  const learnMore = () => {
    if (!cards) return;
    const t = { ...today, extra: today.extra + perDay };
    setToday(t);
    saveNewToday(t);
    startLine(cards, false, t);
  };

  /** The move text of the line at hand: in a review, the whole line, the
   *  move tapped stepped to; in a test, the moves so far (the rest would be
   *  given away), the move tapped reviewed from there; the drill's line
   *  done, whole, with its misses. */
  const lineTab = () => {
    const missed = [...new Set([...(atLine?.missed ?? []), ...missedPlies])];
    if (replaying && reviewing) {
      return <LineText moves={replaying} missed={missed} at={path.length - 1} onPick={(i) => step(i + 1)} />;
    }
    if (atEnd && atLine) {
      return <LineText moves={atLine.moves} missed={missed} onPick={(i) => reviewLine(atLine.moves, i + 1)} />;
    }
    return <LineText moves={path} missed={missed} more={phase !== "sessionDone"}
      onPick={cards ? (i) => { const { ls, i: k } = keepLine(); reviewLine(replaying ?? ls[k].moves, i + 1); } : undefined} />;
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface text-on-surface touch-pan-y overscroll-x-none"
      // A swipe in a review steps a move: to the left on, to the right back
      // (as turning a page). Not one begun on a piece to be moved. The
      // browser leaves sideways swipes alone here (pan-y): a swipe to the
      // right was going back a page in Chrome.
      onTouchStart={(e) => {
        const t = e.touches[0];
        const onBoard = !!board.current?.contains(e.target as Node);
        swipe.current = reviewing && e.touches.length === 1 ? { x: t.clientX, y: t.clientY, t: Date.now(), onBoard } : null;
      }}
      onTouchEnd={(e) => {
        const s0 = swipe.current;
        swipe.current = null;
        if (!s0 || !reviewing) return;
        if (s0.onBoard && boardActive) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - s0.x, dy = t.clientY - s0.y;
        if (Math.abs(dx) < 40 || Math.abs(dx) < 2 * Math.abs(dy) || Date.now() - s0.t > 800) return;
        step(path.length + (dx < 0 ? 1 : -1));
      }}>
      {/* On a short screen (the phone sideways) one line. */}
      <div className="shrink-0 flex items-center gap-3 px-3 py-2 short:py-1 border-b border-outline/40">
        <div className="min-w-0 flex-1 short:flex short:items-baseline short:gap-2">
          <div className="text-body-md truncate short:text-label-md">{chapter.name}</div>
          <div className="text-label-sm text-on-surface-variant truncate short:min-w-0">{study ? `${study.label} · ` : ""}{chapter.book.name} · as {color === "white" ? "White" : "Black"}</div>
        </div>
        {onClose && (
          <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">Close</button>
        )}
      </div>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        {/* The board: on the phone (portrait) a square the width of the
            screen, whatever the panel says — a longer message must not
            shrink it or move it; on wider screens (the phone sideways, the
            desktop) a square of the height, the panel taking the rest of
            the width (at least 20rem of it). */}
        <div className={`shrink-0 w-full aspect-square ${roomy ? "max-h-[30dvh]" : "max-h-[60dvh]"} md:max-h-none md:w-auto md:h-full md:max-w-[calc(100%-20rem)] flex p-2`}>
          <div ref={board} className="flex-1 min-h-0 min-w-0 flex">
          <DrillBoard fen={fen} orientation={color} active={boardActive} onMove={onMove}
            promotions={promotions} lastMove={lastMove} hint={hint} arrows={arrows} circles={shown === "book" ? bookCircles : []} />
          </div>
        </div>
        <div className="flex-1 min-h-0 min-w-0 md:min-w-80 flex flex-col border-t md:border-t-0 md:border-l border-outline/40">
          <div className="shrink-0 px-3 pt-2 flex flex-col gap-2">
            {/* The session's lines, back and forth; test or review, from here. */}
            <div className="flex items-center gap-1">
              <button onClick={prevLine} disabled={!canPrev} className={tool} title="The line before this one">‹ Previous</button>
              <div className="flex-1 flex justify-center">
                <div className="inline-flex rounded-full border border-outline/40 overflow-hidden" role="group" aria-label="Test or review">
                  {(["test", "review"] as const).map((m) => (
                    <button key={m} onClick={() => learning && reviewing ? (m === "test" && testIt()) : setMode(m)} aria-pressed={mode === m}
                      title={m === "test" ? "Your moves asked where due, the opponent's played; a miss counts. At the end: the line again" : "Step through the line with its comments, the moves' figures and Stockfish at the end; nothing asked"}
                      className={`h-7 px-3 text-label-md ${mode === m ? "bg-secondary-container text-on-secondary-container" : "text-on-surface-variant hover:bg-on-surface/8"}`}>
                      {m === "test" ? "Test" : learning && reviewing ? "Learn" : "Review"}
                    </button>
                  ))}
                </div>
              </div>
              <button onClick={nextLine} disabled={!canNext} className={tool} title="The line after this one; after the last, a new line">Next ›</button>
              {/* Filled: on — the next line by itself; outlined: off — a stop
                  at every line's end. */}
              <button onClick={toggleAutoNext} aria-pressed={autoNext}
                title={autoNext ? "Going on to the next line by itself — tap to stop at every line's end" : "Stopping at every line's end — tap to go on to the next line by itself"}
                className={`shrink-0 h-7 px-2.5 rounded-full border text-label-md ${autoNext ? "bg-secondary-container text-on-secondary-container border-transparent" : "border-outline/40 text-on-surface-variant hover:bg-on-surface/8"}`}>
                Auto
              </button>
            </div>
            {/* Stepping through the review. */}
            {replaying && reviewing && (
              <div className="flex items-center gap-1">
                {([["first", learning?.start ?? 0, learning ? "To the stretch's start (Home)" : "To the start (Home)"], ["back", path.length - 1, "A move back (←)"], ["on", path.length + 1, "A move on (→)"], ["last", replaying.length, "To the end (End)"]] as const).map(([icon, to, title], i) => {
                  const off = i < 2 ? path.length <= (learning?.start ?? 0) : path.length >= replaying.length;
                  // Learning, at the stretch's end: the step on is the test.
                  if (icon === "on" && learning && off && testReady) return (
                    <button key={icon} onClick={testIt} title="Test the line: replayed from its start, your moves asked"
                      className="h-9 flex-1 inline-flex items-center justify-center rounded-md bg-primary text-on-primary text-label-lg">
                      Test
                    </button>
                  );
                  return (
                    <button key={icon} onClick={() => step(to)} disabled={off} title={title} aria-label={title}
                      className="h-9 flex-1 inline-flex items-center justify-center rounded-md bg-surface-container text-on-surface hover:bg-on-surface/8 disabled:opacity-35">
                      <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true"><path d={STEP_ICONS[icon]} /></svg>
                    </button>
                  );
                })}
              </div>
            )}
            {/* The pause before the new moves: the way on beside the status. */}
            {pausing ? (
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-title-sm">{status}</div>
                <button onClick={nextStudyStep} className={`${pill} bg-primary text-on-primary`}>
                  {study?.nextLabel ?? "Next ›"}
                </button>
              </div>
            ) : status && <div className={`text-title-sm ${phase === "missed" ? "text-error" : phase === "show" ? "text-primary" : ""}`}>{status}</div>}
            {/* A line known, gone hazy: its stretch learnt again. */}
            {!learning && (phase === "review" || atEnd) && (
              <div>
                <button onClick={learnAgain} className={`${pill} border border-outline/60 text-primary hover:bg-primary/8`}
                  title="Step through this stretch of the line — its comments, the book's arrows, the opponent's replies — then test it">
                  Learn this stretch again
                </button>
              </div>
            )}
            {/* A new move: the book's, and how it stands among the moves
                played here (the figures in Moves). */}
            {phase === "show" && target && (
              <div className="text-body-sm">The book plays {describeBookMove(target, statsHere())}</div>
            )}
            {/* The book's move here changed (a variation promoted): the one
                known before is the habit to unlearn. */}
            {knewInstead && (
              <div className="text-body-sm text-tertiary">Changed: the book now plays {knewInstead.now} here — you knew {knewInstead.was}.</div>
            )}
            {phase !== "show" && note && (
              <div className={`text-body-sm ${note.tone === "bad" ? "text-on-surface" : note.tone === "good" ? "text-success" : "text-on-surface-variant"}`}>{note.text}</div>
            )}
            {phase === "sessionDone" && !anyLine && study?.pauseAfter && (
              <div className="text-body-sm text-on-surface">The moves due are done. Look back over the lines with ‹ Previous, or go on to the new moves.</div>
            )}
            {phase === "sessionDone" && !anyLine && (
              <div className="text-body-sm">
                {pausing && study?.round ? <>This round: {roundReviewed} reviewed · <span className="text-success">{roundRight} right</span> · <span className="text-error">{roundWrong} missed</span></>
                  : <>{tally.right + tally.wrong} reviewed · {tally.fresh} new</>}
                {!study && counts && counts.fresh > 0 && perDay > 0 && (
                  <> · {counts.fresh} new left in these lines — about {Math.ceil(counts.fresh / perDay)} {Math.ceil(counts.fresh / perDay) === 1 ? "day" : "days"} at {perDay} a day</>
                )}
              </div>
            )}
            {phase === "sessionDone" && cards && !pausing && (
              <div className="flex gap-2 flex-wrap pb-1">
                {study?.onNext && (
                  <button onClick={nextStudyStep} className={`${pill} bg-primary text-on-primary`}>
                    {study.nextLabel ?? "Next ›"}
                  </button>
                )}
                {!anyLine && !study && budgetUsed && counts && counts.fresh > 0 && (
                  <button onClick={learnMore} className={`${pill} bg-primary text-on-primary`}>
                    Learn {Math.min(perDay, counts.fresh)} more today
                  </button>
                )}
                <button onClick={() => { setAnyLine(true); startLine(cards, true); }} className={`${pill} bg-secondary-container text-on-secondary-container`}>
                  Keep drilling
                </button>
              </div>
            )}
          </div>

          {/* While a line is tested, the tabs hidden (the test asks from
              memory): where the session stands instead. */}
          {testing && (
            <div className="shrink-0 mt-1 mx-3 pt-2 border-t border-outline/40 text-body-sm text-on-surface-variant space-y-1">
              {progress && !anyLine && <div className="text-title-sm text-on-surface tabular-nums">{progress}</div>}
              {/* A study: the round's answers so far, its steps before this one counted. */}
              {study?.round
                ? <div>This round: <span className="text-success">{roundRight} right</span> · <span className="text-error">{roundWrong} missed</span></div>
                : <div>This session: <span className="text-success">{tally.right} right</span> · <span className="text-error">{tally.wrong} missed</span>{tally.fresh > 0 && <> · {tally.fresh} new</>}</div>}
              {study?.round?.difficult && (
                <div>Round {study.round.n}: {study.round.difficult.cleared + study.round.difficult.missed} difficult — {study.round.difficult.cleared} cleared</div>
              )}
              {study?.round && (
                <div>Round {study.round.n}: {roundReviewed} of {study.round.reviews} reviewed
                  {" · "}{roundFresh}{Number.isFinite(study.round.news) ? ` of ${study.round.news}` : ""} new</div>
              )}
              {study?.round?.chapter && <div>Chapter {study.round.chapter.n} of {study.round.chapter.of} to review</div>}
            </div>
          )}
          {/* What there is to know, by kind; a dot where there is something
              here now one might not expect. */}
          {!testing && (<>
          <div className="shrink-0 mt-1 px-2 flex border-b border-outline/40 overflow-x-auto" role="tablist">
            {TABS.map((t) => {
              const dot = (t.id === "comments" && !!comment) || (t.id === "engine" && !!lastPlayed?.engine) || (t.id === "reference" && bookChoice.length > 0);
              return (
                <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => pickTab(t.id)}
                  className={`h-9 px-1.5 text-label-md whitespace-nowrap border-b-2 -mb-px ${tab === t.id ? "border-primary text-primary" : "border-transparent text-on-surface-variant hover:text-on-surface"}`}>
                  {t.label}
                  {dot && tab !== t.id && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-primary align-middle" aria-label="something here" />}
                </button>
              );
            })}
            <button onClick={() => setRoomy((r) => !r)} aria-pressed={roomy} title={roomy ? "The board back to its size" : "More room to read: the board made small"}
              aria-label={roomy ? "The board back to its size" : "More room to read"}
              className="md:hidden ml-auto shrink-0 w-9 h-9 inline-flex items-center justify-center rounded-md text-on-surface-variant hover:bg-on-surface/8">
              <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
                <path d={roomy ? "M12 20l-5-5h3V9H7l5-5 5 5h-3v6h3z" : "M7 14h10l-5 5zM7 10h10l-5-5z"} />
              </svg>
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3" role="tabpanel">
            {tab === "line" && (<>
              {lineTab()}
              {/* Both kinds of arrows here: which to draw. */}
              {bookLayer && movesLayer && (
                <div className="flex items-center gap-2 text-label-md">
                  <span className="text-on-surface-variant">Arrows</span>
                  <div className="inline-flex rounded-full border border-outline/40 overflow-hidden">
                    {(["book", "moves"] as const).map((l) => (
                      <button key={l} onClick={() => pickLayer(l)}
                        className={`h-7 px-3 ${shown === l ? "bg-secondary-container text-on-secondary-container" : "text-on-surface-variant hover:bg-on-surface/8"}`}>
                        {l === "book" ? "Book" : "Moves"}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {/* The chapter's other moves here, in their arrows' colour: one
                  tapped is reviewed instead. */}
              {movesLayer && target && (
                <div className="text-label-md flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-on-surface-variant">Here the line plays</span>
                  <span className="font-mono font-semibold" style={{ color: HINT_COLOR }}>{target.san}</span>
                  <span className="text-on-surface-variant">· also in the chapter:</span>
                  {/* The most played drawn (in their colour when the moves are
                      shown); the rest only listed. */}
                  {branches.map((n, i) => (
                    <button key={n.uci} onClick={() => reviewBranch(n)} title="Review this one instead"
                      className={`font-mono font-semibold underline-offset-2 hover:underline ${shown === "moves" && i < BRANCH_ARROWS ? "" : "text-on-surface-variant"}`}
                      style={shown === "moves" && i < BRANCH_ARROWS ? { color: BRANCH_COLOR } : undefined}>{n.san}</button>
                  ))}
                </div>
              )}
              {!reviewing && phase !== "sessionDone" && phase !== "loading" && (
                <div className="text-label-sm text-on-surface-variant">A move tapped is reviewed from there.</div>
              )}
            </>)}
            {tab === "tree" && (<>
              <Tree nodes={chapter.tree} path={[]} inSession={drill.inSession} onLine={onLine} at={lastPlayed} pick={(p) => openLineThrough(p, p.length)} />
              <div className="text-label-sm text-on-surface-variant">
                <b className="font-semibold text-primary">Blue</b>: this line · plain: the session's others · grey: left out at {Math.round(coverage * 100)}% ·
                <s> struck</s>: switched off. A move tapped is reviewed from there — its line, out of a test.
              </div>
            </>)}
            {tab === "comments" && (<>
              {pre && <div className="text-body-sm italic text-on-surface-variant">{pre}</div>}
              {comment && <div className="text-body-sm">{comment}</div>}
              {!comment && !pre && (
                <div className="text-label-sm text-on-surface-variant">
                  {!withComments ? "Sent without its comments — send it again with comments to see them here."
                    : reviewing || phase === "missed" || phase === "show" ? "No comment on this move."
                    : "The chapter's comments are shown in a review, and on a move shown or missed."}
                </div>
              )}
            </>)}
            {tab === "engine" && (() => {
              // The position on the board, wherever it is in the line:
              // Stockfish's, kept (the analysis, the Engine panel, one asked
              // for); else the database's stored one; checkmate or
              // stalemate; or the server asked.
              const sf = lastPlayed?.engine;
              const over = sf || !path.length ? null : lineOver(drill, path);
              return (<>
                {sf ? (
                  <div className="text-body-sm">
                    Position evaluation: <span className="font-semibold tabular-nums">{fmtEval(sf.eval)}</span>
                    <span className="text-on-surface-variant"> · {sf.name}, depth {sf.depth}</span>
                  </div>
                ) : over ? (
                  <div className="text-body-sm">Position evaluation: <span className="font-semibold">{over}</span>.</div>
                ) : (<>
                  {evalHere ? (
                    <div className="text-body-sm">
                      Position evaluation: <span className="font-semibold tabular-nums">{fmtEval(evalHere)}</span><span className="text-on-surface-variant"> · a stored evaluation</span>
                    </div>
                  ) : (
                    <div className="text-label-sm text-on-surface-variant">No engine evaluation of this position.</div>
                  )}
                  {onEvaluate && lastPlayed && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <button onClick={() => void evaluate()} disabled={evaluating}
                        title="Stockfish on the server, to the depth the ends of the lines are analysed at; kept there and on this phone"
                        className="h-8 px-3 rounded-full text-label-md border border-outline/60 text-primary hover:bg-primary/8 disabled:opacity-50">
                        {evaluating ? "Evaluating on the server…" : "Evaluate on the server"}
                      </button>
                      {evaluating && <span className="text-label-sm text-on-surface-variant">up to a minute or two</span>}
                    </div>
                  )}
                  {evalError && <div className="text-label-sm text-error">{evalError}</div>}
                </>)}
              </>);
            })()}
            {tab === "reference" && (<>
              {bookChoice.length > 0 && (
                <div className="text-label-md space-y-0.5">
                  <div className="text-on-surface-variant">The book's moves here</div>
                  {bookChoice.map((n, i) => {
                    const m = statsHere()?.moves.find(([san]) => bareSan(san) === bareSan(n.san));
                    const line = n === bookNext;
                    return (
                      <div key={n.uci} className={`flex items-center gap-2 ${line ? "text-on-surface font-medium" : "text-on-surface-variant"}`}>
                        <button onClick={() => reviewBranch(n)} disabled={!cards} title="Play this move: its line reviewed"
                          className="w-16 shrink-0 font-mono truncate text-left rounded-sm underline-offset-2 hover:underline hover:bg-on-surface/8">
                          {Math.floor(path.length / 2) + 1}{path.length % 2 ? "…" : "."}{n.san}
                        </button>
                        <span className="w-20 shrink-0">{i === 0 ? "main" : "alternative"}</span>
                        <span className="flex-1 min-w-0 tabular-nums" title="Its share of the games here, and the score for the side playing it">
                          {m ? `${Math.round(m[1] * 100)}% · scores ${Math.round(m[2] * 100)}%` : "not in the database"}
                        </span>
                        {onPromote && ownHere && i > 0 && (
                          <button onClick={() => void promote(n)} disabled={!!promoting}
                            title="Play this move here from now on: the chapter's main move, on the server"
                            className="shrink-0 h-7 px-2 rounded-full text-label-md text-primary border border-primary/40 hover:bg-primary/8 disabled:opacity-40">
                            {promoting === n ? "Saving…" : "Make main"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {promoteError && <div className="text-error">{promoteError}</div>}
                  <div className="text-label-sm text-on-surface-variant">
                    A move tapped: played, its line reviewed{onPromote && ownHere ? " · Make main: your move here from now on" : ""}.
                  </div>
                </div>
              )}
              {/* One's other books' (and chapters') moves here, where they
                  disagree with this one — not while the move is asked. */}
              {ownHere && phase !== "own" && (() => {
                const node = bookHere[0];
                const ms = node ? disagreed(node) : undefined;
                if (!ms) return null;
                const others = ms.map((m) => ({ ...m, sources: m.sources.filter((x) => x.chapter_id !== chapterId) })).filter((m) => m.sources.length);
                if (!others.length) return null;
                const no = `${Math.floor(path.length / 2) + 1}${path.length % 2 ? "…" : "."}`;
                return (
                  <div className="text-label-md space-y-0.5">
                    <div className="text-on-surface-variant">Your other books here</div>
                    {others.map((m) => (
                      <div key={m.uci} className="flex items-baseline gap-2">
                        <span className="w-16 shrink-0 font-mono">{no}{m.san}</span>
                        <span className="flex-1 min-w-0 text-on-surface-variant">
                          {m.sources.map((x) => (x.book === chapter.book.name ? `this book · ${x.chapter}` : `${x.book} · ${x.chapter}`)).join("; ")}
                          {m.uci === node.uci ? " — as here" : ""}
                        </span>
                      </div>
                    ))}
                    <div className="text-label-sm text-on-surface-variant">Asked here: this chapter's move — another book's counts as a miss.</div>
                  </div>
                );
              })()}
              {/* The database's moves from the position on the board, as the
                  book's above. */}
              <MoveStats move={bookNext} ply={path.length} stats={statsHere()} own={sideToMove(path) === color} analysed={!!chapter.start.stats}
                markOf={sideToMove(path) !== color ? (san) => {
                  const n = bookHere.find((x) => bareSan(x.san) === bareSan(san));
                  return !n ? "none" : drill.inSession.has(n) ? "lines" : "book";
                } : undefined} />
              {chapter.mine && mineHere && mineHere.games > 0 && (
                <div className="text-label-md">
                  <span className="text-on-surface-variant">Your games through here: </span>
                  {mineHere.games} · +{mineHere.w} ={mineHere.d} −{mineHere.l}
                  {mineHere.perf != null && <span className="text-on-surface-variant"> · performance {mineHere.perf}</span>}
                  {(reviewing || atEnd) && mineHere.moves.length > 0 && (
                    <span className="text-on-surface-variant"> · you played {mineHere.moves.map(([san, n]) => `${san} ${n}×`).join(", ")}</span>
                  )}
                </div>
              )}
            </>)}
            {tab === "session" && (<>
              <div className="flex items-center gap-3 flex-wrap">
                <label className="flex items-center gap-1.5 text-label-md text-on-surface-variant"
                  title="The lines drilled: the most played first, until they take in this share of the games that stay in the chapter">
                  Lines
                  <select value={coverage} onChange={(e) => { const c = Number(e.target.value); setCoverage(c); saveCoverage(c); }}
                    className="h-7 px-1 rounded-sm bg-surface-container border border-outline/40 text-on-surface text-label-md">
                    {COVERAGE_CHOICES.map((c) => <option key={c} value={c}>{Math.round(c * 100)}%</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-label-md text-on-surface-variant"
                  title="Below 100%: the lines' ends cut where they get rare — a move valued by the share of the chapter's games that reach it (the opponent's moves lower it, yours never), the least valued cut first, the longest line first among equals, keeping the same share of the lines' use; the book's variations nobody plays go first">
                  <input type="checkbox" checked={cut} onChange={(e) => { setCut(e.target.checked); saveCut(e.target.checked); }} className="accent-primary" />
                  Cut rare ends{cut && (coverage >= 1 ? <span className="text-on-surface-variant"> · none at 100%</span> : s.cut > 0 && <span className="text-on-surface-variant"> · {s.cut} {s.cut === 1 ? "move" : "moves"} cut</span>)}
                </label>
                <label className="flex items-center gap-1.5 text-label-md text-on-surface-variant"
                  title={study ? "New moves in each round of the Study, with three times as many moves due" : "How many new moves a day takes in, across the whole repertoire; moves due again are always asked"}>
                  {study ? "New per round" : "New a day"}
                  <select value={perDay} onChange={(e) => {
                    const n = Number(e.target.value);
                    setPerDay(n);
                    saveNewPerDay(n);
                    if (cards && (phase === "sessionDone" || phase === "lineDone")) startLine(cards, anyLine);
                  }}
                    className="h-7 px-1 rounded-sm bg-surface-container border border-outline/40 text-on-surface text-label-md">
                    {NEW_PER_DAY_CHOICES.map((n) => <option key={n} value={n}>{n === 0 ? "all" : n}</option>)}
                  </select>
                </label>
              </div>
              <div className="text-body-sm text-on-surface-variant space-y-1">
                {progress && !anyLine && <div className="text-on-surface tabular-nums">{progress}</div>}
                <div>{s.lines.length} of {s.of} lines · {Math.round(s.coverage * 100)}% of the games</div>
                {study?.round?.difficult && (
                  <div>Round {study.round.n}: {study.round.difficult.cleared + study.round.difficult.missed} difficult — {study.round.difficult.cleared} cleared</div>
                )}
                {study?.round && (
                  <div className="text-on-surface">
                    Round {study.round.n}: {roundReviewed} of {study.round.reviews} reviewed
                    {" · "}{roundFresh}{Number.isFinite(study.round.news) ? ` of ${study.round.news}` : ""} new
                  </div>
                )}
                {study?.book && cards && (() => { const b = study.book(cards); return <div>The book: {b.due} due · {b.fresh} new{b.hard ? ` · ${b.hard} difficult` : ""}</div>; })()}
                {counts && <div>{study ? `This chapter${study.round?.chapter ? ` (${study.round.chapter.n} of ${study.round.chapter.of} to review)` : ""}: ` : ""}{counts.total} moves · {counts.fresh} new · {counts.due} due{counts.hard ? ` · ${counts.hard} difficult` : ""}</div>}
                {study?.outside != null && outsideNote(study.outside, coverage, cut) && (
                  <div className="text-tertiary">{outsideNote(study.outside, coverage, cut)}</div>
                )}
                {perDay > 0 && <div>New today: {today.met} of {budget}</div>}
                {study?.round && <div>This round: <span className="text-success">{roundRight} right</span> · <span className="text-error">{roundWrong} missed</span></div>}
                <div>{study ? "This chapter" : "This session"}: <span className="text-success">{tally.right} right</span> · <span className="text-error">{tally.wrong} missed</span>{tally.fresh > 0 && <> · {tally.fresh} new</>}</div>
              </div>
            </>)}
          </div>
          </>)}
        </div>
      </div>
    </div>
  );
}
