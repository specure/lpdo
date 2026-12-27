// A book's study (#327), shared by the desktop and the phone: round after
// round, each a drill across the book's active chapters as one — first up
// to ten of its difficult moves, looked at then tested (DifficultRun); then up
// to three times New a day of the moves due (on the drill's lines, as Lines
// and Cut rare ends set them), the most overdue first, each chapter in turn
// asking its share; then up to New a day of new moves, the position with
// the most games in the database first, whichever chapter it is in. After a round: enough for today, or another round.
// Its rounds teach their new moves whatever the day's count says; each is
// counted in it, and the day made room for a round as it starts. The day's
// rounds are kept in the study log on this device: the next round's number,
// and a round left part-way taken up again with what it still owes.

import { useEffect, useMemo, useRef, useState } from "react";
import type { LpdoChapter, PNode } from "./format";
import { bookDay, roundDone, startSession, studiedToday, type StudyColor } from "./studyLog";
import DrillView, { type LineRec, type OtherMove } from "./DrillView";
import DifficultRun, { difficultItems, type Item } from "./DifficultRun";
import { outsideNote, planRound, type StudyStep } from "./bookReview";
import { buildDrill, type Card, dayStart, drillCoverage, drillCut, newPerDay, newToday, saveNewToday, type CardStore } from "./drill";

/** A book's chapter, in the book's order, with what it has today (counted
 *  by the caller; a chapter with no moves due, new or difficult is not
 *  looked at). */
export interface StudyChapter { id: number; name: string; due: number; fresh: number; hard?: number }

/** Moves due a round asks, for each new move it teaches. */
export const REVIEWS_PER_NEW = 3;

