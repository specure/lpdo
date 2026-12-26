// A Study round's difficult moves (#327), shared by the desktop and the
// phone: up to ten of the book's moves in the backlog — missed three times
// after learning (drill.ts `review`) — the longest there first, whether due
// or not (bookReview `planRound`). In two steps:
//
// 1. Look — each move's position, the book's move as a green arrow, the
//    move one keeps playing there instead as a red one, the drill's tabs;
//    the book's move played on the board to go on. The whole line can be
//    stepped through (the drill's step buttons, ← →), the tabs following.
// 2. Test — the same moves in a shuffled order, each line played from the
//    start up to the position (at the drill's pace), the move asked, the tabs hidden. Right at the
//    first answer: cleared — out of the backlog, learnt again (asked
//    tomorrow, then on the usual ladder). A miss counts, with the move
//    played; the move stays in the backlog, and is shown, played, and asked
//    again at the end (that answer moves nothing).
//
// Then, optionally, the moves reviewed in the order tested, as in the look
// step, with ‹ and › — and on with the round's reviews.

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { LpdoChapter, PNode, Side } from "./format";
import type { LogSession } from "./studyLog";
import DrillBoard, { HINT_COLOR } from "./DrillBoard";
import { fmtEval, STEP_ICONS, Tree, type OtherMove } from "./DrillView";
import MoveStats from "./MoveStats";
import { bareSan } from "./format";
import { buildDrill, drillEvent, type CardStore, type Drill, type Played } from "./drill";
import { movesText, pathTo, sanOf, uciOf, usualMiss } from "./difficult";

/** The replay's pace, the drill's own (DrillView): an opponent's move, one's own. */
const OPPONENT_MS = 450;
const OWN_MS = 250;
const MISS_COLOR = "rgba(211, 47, 47, 0.8)";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** A difficult move: its card, where it is (the first chapter that has it on
 *  the drill's lines), the moves to it and the position. */
export interface Item { key: string; book: string; color: Side; drill: Drill; node: PNode; path: PNode[]; fen: string }

/** The moves `keys` (in that order) on the drill's lines of the book's
 *  chapters `pkgs` (in the book's order), each in the first that has it. */
export function difficultItems(pkgs: LpdoChapter[], keys: string[], book: string, color: Side, coverage: number, cut: boolean): Item[] {
  const want = new Set(keys);
  const out = new Map<string, Item>();
  for (const pkg of pkgs) {
    const drill = buildDrill(pkg, coverage, cut);
    for (const [node, key] of drill.cardOf) {
      if (!want.has(key) || out.has(key)) continue;
      const path = pathTo(drill, node);
      const fen = drill.fenBefore.get(node);
      if (!path || !fen) continue;
      out.set(key, { key, book, color, drill, node, path, fen });
    }
  }
  return keys.flatMap((k) => out.get(k) ?? []);
}

function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const sq = (uci: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4) });
const same = (a: string, b: string) => a.slice(0, 4) === b.slice(0, 4) && (a[4] ?? "q") === (b[4] ?? "q");

type Tab = "line" | "tree" | "comments" | "engine" | "moves" | "session";
const TABS: { id: Tab; label: string }[] = [
  { id: "line", label: "Line" }, { id: "tree", label: "Tree" }, { id: "comments", label: "Comments" },
  { id: "engine", label: "Engine" }, { id: "moves", label: "Moves" }, { id: "session", label: "Session" },
];
const TAB_KEY = "lpdoDifficultTab";
const readTab = (): Tab => { try { const v = localStorage.getItem(TAB_KEY); return TABS.some((t) => t.id === v) ? (v as Tab) : "moves"; } catch { return "moves"; } };

type Phase = "look" | "replay" | "ask" | "missed" | "right" | "results" | "again";

/** What the step came to: moves cleared, and those left in the backlog. */
export interface DifficultResult { cleared: number; missed: number }

