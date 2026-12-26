// The Difficult drill (#327), shared by the desktop and the phone: one's
// difficult moves — missed twice after learning, not yet cleared (drill.ts
// `review`) — in batches of BATCH, those due first. Each batch in two steps:
//
// 1. Look — each move's position, the book's move as a green arrow, the
//    move one keeps playing there instead as a red one (and how often), the
//    chapter's comment; the book's move played on the board to go on. The
//    whole line can be stepped through (⏮ ◀ ▶ ⏭, ← →), the tabs following.
// 2. Test — the same moves in a shuffled order, each line played from the
//    start up to the position, the move asked. A miss shows the move, to be
//    played, and asks it again at the end of the batch.
//
// Practice only: nothing here moves a move on — a right answer keeps its
// schedule, due or not; a first miss counts (back to its ladder's start),
// with the move played. The schedule moves on in the Study.
//
// 3. Review (optional, after a batch) — the batch's moves again, in the
//    order they were tested, as in the look step, stepped with ‹ and ›;
//    nothing asked. Then the batch's test again, or the next batch. A batch
// completed is kept as practised today (on this device): the drill started
// again the same day goes on with the moves not practised yet. Optional,
// beside the Study. Each book's practice goes in the study log as a drill
// of "Difficult moves".

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { LpdoChapter, PNode, Side } from "./format";
import { startSession, type LogSession } from "./studyLog";
import DrillBoard, { HINT_COLOR } from "./DrillBoard";
import { fmtEval, Tree, type OtherMove } from "./DrillView";
import MoveStats from "./MoveStats";
import { bareSan } from "./format";
import { buildDrill, drillCoverage, drillCut, drillEvent, type Card, type CardStore, type Drill, type Played } from "./drill";
import { clearPractised, markPractised, movesText, pathTo, practisedToday, sanOf, uciOf, usualMiss } from "./difficult";

/** Moves a batch looks at, then tests. */
export const BATCH = 10;
const MISS_COLOR = "rgba(211, 47, 47, 0.8)";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** A book's chapters (in the book's order) that may hold difficult moves. */
export interface DifficultBook { book: string; color: Side; chapters: { id: number; name: string }[] }

/** A difficult move: its card, where it is (the first chapter that has it on
 *  the drill's lines), the moves to it and the position. */
export interface Item { key: string; book: string; color: Side; drill: Drill; node: PNode; path: PNode[]; fen: string; due: boolean }

/** The difficult moves on the drill's lines, each once: those due first,
 *  then the soonest due. */