export default function StudyRun({ book, color, chapters, load, store, conflicts, onClose, onPromote, onEvaluate, outside }: {
  /** The book: its name and colour, for the study log — or, with colour
   *  "both", the books shown studied at once (`chapters`: theirs, in order). */
  book: string;
  color: StudyColor;
  chapters: StudyChapter[];
  /** A chapter, as a practice package. */
  load: (chapterId: number) => Promise<LpdoChapter>;
  store: CardStore;
  conflicts?: Map<string, OtherMove[]>;
  onClose: () => void;
  /** One's move made the main one in a step's chapter (see DrillView). */
  onPromote?: (chapter: LpdoChapter, path: PNode[]) => Promise<void>;
  onEvaluate?: (chapter: LpdoChapter, node: PNode, fen: string) => Promise<void>;
  /** The book's moves due only on lines Lines and Cut rare ends leave out:
   *  not asked, told (see bookReview). */
  outside?: number;
}) {
  const perDay = newPerDay();
  const reviewQuota = perDay > 0 ? REVIEWS_PER_NEW * perDay : Infinity;
  const newQuota = perDay > 0 ? perDay : Infinity;
  const [round, setRound] = useState(() => bookDay(book, color).rounds + 1);
  const log = useMemo(() => startSession({ kind: "study", book, color }), []); // eslint-disable-line react-hooks/exhaustive-deps
  // What the round had done before this run (a round left part-way today).
  const [base, setBase] = useState({ reviewed: 0, fresh: 0 });
  const [steps, setSteps] = useState<StudyStep[]>([]);
  const [at, setAt] = useState(0);
  const [pkg, setPkg] = useState<LpdoChapter | null>(null);
  // The cards as the step begins: its drill drawn at once, not after a load.
  const [stepCards, setStepCards] = useState<Record<string, Card> | undefined>(undefined);
  // The round so far: moves reviewed, new ones taught; its difficult moves cleared and missed.
  const [tally, setTally] = useState({ reviewed: 0, fresh: 0 });
  // The step the round has reached (`at` may be one before it, gone back
  // to); each step's lines, to come back to; how a step come back to opens.
  const [front, setFront] = useState(0);
  const stepLines = useRef(new Map<number, LineRec[]>());
  const [open, setOpen] = useState<{ lines: LineRec[]; at: "first" | "last"; review: boolean } | null>(null);
  const [visit, setVisit] = useState(0);
  const [hardTally, setHardTally] = useState({ cleared: 0, missed: 0 });
  // The round's difficult moves, where they are.
  const [hardItems, setHardItems] = useState<Item[]>([]);
  const [view, setView] = useState<"busy" | "step" | "done">("busy");
  // After a round: the next one, planned (empty: nothing left today).
  const [next, setNext] = useState<StudyStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The chapters with something to do, as last read: the book's figures.
  const [pkgs, setPkgs] = useState<LpdoChapter[]>([]);
  const pkgsRef = useRef<LpdoChapter[]>([]);
  const drills = useMemo(() => pkgs.map((p) => buildDrill(p, drillCoverage(), drillCut())), [pkgs]);
  /** The book's moves due and new on the drill's lines, each card once. */
  const bookCounts = (cards: Record<string, Card>) => {
    const keys = new Set(drills.flatMap((d) => [...d.cardOf.values()]));
    const now = Date.now();
    let due = 0, fresh = 0, hard = 0;
    for (const k of keys) {
      if (!cards[k]) fresh++;
      else if (cards[k].hard) hard++;
      else if (cards[k].due <= now) due++;
    }
    return { due, fresh, hard };
  };
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  // The round's difficult moves done (a round of only those counts too).
  const hardDone = useRef(false);

  /** The packages of the chapters with something to do, a few at a time
   *  (on the desktop a chapter is built from the server). */
  const packages = async (): Promise<LpdoChapter[]> => {
    const want = chapters.filter((c) => c.due > 0 || c.fresh > 0 || (c.hard ?? 0) > 0);
    const out: LpdoChapter[] = [];
    for (let i = 0; i < want.length; i += 3) out.push(...await Promise.all(want.slice(i, i + 3).map((c) => load(c.id))));
    return out;
  };

  /** The round's steps: what it still owes — all of it, or the rest of a
   *  round left part-way today. */
  const plan = async (): Promise<StudyStep[]> => {
    const [ps, cards] = await Promise.all([packages(), store.all()]);
    pkgsRef.current = ps;
    if (!gone.current) setPkgs(ps);
    const d = bookDay(book, color);
    return planRound(ps, cards, Date.now(), drillCoverage(), drillCut(), Math.max(0, reviewQuota - d.reviewed), Math.max(0, newQuota - d.fresh));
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
      // The step before stays on the screen until the next is ready: no
      // blank screen between chapters.
      for (let j = from; j < ss.length; j++) {
        const s = ss[j];
        if (s.learn && t.fresh >= newQuota) break;
        if (s.difficult) {
          const its = difficultItems(pkgsRef.current, s.difficult, drillCoverage(), drillCut());
          if (!its.length) continue;
          if (gone.current) return;
          setHardItems(its);
          setAt(j);
          setFront(j);
          setOpen(null);
          setView("step");
          return;
        }
        const [p, cards] = await Promise.all([load(s.chapterId), store.all()]);
        // Its new moves all met meanwhile (in a chapter before): none to teach.
        if (s.learn && !s.newKeys?.some((k) => !cards[k])) continue;
        if (gone.current) return;
        setStepCards(cards);
        setPkg(p);
        setAt(j);
        setFront(j);
        setOpen(null);
        setView("step");
        return;
      }
      // The round done (where it did anything): kept, and the next one
      // planned (from nothing).
      if (t.reviewed + t.fresh > 0 || hardDone.current) roundDone(book, color);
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
      const d = bookDay(book, color);
      setRound(d.rounds + 1);
      setBase({ reviewed: d.reviewed, fresh: d.fresh });
      const t = { reviewed: d.reviewed, fresh: d.fresh };
      setSteps(s);
      setTally(t);
      stepLines.current = new Map();
      setHardTally({ cleared: 0, missed: 0 });
      hardDone.current = false;
      setNext(null);
      await advance(s, 0, t);
    } catch (e) {
      if (!gone.current) setError(String(e));
    }
  };

  useEffect(() => { void startRound(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** A step gone back to, or forward again: its chapter, its lines kept,
   *  the first or the last of them opened (tested or reviewed). */
  const goTo = async (j: number, pos: "first" | "last", review: boolean) => {
    try {
      const [p, cards] = await Promise.all([load(steps[j].chapterId), store.all()]);
      if (gone.current) return;
      setStepCards(cards);
      setPkg(p);
      setOpen({ lines: stepLines.current.get(j) ?? [], at: pos, review });
      setAt(j);
      setVisit((v) => v + 1);
    } catch (e) {
      if (!gone.current) setError(String(e));
    }
  };
  /** The step before `at` with lines to go back to (the difficult moves aside). */
  const stepBefore = (): number | null => {
    for (let j = at - 1; j >= 0; j--) if (!steps[j]?.difficult && stepLines.current.get(j)?.length) return j;
    return null;
  };
  /** The step after `at`, gone back from: the next with lines, or the one the round is at. */
  const stepAfter = (): number | null => {
    for (let j = at + 1; j <= front; j++) if (!steps[j]?.difficult && (j === front || stepLines.current.get(j)?.length)) return j;
    return null;
  };

  const step = steps[at];
  if (view === "step" && step?.difficult && hardItems.length) {
    return (
      <DifficultRun key={`${round}-${at}`} items={hardItems} label={`Study · round ${round}`} store={store} conflicts={conflicts} log={log} onClose={onClose} onEvaluate={onEvaluate}
        onDone={(r) => {
          setHardTally(r);
          hardDone.current = true;
          void advance(steps, at + 1, tally);
        }} />
    );
  }
  if (view === "step" && pkg && step && !step.difficult) {
    return (
      <DrillView key={`${round}-${at}-${visit}`} chapter={pkg} store={store} initialCards={stepCards} onClose={onClose} conflicts={conflicts} log={log}
        onPromote={onPromote && ((path) => onPromote(pkg, path))}
        onEvaluate={onEvaluate && ((node, fen) => onEvaluate(pkg, node, fen))}
        study={{
          learn: step.learn,
          keys: step.keys,
          newKeys: step.newKeys,
          label: `Study · round ${round}${step.learn ? " · new moves" : ""}`,
          // Done with the step the round is at: on to the next (the round's
          // figures as kept on the device, whatever was gone back to).
          onNext: at === front ? () => {
            const b = bookDay(book, color);
            const t = { reviewed: b.reviewed, fresh: b.fresh };
            setTally(t);
            void advance(steps, at + 1, t);
          } : undefined,
          open: open ?? undefined,
          onLines: (ls) => { stepLines.current.set(at, ls); },
          onPrevStep: stepBefore() !== null ? (review) => void goTo(stepBefore()!, "last", review) : undefined,
          onNextStep: at < front && stepAfter() !== null ? (review) => void goTo(stepAfter()!, "first", review) : undefined,
          // The last of the moves due, new ones next: a stop, Auto or not.
          pauseAfter: at === front && !step.learn && !!steps[at + 1]?.learn,
          nextLabel: at === front && !step.learn && steps[at + 1]?.learn ? "On to the new moves ›" : "Next ›",
          round: {
            n: round,
            reviewed: tally.reviewed,
            fresh: tally.fresh,
            now: () => bookDay(book, color),
            reviews: base.reviewed + steps.reduce((n, s) => n + (s.keys?.size ?? 0), 0),
            news: newQuota,
            // A review step: which of the round's chapters with moves due.
            chapter: step.learn ? undefined : { n: steps.filter((x) => !x.learn && !x.difficult).indexOf(step) + 1, of: steps.filter((x) => !x.learn && !x.difficult).length },
            difficult: hardDone.current ? hardTally : undefined,
          },
          book: bookCounts,
          outside,
        }} />
    );
  }
  const note = outsideNote(outside ?? 0, drillCoverage(), drillCut());
  const nothing = view === "done" && steps.length === 0 && tally.reviewed + tally.fresh === 0 && !hardDone.current;
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant text-center">
      {error ? <span className="text-error">{error}</span>
        : view === "busy" ? <span>{steps.length ? "Preparing the next chapter…" : "Looking for today's moves…"}</span>
        : (
          <div className="flex flex-col items-center gap-2 max-w-md">
            {nothing ? (
              <span className="text-title-md text-on-surface">Nothing to study in {color === "both" ? "these books" : "this book"} today.</span>
            ) : (<>
              <span className="text-title-md text-on-surface">Round {round} done</span>
              <span>{hardDone.current ? `${hardTally.cleared + hardTally.missed} difficult (${hardTally.cleared} cleared) · ` : ""}{tally.reviewed} reviewed · {tally.fresh} new</span>
              {(() => {
                const d = studiedToday(book, color);
                return d.rounds > 1 ? <span className="text-body-sm">Today: {d.rounds} rounds · {d.reviewed} reviewed · {d.fresh} new</span> : null;
              })()}
              <span>{next?.length ? "Enough for today — or another round?" : `Nothing more to study in ${color === "both" ? "these books" : "this book"} today.`}</span>
            </>)}
            {note && <span className="text-body-sm">{note}</span>}
          </div>
        )}
      <div className="flex gap-2">
        {view === "done" && !nothing && next && next.length > 0 && (
          <button onClick={() => void startRound(next)}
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
