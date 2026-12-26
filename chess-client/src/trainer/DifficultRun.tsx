// The Difficult drill (#327), shared by the desktop and the phone: one's
// difficult moves — missed twice after learning, not yet cleared (drill.ts
// `review`) — asked whether due or not, in a book or across books. Optional,
// beside the Study: the moves keep their one schedule, and come in the
// Study when due anyway. Those due first, then the rest, up to LIMIT; each
// asked in the first chapter that has it, the line played from its start
// so the move comes in its line. A right answer before the move is due is
// practice — the schedule kept; a miss counts.

import { useEffect, useMemo, useRef, useState } from "react";
import type { LpdoChapter, PNode, Side } from "./format";
import { startSession, type LogSession } from "./studyLog";
import DrillView, { type OtherMove } from "./DrillView";
import { buildDrill, drillCoverage, drillCut, type Card, type CardStore } from "./drill";

/** The most a run asks. */
export const LIMIT = 20;

/** A book's chapters (in the book's order) that may hold difficult moves. */
export interface DifficultBook { book: string; color: Side; chapters: { id: number; name: string }[] }

interface Step { book: string; color: Side; chapterId: number; keys: Set<string> }

/** The steps: the difficult moves on the drill's lines, each once, those
 *  due first (then the soonest due), up to `limit`; a step a chapter, the
 *  chapters in the order of their first move asked. */
export function planDifficult(pkgs: { book: string; color: Side; pkg: LpdoChapter }[], cards: Record<string, Card>, now: number, coverage: number, cut: boolean, limit = LIMIT): Step[] {
  const owner = new Map<string, { book: string; color: Side; chapterId: number }>();
  for (const { book, color, pkg } of pkgs) {
    for (const k of buildDrill(pkg, coverage, cut).cardOf.values()) {
      if (cards[k]?.hard && !owner.has(k)) owner.set(k, { book, color, chapterId: pkg.chapter.id });
    }
  }
  const keys = [...owner.keys()].sort((a, b) => Number(cards[a].due > now) - Number(cards[b].due > now) || cards[a].due - cards[b].due).slice(0, limit);
  const steps = new Map<number, Step>();
  for (const k of keys) {
    const o = owner.get(k)!;
    let s = steps.get(o.chapterId);
    if (!s) steps.set(o.chapterId, s = { ...o, keys: new Set() });
    s.keys.add(k);
  }
  return [...steps.values()];
}

export default function DifficultRun({ title, books, load, store, conflicts, onClose, onPromote, onEvaluate }: {
  /** What is drilled: a book's name, or "All books". */
  title: string;
  books: DifficultBook[];
  load: (chapterId: number) => Promise<LpdoChapter>;
  store: CardStore;
  conflicts?: Map<string, OtherMove[]>;
  onClose: () => void;
  onPromote?: (chapter: LpdoChapter, path: PNode[]) => Promise<void>;
  onEvaluate?: (chapter: LpdoChapter, node: PNode, fen: string) => Promise<void>;
}) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [at, setAt] = useState(0);
  const [pkg, setPkg] = useState<LpdoChapter | null>(null);
  const [done, setDone] = useState({ done: 0, right: 0, wrong: 0 });
  const [error, setError] = useState<string | null>(null);
  // The study log: a session per book, as a drill of its "Difficult moves".
  const logs = useRef(new Map<string, LogSession>());
  const logOf = (book: string, color: Side) => {
    const k = `${color}|${book}`;
    let l = logs.current.get(k);
    if (!l) logs.current.set(k, l = startSession({ kind: "drill", book, color, chapter: "Difficult moves" }));
    return l;
  };
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  useEffect(() => {
    void (async () => {
      try {
        const cards = await store.all();
        const want = books.flatMap((b) => b.chapters.map((c) => ({ book: b.book, color: b.color, id: c.id })));
        const pkgs: { book: string; color: Side; pkg: LpdoChapter }[] = [];
        for (let i = 0; i < want.length; i += 3) {
          const got = await Promise.all(want.slice(i, i + 3).map((w) => load(w.id).then((pkg) => ({ book: w.book, color: w.color, pkg }))));
          pkgs.push(...got);
        }
        const s = planDifficult(pkgs, cards, Date.now(), drillCoverage(), drillCut());
        if (gone.current) return;
        setSteps(s);
        if (s.length) setPkg(pkgs.find((p) => p.pkg.chapter.id === s[0].chapterId)!.pkg);
      } catch (e) {
        if (!gone.current) setError(String(e));
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const next = async (from: number) => {
    if (!steps) return;
    if (from >= steps.length) { setAt(from); setPkg(null); return; }
    try {
      const p = await load(steps[from].chapterId);
      if (gone.current) return;
      setPkg(p);
      setAt(from);
    } catch (e) {
      setError(String(e));
    }
  };

  const total = useMemo(() => steps?.reduce((n, s) => n + s.keys.size, 0) ?? 0, [steps]);
  const step = steps?.[at];
  if (step && pkg) {
    return (
      <DrillView key={at} chapter={pkg} store={store} onClose={onClose} conflicts={conflicts} log={logOf(step.book, step.color)}
        onPromote={onPromote && ((path) => onPromote(pkg, path))}
        onEvaluate={onEvaluate && ((node, fen) => onEvaluate(pkg, node, fen))}
        study={{
          learn: false,
          practice: true,
          keys: step.keys,
          label: `Difficult moves${steps!.length > 1 ? ` · ${at + 1} of ${steps!.length}` : ""}`,
          onNext: (d) => { setDone((n) => ({ done: n.done + d.reviewed, right: n.right + d.right, wrong: n.wrong + d.wrong })); void next(at + 1); },
          difficult: { ...done, total, chapter: { n: at + 1, of: steps!.length } },
          nextLabel: at + 1 < steps!.length ? "Next ›" : "Finish",
        }} />
    );
  }
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant text-center">
      {error ? <span className="text-error">{error}</span>
        : !steps ? <span>Looking for your difficult moves…</span>
        : steps.length === 0 ? (
          <div className="flex flex-col items-center gap-2 max-w-md">
            <span className="text-title-md text-on-surface">No difficult moves{title ? ` in ${title}` : ""}</span>
            <span>A move becomes difficult when you miss it twice after learning it. It is asked more often until you know it again.</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 max-w-md">
            <span className="text-title-md text-on-surface">Difficult moves done</span>
            <span>{done.done} of {total} practised · {done.right} right · {done.wrong} missed</span>
          </div>
        )}
      <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">
        {steps ? "Done" : "Close"}
      </button>
    </div>
  );
}