export default function DifficultRun({ items, label, store, conflicts, log, onDone, onClose, onEvaluate }: {
  /** The round's difficult moves (`difficultItems`), at least one. */
  items: Item[];
  /** The header's title: "Study · round 2". */
  label: string;
  store: CardStore;
  conflicts?: Map<string, OtherMove[]>;
  /** Where the answers are logged: the Study's session. */
  log?: LogSession;
  /** On with the round. */
  onDone: (r: DifficultResult) => void;
  onClose: () => void;
  /** The position after `node` (`fen`) evaluated by the server's Stockfish:
   *  put on the node, its chapter kept (see DrillView). Absent: no server. */
  onEvaluate?: (chapter: LpdoChapter, node: PNode, fen: string) => Promise<void>;
}) {
  const [playedBy, setPlayedBy] = useState<Played>({});
  const [phase, setPhase] = useState<Phase>("look");
  const [lookAt, setLookAt] = useState(0);
  // The test: the moves in a shuffled order, and the ones missed asked
  // again at its end (indices into `items`).
  const [queue, setQueue] = useState<number[]>([]);
  const [qAt, setQAt] = useState(0);
  const [fen, setFen] = useState(items[0].fen);
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(items[0].path.length ? sq(items[0].path[items[0].path.length - 1].uci) : null);
  const [note, setNote] = useState<{ text: string; tone: "good" | "bad" | "info" } | null>(null);
  // The first answers (by item): right — cleared — or missed.
  const [first, setFirst] = useState<Map<number, boolean>>(new Map());
  const [tab, setTab] = useState<Tab>(readTab);
  const pickTab = (t: Tab) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* per device only */ } };
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  const timer = useRef<number | null>(null);
  const clearTimer = () => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => clearTimer, []);
  const moving = useRef(false);

  useEffect(() => {
    if (!store.played) return;
    void store.played().then((p) => { if (!gone.current) setPlayedBy(p); }, () => {});
  }, [store]);

  // The moves reviewed after the test: in the order tested (each once).
  const [againAt, setAgainAt] = useState(0);
  const testOrder = [...new Set(queue)];
  const item: Item | undefined = phase === "look" ? items[lookAt]
    : phase === "again" ? items[testOrder[againAt]]
    : phase === "results" ? undefined
    : items[queue[qAt]];
  const cleared = [...first.values()].filter(Boolean).length;
  const missed = [...first.values()].filter((r) => !r).length;

  /** A move's position on the board, the move before it marked. */
  const showAt = (it: Item) => { setFen(it.fen); setLastMove(it.path.length ? sq(it.path[it.path.length - 1].uci) : null); };

  /** The review's move `at` (of the order tested) on the board. */
  function showAgain(at: number) {
    setAgainAt(at);
    showAt(items[testOrder[at]]);
    setNote(null);
    setPhase("again");
  }

  /** The test: the moves shuffled. */
  function startTest() {
    clearTimer();
    moving.current = false;
    const q = shuffled(items.map((_, i) => i));
    setQueue(q);
    setNote(null);
    replayTo(q, 0);
  }

  /** The line to the move at `q[at]` played from the start, then asked. */
  function replayTo(q: number[], at: number) {
    clearTimer();
    setQAt(at);
    const it = items[q[at]];
    const board = new Chess(START_FEN);
    const fens: { fen: string; last: { from: string; to: string } | null }[] = [{ fen: START_FEN, last: null }];
    for (const m of it.path) {
      try { board.move(m.san); } catch { break; }
      fens.push({ fen: board.fen(), last: sq(m.uci) });
    }
    setPhase("replay");
    let i = 0;
    const tick = () => {
      if (gone.current) return;
      setFen(fens[i].fen);
      setLastMove(fens[i].last);
      i++;
      // As the drill plays a line: the opponent's moves after a moment, one's own quickly.
      if (i < fens.length) { timer.current = window.setTimeout(tick, ((i - 1) % 2 === 0) === (it.color === "white") ? OWN_MS : OPPONENT_MS); return; }
      setFen(it.fen);
      setPhase("ask");
    };
    tick();
  }

  /** On from the move answered right (or played after a miss). */
  function nextInTest(q: number[], at: number) {
    if (at + 1 < q.length) { replayTo(q, at + 1); return; }
    setNote(null);
    setPhase("results");
  }

  /** Another book's (or chapter's) move here, where one's books disagree —
   *  a miss all the same; the note says whose it is. */
  const otherMove = (it: Item, uci: string) => {
    const ms = conflicts?.get(it.key.split(":")[0]);
    return ms?.find((m) => same(m.uci, uci) && !same(m.uci, it.node.uci) && m.sources.some((x) => x.chapter_id !== it.drill.chapter.chapter.id));
  };

  /** What the history says: the move played instead (this one, or the
   *  usual one), and how often. */
  const habit = (it: Item, played?: string): string => {
    const usual = played ? { san: played, n: playedBy[it.key]?.[played] ?? 0 } : usualMiss(playedBy[it.key]);
    return usual && usual.n >= 1 ? `You have played ${usual.san} here ${usual.n} ${usual.n === 1 ? "time" : "times"}.` : "";
  };

  const onMove = (uci: string): boolean => {
    if (!item) return false;
    if (phase === "look") {
      if (!same(uci, item.node.uci)) { setNote({ text: `Play the book's move: ${item.node.san} (the green arrow).`, tone: "info" }); return false; }
      if (moving.current) return false;
      setNote(null);
      // The move played on the board, then on to the next half a second later.
      moving.current = true;
      try { const b = new Chess(item.fen); b.move(item.node.san); setFen(b.fen()); } catch { /* the position stays */ }
      setLastMove(sq(uci));
      const at = lookAt;
      timer.current = window.setTimeout(() => {
        moving.current = false;
        if (at + 1 < items.length) { setLookAt(at + 1); showAt(items[at + 1]); }
        else startTest();
      }, 500);
      return true;
    }
    if (phase === "missed") {
      if (!same(uci, item.node.uci) || moving.current) return false;
      setNote(null);
      // The move played on the board, then on half a second later; asked
      // again at the end.
      moving.current = true;
      try { const b = new Chess(item.fen); b.move(item.node.san); setFen(b.fen()); } catch { /* the position stays */ }
      setLastMove(sq(uci));
      const q = [...queue, queue[qAt]];
      setQueue(q);
      const at = qAt;
      timer.current = window.setTimeout(() => { moving.current = false; nextInTest(q, at); }, 500);
      return true;
    }
    if (phase !== "ask") return false;
    const idx = queue[qAt];
    if (same(uci, item.node.uci)) {
      if (!first.has(idx)) {
        // Right at the first answer: cleared.
        setFirst((f) => new Map(f).set(idx, true));
        log?.difficult(item.key, true);
        void store.record(drillEvent(item.key, "cleared", Date.now()));
      }
      setNote({ text: first.has(idx) ? `✓ ${item.node.san}` : `✓ ${item.node.san} — out of the difficult moves; asked again tomorrow.`, tone: "good" });
      try { const b = new Chess(item.fen); b.move(item.node.san); setFen(b.fen()); } catch { /* the position stays */ }
      setLastMove(sq(uci));
      setPhase("right");
      const q = queue, at = qAt;
      timer.current = window.setTimeout(() => nextInTest(q, at), first.has(idx) ? 700 : 1100);
      return true;
    }
    // Another book's move here (one's books disagree): a miss all the same, said whose.
    const other = otherMove(item, uci);
    const src = other && (other.sources.find((x) => x.chapter_id !== item.drill.chapter.chapter.id) ?? other.sources[0]);
    const whose = other && src ? `${other.san} is “${src.book === item.book ? src.chapter : src.book}”'s move here; this chapter plays ${item.node.san}.` : "";
    const played = sanOf(item.fen, uci);
    const hint = [whose, habit(item, played)].filter(Boolean).join(" ");
    if (!first.has(idx)) {
      // A first miss counts, the move played kept; the move stays difficult.
      setFirst((f) => new Map(f).set(idx, false));
      log?.difficult(item.key, false);
      void store.record(drillEvent(item.key, "wrong", Date.now(), played));
      if (played) setPlayedBy((p) => ({ ...p, [item.key]: { ...(p[item.key] ?? {}), [played]: (p[item.key]?.[played] ?? 0) + 1 } }));
    }
    setNote({ text: `The book move is ${item.node.san}.${hint ? ` ${hint}` : ""}`, tone: "bad" });
    setPhase("missed");
    return false;
  };

  // The line explored (look and review steps): the moves to the move, the
  // move, and the chapter's main continuation after it; the ply stepped to
  // (null: at the move).
  const [explore, setExplore] = useState<number | null>(null);
  const lineOf = (it: Item): PNode[] => {
    const out = [...it.path, it.node];
    for (let n = it.node.children[0]; n; n = n.children[0]) out.push(n);
    return out;
  };
  const exploring = (phase === "look" || phase === "again") && explore !== null && !!item;
  const line = useMemo(() => (item && (phase === "look" || phase === "again") ? lineOf(item) : []), [item, phase]); // eslint-disable-line react-hooks/exhaustive-deps
  const lineFens = useMemo(() => {
    const b = new Chess(START_FEN);
    const out = [START_FEN];
    for (const m of line) { try { b.move(m.san); } catch { break; } out.push(b.fen()); }
    return out;
  }, [line]);
  /** A step through the line, to ply `k` (clamped); at the move's own ply,
   *  back in the look (or review) position. */
  const stepTo = (k: number) => {
    if (!item) return;
    const at = Math.max(0, Math.min(lineFens.length - 1, k));
    if (at === item.path.length) { setExplore(null); setFen(item.fen); setLastMove(at ? sq(line[at - 1].uci) : null); return; }
    setExplore(at);
    setFen(lineFens[at]);
    setLastMove(at ? sq(line[at - 1].uci) : null);
  };
  const ply = explore ?? item?.path.length ?? 0;
  // A new move looked at or reviewed: at its position.
  useEffect(() => { setExplore(null); }, [item, phase]);
  // The arrow keys step through the line (look and review).
  useEffect(() => {
    if (phase !== "look" && phase !== "again") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); stepTo(ply - 1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepTo(ply + 1); }
      else if (e.key === "Home") { e.preventDefault(); stepTo(0); }
      else if (e.key === "End") { e.preventDefault(); stepTo(lineFens.length - 1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const arrows = useMemo(() => {
    if (!item) return [];
    // Exploring: the line's next move.
    if (exploring) return ply < line.length ? [{ ...sq(line[ply].uci), color: HINT_COLOR }] : [];
    const out: { from: string; to: string; color: string }[] = [];
    if (phase === "look" || phase === "missed" || phase === "again") out.push({ ...sq(item.node.uci), color: HINT_COLOR });
    if (phase === "look" || phase === "again") {
      const u = usualMiss(playedBy[item.key]);
      const uci = u ? uciOf(item.fen, u.san) : null;
      if (uci && !same(uci, item.node.uci)) out.push({ ...sq(uci), color: MISS_COLOR });
    }
    return out;
  }, [item, phase, playedBy, exploring, ply, line]);

  const pill = "h-8 px-3 rounded-full text-label-md";
  // The position on the board asked of the server's Stockfish: under way
  // (its node), what went wrong.
  const [evaluating, setEvaluating] = useState<PNode | null>(null);
  const [, setEvaluated] = useState(0);
  const [evalError, setEvalError] = useState<string | null>(null);
  useEffect(() => setEvalError(null), [fen]);
  const evaluate = async (chapter: LpdoChapter, node: PNode, at: string) => {
    if (!onEvaluate || evaluating) return;
    setEvaluating(node);
    setEvalError(null);
    try {
      await onEvaluate(chapter, node, at);
      setEvaluated((n) => n + 1);
    } catch (e) {
      setEvalError(e instanceof Error ? e.message : String(e));
    } finally {
      setEvaluating(null);
    }
  };
  const done = phase === "results";
  const shown = item;
  const status = phase === "look" ? "Look — play the green arrow's move"
    : phase === "replay" ? "The line…"
    : phase === "ask" ? "Your move"
    : phase === "missed" ? "Play the book move"
    : phase === "again" ? "Review"
    : "Right";
  // The look and review steps' tabs (hidden in the test, which asks from memory), of the position at hand.
  const tabs = (it: Item) => {
    const comment = [it.node.pre, it.node.comment].filter(Boolean).join(" ");
    const ply = it.path.length;
    const before = ply ? it.path[ply - 1] : null;
    const stats = before ? before.stats : it.drill.chapter.start.stats;
    const mine = before ? before.mine : it.drill.chapter.start.mine;
    const no = `${Math.floor(ply / 2) + 1}${ply % 2 ? "…" : "."}`;
    const siblings = (before ? before.children : it.drill.chapter.tree);
    const after = it.node.engine?.eval ?? it.node.stats?.eval;
    return (
      <div className="flex flex-col min-h-0 border-t border-outline/40 -mx-3 mt-1">
        <div className="flex items-center gap-2 px-3 border-b border-outline/40 overflow-x-auto" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => pickTab(t.id)}
              className={`h-9 px-1.5 text-label-md whitespace-nowrap border-b-2 -mb-px ${tab === t.id ? "border-primary text-primary" : "border-transparent text-on-surface-variant hover:text-on-surface"}`}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="p-3 flex flex-col gap-3" role="tabpanel">
          {tab === "line" && (<>
            <div className="font-mono text-label-md leading-relaxed">
              {movesText(it.path) || "The start position"}{" "}
              <span className="font-semibold text-primary">{no}{it.node.san}</span>
            </div>
            <div className="text-label-sm text-on-surface-variant">{it.drill.chapter.name} · {it.book} · as {it.color === "white" ? "White" : "Black"}</div>
          </>)}
          {tab === "tree" && (<>
            <Tree nodes={it.drill.chapter.tree} path={[]} inSession={it.drill.inSession} onLine={new Set([...it.path, it.node])} at={it.node} pick={() => {}} />
            <div className="text-label-sm text-on-surface-variant"><b className="font-semibold text-primary">Blue</b>: the line to this move · plain: the drill's other lines · grey: left out by Lines.</div>
          </>)}
          {tab === "comments" && (comment
            ? <div className="text-body-sm whitespace-pre-wrap">{comment}</div>
            : <div className="text-label-sm text-on-surface-variant">No comment on this move.</div>)}
          {tab === "engine" && (<>
            {/* The position on the board: Stockfish's, kept; else the database's stored one; or the server asked. */}
            {before?.engine
              ? <div className="text-body-sm">Position evaluation: <span className="font-semibold tabular-nums">{fmtEval(before.engine.eval)}</span><span className="text-on-surface-variant"> · {before.engine.name}, depth {before.engine.depth}</span></div>
              : stats?.eval
              ? <div className="text-body-sm">Position evaluation: <span className="font-semibold tabular-nums">{fmtEval(stats.eval)}</span><span className="text-on-surface-variant"> · a stored evaluation</span></div>
              : <div className="text-label-sm text-on-surface-variant">No engine evaluation of this position.</div>}
            {!before?.engine && before && onEvaluate && (
              <div className="flex items-center gap-2 flex-wrap">
                <button onClick={() => { if (!moving.current) void evaluate(it.drill.chapter, before, fen); }} disabled={!!evaluating}
                  title="Stockfish on the server, to the depth the ends of the lines are analysed at; kept there and on this phone"
                  className="h-8 px-3 rounded-full text-label-md border border-outline/60 text-primary hover:bg-primary/8 disabled:opacity-50">
                  {evaluating === before ? "Evaluating on the server…" : "Evaluate on the server"}
                </button>
                {evaluating === before && <span className="text-label-sm text-on-surface-variant">up to a minute or two</span>}
              </div>
            )}
            {evalError && <div className="text-label-sm text-error">{evalError}</div>}
            {after && (
              <div className="text-body-sm">After {no}{it.node.san}: <span className="font-semibold tabular-nums">{fmtEval(after)}</span>
                {it.node.engine && <span className="text-on-surface-variant"> · {it.node.engine.name}, depth {it.node.engine.depth}</span>}</div>
            )}
          </>)}
          {tab === "moves" && (<>
            {siblings.length > 1 && (
              <div className="text-label-md space-y-0.5">
                <div className="text-on-surface-variant">The book's moves here</div>
                {siblings.map((n, i) => {
                  const m = stats?.moves.find(([san]) => bareSan(san) === bareSan(n.san));
                  return (
                    <div key={n.uci} className={`flex items-center gap-2 ${n === it.node ? "text-on-surface font-medium" : "text-on-surface-variant"}`}>
                      <span className="w-16 shrink-0 font-mono truncate">{no}{n.san}</span>
                      <span className="w-20 shrink-0">{i === 0 ? "main" : "alternative"}</span>
                      <span className="flex-1 min-w-0 tabular-nums">{m ? `${Math.round(m[1] * 100)}% · scores ${Math.round(m[2] * 100)}%` : "not in the database"}</span>
                    </div>
                  );
                })}
              </div>
            )}
            {othersText && <div className="text-label-md text-on-surface-variant">Your other books here: {othersText}.</div>}
            <MoveStats move={it.node} ply={ply} stats={stats} own analysed={!!it.drill.chapter.start.stats} />
            {mine && mine.games > 0 && (
              <div className="text-label-md">
                <span className="text-on-surface-variant">Your games through here: </span>
                {mine.games} · +{mine.w} ={mine.d} −{mine.l}
                {mine.perf != null && <span className="text-on-surface-variant"> · performance {mine.perf}</span>}
                {mine.moves.length > 0 && <span className="text-on-surface-variant"> · you played {mine.moves.map(([san, n]) => `${san} ${n}×`).join(", ")}</span>}
              </div>
            )}
          </>)}
          {tab === "session" && (
            <div className="text-body-sm text-on-surface-variant space-y-1">
              <div className="text-on-surface">{label} · difficult moves · {phase === "again" ? `review ${againAt + 1} of ${testOrder.length}` : `look ${lookAt + 1} of ${items.length}`}</div>
              {first.size > 0 && <div><span className="text-success">{cleared} cleared</span> · <span className="text-error">{missed} missed</span> at the first answer</div>}
              <div className="text-label-sm">The book's moves missed three times after learning, the longest waiting first. Look at each; then they are asked in a shuffled order, each in its line. Right at the first answer: out of the difficult moves, asked again tomorrow. A miss: it stays, to be looked at again next round. Then the moves due, then new ones.</div>
            </div>
          )}
        </div>
      </div>
    );
  };
  // One's other books' moves here, where they disagree with this chapter.
  const others = shown && !done ? (conflicts?.get(shown.key.split(":")[0]) ?? [])
    .map((m) => ({ ...m, sources: m.sources.filter((x) => x.chapter_id !== shown.drill.chapter.chapter.id) }))
    .filter((m) => m.sources.length && !same(m.uci, shown.node.uci)) : [];
  const othersText = others.map((m) => `${m.san} — ${m.sources.map((x) => (x.book === shown?.book ? x.chapter : x.book)).join(", ")}`).join("; ");
  return (
    <div className="h-full w-full flex flex-col bg-surface text-on-surface">
      <div className="shrink-0 flex items-center gap-3 px-3 py-2 short:py-1 border-b border-outline/40">
        <div className="min-w-0 flex-1 short:flex short:items-baseline short:gap-2">
          <div className="text-body-md truncate short:text-label-md">{label} · difficult moves</div>
          <div className="text-label-sm text-on-surface-variant truncate">
            {shown && !done ? shown.drill.chapter.name : `${items.length} looked at and tested`}
          </div>
        </div>
        <button onClick={onClose} className={`${pill} text-primary hover:bg-primary/8`}>Close</button>
      </div>
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <div className="shrink-0 w-full aspect-square max-h-[60dvh] md:max-h-none md:w-auto md:h-full md:max-w-[calc(100%-20rem)] flex p-2">
          <div className="flex-1 min-h-0 min-w-0 flex">
            <DrillBoard fen={fen} orientation={items[0].color} active={(phase === "look" && !exploring) || phase === "ask" || phase === "missed"}
              onMove={onMove} lastMove={lastMove} arrows={arrows} />
          </div>
        </div>
        <div className="flex-1 min-h-0 min-w-0 md:min-w-80 flex flex-col border-t md:border-t-0 md:border-l border-outline/40 overflow-y-auto">
          <div className="px-3 py-2 flex flex-col gap-2 text-body-sm">
            {done ? (<>
              <div className="text-title-sm">Difficult moves done</div>
              <div>
                <span className="text-success">{cleared} of {items.length} cleared</span> — right at the first answer: asked again tomorrow, then further apart.
                {missed > 0 && <> <span className="text-error">{missed} missed</span>: still difficult, looked at again next round.</>}
              </div>
              <div className="flex gap-2 flex-wrap">
                <button onClick={() => showAgain(0)}
                  title="The moves again, in the order they were tested: each position with the book's move, its tabs; nothing asked"
                  className={`${pill} border border-outline/60 text-primary hover:bg-primary/8`}>
                  Review these moves
                </button>
                <button onClick={() => onDone({ cleared, missed })} className={`${pill} bg-primary text-on-primary hover:brightness-110`}>Continue ›</button>
              </div>
            </>) : shown && (<>
              {/* Where the step stands: which move, of how many. */}
              <div className="text-label-md text-on-surface-variant tabular-nums">
                {phase === "look" ? `Look ${lookAt + 1} of ${items.length}`
                  : phase === "again" ? `Review ${againAt + 1} of ${testOrder.length}`
                  : `Test ${Math.min(qAt + 1, queue.length)} of ${queue.length}`}
                {first.size > 0 && <> · <span className="text-success">{cleared} cleared</span> · <span className="text-error">{missed} missed</span></>}
              </div>
              <div className={`text-title-sm ${phase === "missed" ? "text-error" : phase === "right" ? "text-success" : ""}`}>{status}</div>
              {phase === "again" && (() => {
                const r = first.get(testOrder[againAt]);
                return (<>
                  <div>The book plays <b>{shown.node.san}</b> here.
                    {r === true && <span className="text-success"> Cleared.</span>}
                    {r === false && <span className="text-error"> Missed at the first answer.</span>}
                  </div>
                  {habit(shown) && <div className="text-tertiary">{habit(shown)}</div>}
                  {othersText && <div className="text-on-surface-variant">Your other books here: {othersText}. Asked: this chapter's move.</div>}
                  <div className="flex gap-2 items-center flex-wrap">
                    <button onClick={() => showAgain(againAt - 1)} disabled={againAt === 0}
                      className={`${pill} text-primary hover:bg-primary/8 disabled:opacity-40`} aria-label="The move before">‹ Previous</button>
                    <button onClick={() => showAgain(againAt + 1)} disabled={againAt + 1 >= testOrder.length}
                      className={`${pill} text-primary hover:bg-primary/8 disabled:opacity-40`} aria-label="The next move">Next ›</button>
                    <span className="flex-1" />
                    <button onClick={() => setPhase("results")} className={`${pill} text-primary hover:bg-primary/8`}>Back to the results</button>
                    <button onClick={() => onDone({ cleared, missed })} className={`${pill} bg-primary text-on-primary hover:brightness-110`}>Continue ›</button>
                  </div>
                </>);
              })()}
              {phase === "look" && (<>
                <div>The book plays <b>{shown.node.san}</b> here.</div>
                {habit(shown) && <div className="text-tertiary">{habit(shown)}</div>}
                {othersText && <div className="text-on-surface-variant">Your other books here: {othersText}. Asked: this chapter's move.</div>}
                <div className="flex gap-2">
                  <button onClick={startTest} className={`${pill} border border-outline/60 text-on-surface-variant hover:bg-on-surface/8`}>Skip to the test</button>
                </div>
              </>)}
              {note && <div className={note.tone === "good" ? "text-success" : note.tone === "bad" ? "text-on-surface" : "text-on-surface-variant"}>{note.text}</div>}
              {/* The tabs in the look and review steps; the test asks from memory. */}
              {(phase === "look" || phase === "again") && (<>
                {/* Through the line: from the start, past the move, to the end of the chapter's main continuation. */}
                <div className="flex items-center gap-1">
                  {([["first", 0, "To the start (Home)"], ["back", ply - 1, "A move back (←)"], ["on", ply + 1, "A move on (→)"], ["last", lineFens.length - 1, "To the end of the line (End)"]] as const).map(([icon, to, label]) => (
                    <button key={icon} onClick={() => stepTo(to)} aria-label={label} title={label}
                      disabled={(to < ply && ply === 0) || (to > ply && ply >= lineFens.length - 1)}
                      className="h-9 flex-1 inline-flex items-center justify-center rounded-md bg-surface-container text-on-surface hover:bg-on-surface/8 disabled:opacity-35">
                      <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true"><path d={STEP_ICONS[icon]} /></svg>
                    </button>
                  ))}
                </div>
                {exploring && (
                  <div className="flex items-center gap-2">
                    <span className="flex-1 min-w-0 truncate text-label-md text-on-surface-variant">
                      {ply ? `After ${Math.floor((ply - 1) / 2) + 1}${(ply - 1) % 2 ? "…" : "."}${line[ply - 1].san}` : "The start"}
                    </span>
                    <button onClick={() => stepTo(shown.path.length)} className={`${pill} bg-secondary-container text-on-secondary-container hover:brightness-110`}>
                      Back to the move
                    </button>
                  </div>
                )}
                {tabs(exploring ? { ...shown, path: line.slice(0, Math.min(ply, line.length - 1)), node: line[Math.min(ply, line.length - 1)] } : shown)}
              </>)}
            </>)}
          </div>
        </div>
      </div>
    </div>
  );
}