export function planDifficult(pkgs: { book: string; color: Side; pkg: LpdoChapter }[], cards: Record<string, Card>, now: number, coverage: number, cut: boolean): Item[] {
  const out = new Map<string, Item>();
  for (const { book, color, pkg } of pkgs) {
    const drill = buildDrill(pkg, coverage, cut);
    for (const [node, key] of drill.cardOf) {
      if (!cards[key]?.hard || out.has(key)) continue;
      const path = pathTo(drill, node);
      const fen = drill.fenBefore.get(node);
      if (!path || !fen) continue;
      out.set(key, { key, book, color, drill, node, path, fen, due: cards[key].due <= now });
    }
  }
  return [...out.values()].sort((a, b) => Number(b.due) - Number(a.due) || cards[a.key].due - cards[b.key].due);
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

type Phase = "loading" | "empty" | "allDone" | "look" | "replay" | "ask" | "missed" | "right" | "batchDone" | "done" | "again";

export default function DifficultRun({ title, books, load, store, conflicts, onClose }: {
  /** What is drilled: a book's name, or "" for the books shown. */
  title: string;
  books: DifficultBook[];
  load: (chapterId: number) => Promise<LpdoChapter>;
  store: CardStore;
  conflicts?: Map<string, OtherMove[]>;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  // Every difficult move, and how many of them were practised earlier today.
  const [all, setAll] = useState<Item[]>([]);
  const [earlier, setEarlier] = useState(0);
  const [playedBy, setPlayedBy] = useState<Played>({});
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [batch, setBatch] = useState(0);
  const [lookAt, setLookAt] = useState(0);
  // The test: the batch's moves in a shuffled order, and the ones missed
  // asked again at its end (indices into `items`).
  const [queue, setQueue] = useState<number[]>([]);
  const [qAt, setQAt] = useState(0);
  const [fen, setFen] = useState(START_FEN);
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(null);
  const [note, setNote] = useState<{ text: string; tone: "good" | "bad" | "info" } | null>(null);
  // The batch's first answers (by item), and the whole run's.
  const [first, setFirst] = useState<Map<number, boolean>>(new Map());
  const [total, setTotal] = useState({ right: 0, wrong: 0 });
  const [tab, setTab] = useState<Tab>(readTab);
  const pickTab = (t: Tab) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* per device only */ } };
  const logs = useRef(new Map<string, LogSession>());
  const logOf = (book: string, color: Side) => {
    const k = `${color}|${book}`;
    let l = logs.current.get(k);
    if (!l) logs.current.set(k, l = startSession({ kind: "drill", book, color, chapter: "Difficult moves" }));
    return l;
  };
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  const timer = useRef<number | null>(null);
  const clearTimer = () => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => clearTimer, []);

  useEffect(() => {
    void (async () => {
      try {
        const [cards, played] = await Promise.all([store.all(), store.played ? store.played().catch(() => ({})) : Promise.resolve({})]);
        const want = books.flatMap((b) => b.chapters.map((c) => ({ book: b.book, color: b.color, id: c.id })));
        const pkgs: { book: string; color: Side; pkg: LpdoChapter }[] = [];
        for (let i = 0; i < want.length; i += 3) {
          pkgs.push(...await Promise.all(want.slice(i, i + 3).map((w) => load(w.id).then((pkg) => ({ book: w.book, color: w.color, pkg })))));
        }
        const every = planDifficult(pkgs, cards, Date.now(), drillCoverage(), drillCut());
        if (gone.current) return;
        setPlayedBy(played);
        setAll(every);
        begin(every);
      } catch (e) {
        if (!gone.current) setError(String(e));
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** The moves not practised today, from the first batch; none left: said so. */
  function begin(every: Item[]) {
    if (!every.length) { setPhase("empty"); return; }
    const done = practisedToday();
    const its = every.filter((it) => !done.has(it.key));
    setEarlier(every.length - its.length);
    setItems(its);
    if (!its.length) { setPhase("allDone"); return; }
    startLook(0, its);
  }

  const batches = Math.ceil(items.length / BATCH);
  const inBatch = (b: number, its = items) => its.slice(b * BATCH, (b + 1) * BATCH);
  // The batch reviewed after its test: its moves in the order tested (each
  // once), which one, and the results screen to go back to.
  const [again, setAgain] = useState<{ at: number; back: "batchDone" | "done" } | null>(null);
  const testOrder = [...new Set(queue)];
  const item: Item | undefined = phase === "look" ? items[batch * BATCH + lookAt]
    : phase === "again" ? items[testOrder[again?.at ?? 0]]
    : items[queue[qAt]];

  /** The review's move `at` (of the order tested) on the board. */
  function showAgain(at: number, back: "batchDone" | "done") {
    const it = items[testOrder[at]];
    setAgain({ at, back });
    setFen(it.fen);
    setLastMove(it.path.length ? sq(it.path[it.path.length - 1].uci) : null);
    setNote(null);
    setPhase("again");
  }

  /** A batch's look step, from its first move. */
  function startLook(b: number, its = items) {
    clearTimer();
    moving.current = false;
    setBatch(b);
    setLookAt(0);
    setFirst(new Map());
    setNote(null);
    const it = its[b * BATCH];
    setFen(it.fen);
    setLastMove(it.path.length ? sq(it.path[it.path.length - 1].uci) : null);
    setPhase("look");
  }

  /** The batch's test: its moves shuffled — also again, after its results
   *  (a miss counting as in the first test). */
  function startTest() {
    clearTimer();
    moving.current = false;
    const q = shuffled(inBatch(batch).map((_, i) => batch * BATCH + i));
    setQueue(q);
    setFirst(new Map());
    setAgain(null);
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
      if (i < fens.length) { timer.current = window.setTimeout(tick, 160); return; }
      setFen(it.fen);
      setPhase("ask");
    };
    tick();
  }

  /** On from the move answered right (or played after a miss). */
  function nextInTest(q: number[], at: number) {
    if (at + 1 < q.length) { replayTo(q, at + 1); return; }
    setNote(null);
    markPractised(inBatch(batch).map((it) => it.key));
    setPhase(batch + 1 < batches ? "batchDone" : "done");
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
    if (!usual) return "";
    const parts: string[] = [];
    if (usual.n >= 1) parts.push(`You have played ${usual.san} here ${usual.n} ${usual.n === 1 ? "time" : "times"}.`);
    return parts.join(" ");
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
        if (at + 1 < inBatch(batch).length) {
          const it = items[batch * BATCH + at + 1];
          setLookAt(at + 1);
          setFen(it.fen);
          setLastMove(it.path.length ? sq(it.path[it.path.length - 1].uci) : null);
        } else {
          startTest();
        }
      }, 500);
      return true;
    }
    if (phase === "missed") {
      if (!same(uci, item.node.uci)) return false;
      setNote(null);
      // Asked again at the end of the batch.
      const q = [...queue, queue[qAt]];
      setQueue(q);
      nextInTest(q, qAt);
      return true;
    }
    if (phase !== "ask") return false;
    const idx = queue[qAt];
    if (same(uci, item.node.uci)) {
      if (!first.has(idx)) {
        setFirst((f) => new Map(f).set(idx, true));
        setTotal((t) => ({ ...t, right: t.right + 1 }));
        logOf(item.book, item.color).answer(item.key, true);
      }
      setNote({ text: `✓ ${item.node.san}`, tone: "good" });
      try { const b = new Chess(item.fen); b.move(item.node.san); setFen(b.fen()); } catch { /* the position stays */ }
      setLastMove(sq(uci));
      setPhase("right");
      const q = queue, at = qAt;
      timer.current = window.setTimeout(() => nextInTest(q, at), 700);
      return true;
    }
    // Another book's move here (one's books disagree): a miss all the same, said whose.
    const other = otherMove(item, uci);
    const src = other && (other.sources.find((x) => x.chapter_id !== item.drill.chapter.chapter.id) ?? other.sources[0]);
    const whose = other && src ? `${other.san} is “${src.book === item.book ? src.chapter : src.book}”'s move here; this chapter plays ${item.node.san}.` : "";
    const played = sanOf(item.fen, uci);
    const hint = [whose, habit(item, played)].filter(Boolean).join(" ");
    if (!first.has(idx)) {
      // A first miss counts: the card back to its ladder's start, the move played kept.
      setFirst((f) => new Map(f).set(idx, false));
      setTotal((t) => ({ ...t, wrong: t.wrong + 1 }));
      logOf(item.book, item.color).answer(item.key, false);
      void store.record(drillEvent(item.key, "wrong", Date.now(), played));
      if (played) setPlayedBy((p) => ({ ...p, [item.key]: { ...(p[item.key] ?? {}), [played]: (p[item.key]?.[played] ?? 0) + 1 } }));
    }
    setNote({ text: `The book move is ${item.node.san}.${hint ? ` ${hint}` : ""}`, tone: "bad" });
    setPhase("missed");
    return false;
  };

  // The arrows: the book's move in the look step and after a miss; the move
  // usually played instead, in the look step.
  // The line explored (look and review steps): the moves to the move, the
  // move, and the chapter's main continuation after it; the ply stepped to
  // (null: at the move).
  const [explore, setExplore] = useState<number | null>(null);
  const moving = useRef(false);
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
  if (phase === "allDone") {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant text-center">
        <div className="flex flex-col items-center gap-2 max-w-md">
          <span className="text-title-md text-on-surface">All {all.length} difficult {all.length === 1 ? "move" : "moves"} practised today</span>
          <span>The Study asks them when they are due. Practise them again now, if you like.</span>
        </div>
        <div className="flex gap-2">
          <button onClick={() => { clearPractised(); setTotal({ right: 0, wrong: 0 }); begin(all); }} className={`${pill} bg-primary text-on-primary hover:brightness-110`}>Practise again</button>
          <button onClick={onClose} className={`${pill} text-primary hover:bg-primary/8`}>Done</button>
        </div>
      </div>
    );
  }
  if (phase === "loading" || phase === "empty" || error) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant text-center">
        {error ? <span className="text-error">{error}</span>
          : phase === "loading" ? <span>Looking for your difficult moves…</span>
          : (
            <div className="flex flex-col items-center gap-2 max-w-md">
              <span className="text-title-md text-on-surface">No difficult moves{title ? ` in ${title}` : ""}</span>
              <span>A move becomes difficult when you miss it twice after learning it. It is asked more often until you know it again.</span>
            </div>
          )}
        <button onClick={onClose} className={`${pill} text-primary hover:bg-primary/8`}>{phase === "empty" ? "Done" : "Close"}</button>
      </div>
    );
  }

  const done = phase === "batchDone" || phase === "done";
  const shown = done ? undefined : item;
  const batchFirst = [...first.values()];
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
            {stats?.eval
              ? <div className="text-body-sm">Position evaluation: <span className="font-semibold tabular-nums">{fmtEval(stats.eval)}</span><span className="text-on-surface-variant"> · a stored evaluation</span></div>
              : <div className="text-label-sm text-on-surface-variant">No engine evaluation of this position.</div>}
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
              <div className="text-on-surface">Batch {batch + 1} of {batches} · {phase === "again" ? `review ${(again?.at ?? 0) + 1} of ${testOrder.length}` : `look ${lookAt + 1} of ${inBatch(batch).length}`}</div>
              <div>This batch: {[...first.values()].filter(Boolean).length} right · {[...first.values()].filter((r) => !r).length} missed at the first answer</div>
              <div>All batches: <span className="text-success">{total.right} right</span> · <span className="text-error">{total.wrong} missed</span>, of {items.length} difficult moves{earlier ? ` (${earlier} practised earlier today)` : ""}</div>
              <div className="text-label-sm">Look at each move of the batch; then they are asked in a shuffled order, each in its line. Practice: a right answer keeps a move's schedule; a first miss counts.</div>
            </div>
          )}
        </div>
      </div>
    );
  };
  // One's other books' moves here, where they disagree with this chapter.
  const others = shown ? (conflicts?.get(shown.key.split(":")[0]) ?? [])
    .map((m) => ({ ...m, sources: m.sources.filter((x) => x.chapter_id !== shown.drill.chapter.chapter.id) }))
    .filter((m) => m.sources.length && !same(m.uci, shown.node.uci)) : [];
  const othersText = others.map((m) => `${m.san} — ${m.sources.map((x) => (x.book === shown?.book ? x.chapter : x.book)).join(", ")}`).join("; ");
  return (
    <div className="h-full w-full flex flex-col bg-surface text-on-surface">
      <div className="shrink-0 flex items-center gap-3 px-3 py-2 short:py-1 border-b border-outline/40">
        <div className="min-w-0 flex-1 short:flex short:items-baseline short:gap-2">
          <div className="text-body-md truncate short:text-label-md">Difficult moves{title ? ` · ${title}` : ""}</div>
          <div className="text-label-sm text-on-surface-variant truncate">
            Batch {batch + 1} of {batches}{earlier ? ` (${earlier} practised earlier today)` : ""}
            {phase === "look" ? ` · look ${lookAt + 1} of ${inBatch(batch).length}`
              : phase === "again" ? ` · review ${(again?.at ?? 0) + 1} of ${testOrder.length}`
              : !done ? ` · test ${Math.min(qAt + 1, queue.length)} of ${queue.length}` : ""}
            {shown ? ` · ${shown.drill.chapter.name}${title ? "" : ` (${shown.book})`}` : ""}
          </div>
        </div>
        <div className="text-label-sm text-on-surface-variant tabular-nums whitespace-nowrap" title="Right · missed at the first answer">
          <span className="text-success">{total.right}</span> · <span className="text-error">{total.wrong}</span>
        </div>
        <button onClick={onClose} className={`${pill} text-primary hover:bg-primary/8`}>Close</button>
      </div>
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <div className="shrink-0 w-full aspect-square max-h-[60dvh] md:max-h-none md:w-auto md:h-full md:max-w-[calc(100%-20rem)] flex p-2">
          <div className="flex-1 min-h-0 min-w-0 flex">
            <DrillBoard fen={fen} orientation={(shown ?? items[0]).color} active={(phase === "look" && !exploring) || phase === "ask" || phase === "missed"}
              onMove={onMove} lastMove={lastMove} arrows={arrows} />
          </div>
        </div>
        <div className="flex-1 min-h-0 min-w-0 md:min-w-80 flex flex-col border-t md:border-t-0 md:border-l border-outline/40 overflow-y-auto">
          <div className="px-3 py-2 flex flex-col gap-2 text-body-sm">
            {done ? (<>
              <div className="text-title-sm">{phase === "done" ? "Difficult moves done" : `Batch ${batch + 1} done`}</div>
              <div>
                {batchFirst.filter(Boolean).length} of {batchFirst.length} right at the first answer
                {batchFirst.some((r) => !r) && <> · {batchFirst.filter((r) => !r).length} asked again</>}
              </div>
              {batches > 1 && <div className="text-on-surface-variant">So far: {total.right} right · {total.wrong} missed, of {items.length} difficult moves</div>}
              <div className="text-label-sm text-on-surface-variant">Practice: a right answer keeps a move's schedule; a first miss counts. The Study moves them on.</div>
              <div className="flex gap-2 flex-wrap">
                <button onClick={() => showAgain(0, phase as "batchDone" | "done")}
                  title="The batch's moves again, in the order they were tested: each position with the book's move, its tabs; nothing asked"
                  className={`${pill} border border-outline/60 text-primary hover:bg-primary/8`}>
                  Review this batch
                </button>
                <button onClick={startTest} title="The batch's moves asked again, shuffled; a miss counts"
                  className={`${pill} border border-outline/60 text-primary hover:bg-primary/8`}>
                  Test again
                </button>
                {phase === "batchDone" && (
                  <button onClick={() => startLook(batch + 1)} className={`${pill} bg-primary text-on-primary hover:brightness-110`}>
                    Next batch ({inBatch(batch + 1).length})
                  </button>
                )}
                <button onClick={onClose} className={`${pill} text-primary hover:bg-primary/8`}>Done</button>
              </div>
            </>) : shown && (<>
              <div className={`text-title-sm ${phase === "missed" ? "text-error" : phase === "right" ? "text-success" : ""}`}>{status}</div>
              {phase === "again" && again && (() => {
                const r = first.get(testOrder[again.at]);
                return (<>
                  <div>The book plays <b>{shown.node.san}</b> here.
                    {r === true && <span className="text-success"> Right at the first answer.</span>}
                    {r === false && <span className="text-error"> Missed at the first answer.</span>}
                  </div>
                  {habit(shown) && <div className="text-tertiary">{habit(shown)}</div>}
                  {othersText && <div className="text-on-surface-variant">Your other books here: {othersText}. Asked: this chapter's move.</div>}
                  <div className="flex gap-2 items-center">
                    <button onClick={() => showAgain(again.at - 1, again.back)} disabled={again.at === 0}
                      className={`${pill} text-primary hover:bg-primary/8 disabled:opacity-40`} aria-label="The move before">‹ Previous</button>
                    <button onClick={() => showAgain(again.at + 1, again.back)} disabled={again.at + 1 >= testOrder.length}
                      className={`${pill} text-primary hover:bg-primary/8 disabled:opacity-40`} aria-label="The next move">Next ›</button>
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    <button onClick={startTest} className={`${pill} border border-outline/60 text-primary hover:bg-primary/8`}>Test again</button>
                    {again.back === "batchDone" && (
                      <button onClick={() => { setAgain(null); startLook(batch + 1); }} className={`${pill} bg-primary text-on-primary hover:brightness-110`}>
                        Next batch ({inBatch(batch + 1).length})
                      </button>
                    )}
                    <button onClick={() => { setAgain(null); setPhase(again.back); }}
                      className={`${pill} text-primary hover:bg-primary/8`}>Back to the results</button>
                  </div>
                </>);
              })()}
              {phase === "look" && (<>
                <div>The book plays <b>{shown.node.san}</b> here.{shown.due ? " Due today." : ""}</div>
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
                  {([["⏮", 0, "The start"], ["◀", ply - 1, "A move back (←)"], ["▶", ply + 1, "A move on (→)"], ["⏭", lineFens.length - 1, "The end of the line"]] as const).map(([icon, to, label]) => (
                    <button key={label} onClick={() => stepTo(to)} aria-label={label} title={label}
                      disabled={(to < ply && ply === 0) || (to > ply && ply >= lineFens.length - 1)}
                      className="w-10 h-8 rounded-full text-label-lg text-on-surface-variant hover:bg-on-surface/8 disabled:opacity-30">{icon}</button>
                  ))}
                  <span className="flex-1 min-w-0 truncate text-label-md text-on-surface-variant">
                    {exploring ? (ply ? `after ${Math.floor((ply - 1) / 2) + 1}${(ply - 1) % 2 ? "…" : "."}${line[ply - 1].san}` : "the start") : ""}
                  </span>
                  {exploring && (
                    <button onClick={() => stepTo(shown.path.length)} className={`${pill} bg-secondary-container text-on-secondary-container hover:brightness-110`}>
                      Back to the move
                    </button>
                  )}
                </div>
                {tabs(exploring ? { ...shown, path: line.slice(0, Math.min(ply, line.length - 1)), node: line[Math.min(ply, line.length - 1)] } : shown)}
              </>)}
            </>)}
          </div>
        </div>
      </div>
    </div>
  );
}
