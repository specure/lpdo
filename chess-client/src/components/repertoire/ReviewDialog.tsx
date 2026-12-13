// The daily review of a book (#327): the moves due today in its active
// chapters, chapter after chapter in the book's order — every main line,
// only the moves due — then the book's learning chapter, where the day's new
// moves come from. One schedule for the whole book (the server's: drill.rs),
// so a move in several chapters is asked once. Where one's books disagree on
// one's move, another book's move is no miss.

import { useEffect, useMemo, useState } from "react";
import { chapterPackage } from "../../lib/practicePackage";
import { conflictIndex, getDrillConflicts, getDrillToday, serverCardStore, type ConflictIndex, type DrillToday } from "../../lib/drillServer";
import { dayStart, newPerDay, newToday } from "../../trainer/drill";
import type { LpdoChapter } from "../../trainer/format";
import DrillView from "../../trainer/DrillView";

interface Step { chapterId: number; name: string; learn: boolean }

export default function ReviewDialog({ bookId, onClose }: { bookId: number; onClose: () => void }) {
  const store = useMemo(() => serverCardStore(), []);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [today, setToday] = useState<DrillToday | null>(null);
  const [conflicts, setConflicts] = useState<ConflictIndex | undefined>(undefined);
  const [at, setAt] = useState(0);
  const [pkg, setPkg] = useState<LpdoChapter | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The steps, as the day stands when the review starts.
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const [t, cs] = await Promise.all([getDrillToday(dayStart()), getDrillConflicts().catch(() => [])]);
        if (gone) return;
        setToday(t);
        setConflicts(conflictIndex(cs));
        const book = t.books.find((b) => b.book_id === bookId);
        if (!book) { setSteps([]); return; }
        const perDay = newPerDay();
        const newLeft = perDay === 0 || Math.max(t.new_today, newToday().met) < perDay + newToday().extra;
        const learning = book.chapters.find((c) => c.chapter_id === book.learning_chapter_id);
        const due = book.chapters.filter((c) => c.due > 0 && c.chapter_id !== learning?.chapter_id)
          .map((c) => ({ chapterId: c.chapter_id, name: c.name, learn: false }));
        const learn = learning && (learning.due > 0 || (learning.fresh > 0 && newLeft))
          ? [{ chapterId: learning.chapter_id, name: learning.name, learn: true }] : [];
        setSteps([...due, ...learn]);
      } catch (e) { if (!gone) setError(String(e)); }
    })();
    return () => { gone = true; };
  }, [bookId]);

  // The chapter of the step at hand.
  const step = steps?.[at];
  useEffect(() => {
    if (!step) return;
    let gone = false;
    setPkg(null);
    chapterPackage(step.chapterId).then((p) => { if (!gone) setPkg(p); }, (e) => { if (!gone) setError(String(e)); });
    return () => { gone = true; };
  }, [step?.chapterId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const book = today?.books.find((b) => b.book_id === bookId);
  const last = steps ? at + 1 >= steps.length : true;
  const done = steps !== null && at >= steps.length;

  const message = error ? <span className="text-error">{error}</span>
    : steps === null ? <span>Looking for today's moves…</span>
    : done ? (
      <div className="flex flex-col items-center gap-2 text-center max-w-md">
        <span className="text-title-md text-on-surface">{steps.length ? "Today's review is done." : "Nothing is due in this book today."}</span>
        {!book?.learning_chapter_id && (
          <span>New moves come from the book's learning chapter: choose one in the chapters' ⋯ menu, <em>Learn new moves from this chapter</em>.</span>
        )}
      </div>
    ) : !pkg ? <span>Preparing “{step?.name}” — the database's figures for the chapter…</span> : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40" onClick={onClose}>
      <div className="w-[min(72rem,94vw)] h-[min(48rem,92vh)] rounded-xl overflow-hidden shadow-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        {pkg && step && !done ? (
          <DrillView key={step.chapterId} chapter={pkg} store={store} onClose={onClose} conflicts={conflicts}
            review={{
              learn: step.learn,
              label: `Review · ${step.learn ? "learning" : "chapter"} ${at + 1} of ${steps!.length}`,
              onNext: () => setAt((i) => i + 1),
              nextLabel: last ? "Finish the review" : `Next: ${steps![at + 1].name} ›`,
            }} />
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant">
            {message}
            <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">Close</button>
          </div>
        )}
      </div>
    </div>
  );
}
