// A book's study (#327), shared by the desktop and the phone: round after
// round, each a drill across the book's active chapters as one — first up
// to three times New a day of the moves due (on the drill's lines, as Lines
// and Cut rare ends set them), the most overdue first, each chapter in turn
// asking its share; then up to New a day of new moves, the position with
// the most games in the database first, whichever chapter it is in. After a round: enough for today, or another round.
// Its rounds teach their new moves whatever the day's count says; each is
// counted in it, and the day made room for a round as it starts.

import { useEffect, useMemo, useRef, useState } from "react";
import type { LpdoChapter, PNode } from "./format";
import DrillView, { type OtherMove } from "./DrillView";
import { outsideNote, planRound, type StudyStep } from "./bookReview";
import { buildDrill, type Card, dayStart, drillCoverage, drillCut, newPerDay, newToday, saveNewToday, type CardStore } from "./drill";

/** A book's chapter, in the book's order, with what it has today (counted
 *  by the caller; a chapter with neither moves due nor new ones is not
 *  looked at). */
export interface StudyChapter { id: number; name: string; due: number; fresh: number }

/** Moves due a round asks, for each new move it teaches. */
export const REVIEWS_PER_NEW = 3;

export default function StudyRun({ chapters, load, store, conflicts, onClose, onPromote, outside }: {
  chapters: StudyChapter[];
  /** A chapter, as a practice package. */
  load: (chapterId: number) => Promise<LpdoChapter>;
  store: CardStore;
  conflicts?: Map<string, OtherMove[]>;
  onClose: () => void;
  /** One's move made the main one in a step's chapter (see DrillView). */
  onPromote?: (chapter: LpdoChapter, path: PNode[]) => Promise<void>;
  /** The book's moves due only on lines Lines and Cut rare ends leave out:
   *  not asked, told (see bookReview). */
  outside?: number;
}) {
  const perDay = newPerDay();
  const reviewQuota = perDay > 0 ? REVIEWS_PER_NEW * perDay : Infinity;
  const newQuota = perDay > 0 ? perDay : Infinity;
  const [round, setRound] = useState(1);
  const [steps, setSteps] = useState<StudyStep[]>([]);
  const [at, setAt] = useState(0);
  const [pkg, setPkg] = useState<LpdoChapter | null>(null);
  // The round so far: moves reviewed, new ones taught.
  const [tally, setTally] = useState({ reviewed: 0, fresh: 0 });
  const [view, setView] = useState<"busy" | "step" | "done">("busy");
  // After a round: the next one, planned (empty: nothing left today).
  const [next, setNext] = useState<StudyStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The chapters with something to do, as last read: the book's figures.
  const [pkgs, setPkgs] = useState<LpdoChapter[]>([]);
  const drills = useMemo(() => pkgs.map((p) => buildDrill(p, drillCoverage(), drillCut())), [pkgs]);
  /** The book's moves due and new on the drill's lines, each card once. */
  const bookCounts = (cards: Record<string, Card>) => {
    const keys = new Set(drills.flatMap((d) => [...d.cardOf.values()]));
    const now = Date.now();
    let due = 0, fresh = 0;
    for (const k of keys) {
      if (!cards[k]) fresh++;
      else if (cards[k].due <= now) due++;
    }
    return { due, fresh };
  };
  const gone = useRef(false);
  useEffect(() => () => { gone.current = true; }, []);

  /** The packages of the chapters with something to do, a few at a time
   *  (on the desktop a chapter is built from the server). */
  const packages = async (): Promise<LpdoChapter[]> => {
    const want = chapters.filter((c) => c.due > 0 || c.fresh > 0);
    const out: LpdoChapter[] = [];
    for (let i = 0; i < want.length; i += 3) out.push(...await Promise.all(want.slice(i, i + 3).map((c) => load(c.id))));
    return out;
  };

  const plan = async (): Promise<StudyStep[]> => {
    const [ps, cards] = await Promise.all([packages(), store.all()]);
    if (!gone.current) setPkgs(ps);
    return planRound(ps, cards, Date.now(), drillCoverage(), drillCut(), reviewQuota, newQuota);
  };

  /** A round begins: the day's new moves given room for it. */
  const makeRoom = async () => {
    if (perDay <= 0) return;
    const met = await store.newToday?.(dayStart()).catch(() => undefined);
    const t = newToday();
    const m = Math.max(t.met, met ?? 0);
    saveNewToday({ ...t, met: m, extra: Math.max(t.extra, m) });
  };

  /** On from step `from` of `ss`: the next with something to do — a
   *  chapter to learn from only while the round takes new moves, and
   *  while it still has new ones (another chapter may have taught them) —
   *  or the round done. */
  const advance = async (ss: StudyStep[], from: number, t: { reviewed: number; fresh: number }) => {
    try {
      setView("busy");
      for (let j = from; j < ss.length; j++) {
        const s = ss[j];
        if (s.learn && t.fresh >= newQuota) break;
        const p = await load(s.chapterId);
        if (s.learn) {
          // Its new moves all met meanwhile (in a chapter before): none to teach.
          const cards = await store.all();
          if (!s.newKeys?.some((k) => !cards[k])) continue;
        }
        if (gone.current) return;
        setPkg(p);
        setAt(j);
        setView("step");
        return;
      }
      const n = await plan();
      if (gone.current) return;
      setNext(n);
      setView("done");
    } catch (e) {
      if (!gone.current) setError(String(e));
    }
  };

  const startRound = async (ss?: StudyStep[]) => {
    try {
      setView("busy");
      await makeRoom();
      const s = ss ?? await plan();
      if (gone.current) return;
      const t = { reviewed: 0, fresh: 0 };
      setSteps(s);
      setTally(t);
      setNext(null);
      await advance(s, 0, t);
    } catch (e) {
      if (!gone.current) setError(String(e));
    }
  };

  useEffect(() => { void startRound(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const step = steps[at];
  if (view === "step" && pkg && step) {
    const reviews = steps.filter((s) => !s.learn).length;
    return (
      <DrillView key={`${round}-${at}`} chapter={pkg} store={store} onClose={onClose} conflicts={conflicts}
        onPromote={onPromote && ((path) => onPromote(pkg, path))}
        study={{
          learn: step.learn,
          keys: step.keys,
          newKeys: step.newKeys,
          label: `Study · round ${round} · ${step.learn ? "new moves" : `review ${at + 1} of ${reviews}`}`,
          onNext: (d) => {
            const t = { reviewed: tally.reviewed + d.reviewed, fresh: tally.fresh + d.fresh };
            setTally(t);
            void advance(steps, at + 1, t);
          },
          nextLabel: "Next ›",
          round: {
            n: round,
            reviewed: tally.reviewed,
            fresh: tally.fresh,
            reviews: steps.reduce((n, s) => n + (s.keys?.size ?? 0), 0),
            news: newQuota,
          },
          book: bookCounts,
          outside,
        }} />
    );
  }
  const note = outsideNote(outside ?? 0, drillCoverage(), drillCut());
  const nothing = view === "done" && round === 1 && steps.length === 0;
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant text-center">
      {error ? <span className="text-error">{error}</span>
        : view === "busy" ? <span>{steps.length ? "Preparing the next chapter…" : "Looking for today's moves…"}</span>
        : (
          <div className="flex flex-col items-center gap-2 max-w-md">
            {nothing ? (
              <span className="text-title-md text-on-surface">Nothing to study in this book today.</span>
            ) : (<>
              <span className="text-title-md text-on-surface">Round {round} done</span>
              <span>{tally.reviewed} reviewed · {tally.fresh} new</span>
              <span>{next?.length ? "Enough for today — or another round?" : "Nothing more to study in this book today."}</span>
            </>)}
            {note && <span className="text-body-sm">{note}</span>}
          </div>
        )}
      <div className="flex gap-2">
        {view === "done" && !nothing && next && next.length > 0 && (
          <button onClick={() => { setRound((r) => r + 1); void startRound(next); }}
            className="h-8 px-3 rounded-full text-label-md bg-primary text-on-primary hover:brightness-110">
            Another round
          </button>
        )}
        <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">
          {view === "done" ? "Done" : "Close"}
        </button>
      </div>
    </div>
  );
}
