// The daily review's run (#327), shared by the desktop and the phone: the
// steps — a book's chapters with moves due, in the book's order (on the
// drill's lines, as Lines and Cut rare ends set them; only the moves due),
// then its learning chapter with the day's new moves — each one's drill in
// turn, and the end. The steps are counted on the same lines (bookReview),
// by the caller: on the desktop and on the phone alike.

import { useEffect, useState, type ReactNode } from "react";
import type { LpdoChapter, PNode } from "./format";
import DrillView, { type OtherMove } from "./DrillView";
import { outsideNote } from "./bookReview";
import { drillCoverage, drillCut, type CardStore } from "./drill";

export interface ReviewStep { chapterId: number; name: string; learn: boolean }

/** A book's review steps: the chapters with moves due (the learning chapter
 *  left for last), then the learning chapter — when it has moves due, or new
 *  ones while the day still takes them. */
export function reviewSteps(
  chapters: { id: number; name: string; due: number; fresh: number }[],
  learningId: number | null,
  newLeft: boolean,
): ReviewStep[] {
  const learning = chapters.find((c) => c.id === learningId);
  const due = chapters.filter((c) => c.due > 0 && c.id !== learning?.id).map((c) => ({ chapterId: c.id, name: c.name, learn: false }));
  const learn = learning && (learning.due > 0 || (learning.fresh > 0 && newLeft))
    ? [{ chapterId: learning.id, name: learning.name, learn: true }] : [];
  return [...due, ...learn];
}

export default function ReviewRun({ steps, load, store, conflicts, onClose, noLearning, onPromote, outside }: {
  steps: ReviewStep[];
  /** A step's chapter, as a practice package. */
  load: (chapterId: number) => Promise<LpdoChapter>;
  store: CardStore;
  conflicts?: Map<string, OtherMove[]>;
  onClose: () => void;
  /** Said at the end when the book has no learning chapter: how to choose one here. */
  noLearning?: ReactNode;
  /** One's move made the main one in a step's chapter (see DrillView). */
  onPromote?: (chapter: LpdoChapter, path: PNode[]) => Promise<void>;
  /** The book's moves due only on lines Lines and Cut rare ends leave out:
   *  not asked, told (see bookReview). */
  outside?: number;
}) {
  const [at, setAt] = useState(0);
  const [pkg, setPkg] = useState<LpdoChapter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const step = steps[at];
  useEffect(() => {
    if (!step) return;
    let gone = false;
    setPkg(null);
    load(step.chapterId).then((p) => { if (!gone) setPkg(p); }, (e) => { if (!gone) setError(String(e)); });
    return () => { gone = true; };
  }, [step?.chapterId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (pkg && step) {
    const last = at + 1 >= steps.length;
    return (
      <DrillView key={step.chapterId} chapter={pkg} store={store} onClose={onClose} conflicts={conflicts}
        onPromote={onPromote && ((path) => onPromote(pkg, path))}
        review={{
          learn: step.learn,
          label: `Review · ${step.learn ? "learning" : "chapter"} ${at + 1} of ${steps.length}`,
          onNext: () => setAt((i) => i + 1),
          nextLabel: last ? "Finish the review" : `Next: ${steps[at + 1].name} ›`,
          outside,
        }} />
    );
  }
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant text-center">
      {error ? <span className="text-error">{error}</span>
        : step ? <span>Preparing “{step.name}”…</span>
        : (
          <div className="flex flex-col items-center gap-2 max-w-md">
            <span className="text-title-md text-on-surface">{steps.length ? "Today's review is done." : "Nothing is due in this book today."}</span>
            {noLearning}
            {outsideNote(outside ?? 0, drillCoverage(), drillCut()) && <span className="text-body-sm">{outsideNote(outside ?? 0, drillCoverage(), drillCut())}</span>}
          </div>
        )}
      <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">Close</button>
    </div>
  );
}
