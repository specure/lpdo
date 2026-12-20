// The daily review of a book on the desktop (#327): the steps from the
// server's counts (what is due in each chapter, the day's new moves so far)
// narrowed to the drill's lines (lib/bookReviewDesk), run by the shared
// ReviewRun. One schedule for the whole book (the
// server's: drill.rs), so a move in several chapters is asked once. Where
// one's books disagree on one's move, another book's move is no miss.

import { useEffect, useMemo, useState } from "react";
import { cachedPackage, narrowBook } from "../../lib/bookReviewDesk";
import { conflictIndex, getDrillConflicts, getDrillToday, serverCardStore, shareSettings, type ConflictIndex, type DrillToday } from "../../lib/drillServer";
import { dayStart, newPerDay, newToday } from "../../trainer/drill";
import ReviewRun, { reviewSteps, type ReviewStep } from "../../trainer/ReviewRun";

export default function ReviewDialog({ bookId, onClose }: { bookId: number; onClose: () => void }) {
  const store = useMemo(() => serverCardStore(), []);
  const [steps, setSteps] = useState<ReviewStep[] | null>(null);
  const [today, setToday] = useState<DrillToday | null>(null);
  const [conflicts, setConflicts] = useState<ConflictIndex | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [outside, setOutside] = useState(0);

  // The steps, as the day stands when the review starts.
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        await shareSettings();
        const [t, cs, cards] = await Promise.all([getDrillToday(dayStart()), getDrillConflicts().catch(() => []), store.all()]);
        const all = t.books.find((b) => b.book_id === bookId);
        const narrowed = all ? await narrowBook(all, cards) : null;
        if (gone) return;
        setToday(t);
        setConflicts(conflictIndex(cs));
        setOutside(narrowed?.outside ?? 0);
        const book = narrowed?.book;
        const perDay = newPerDay();
        const newLeft = perDay === 0 || Math.max(t.new_today, newToday().met) < perDay + newToday().extra;
        setSteps(book
          ? reviewSteps(book.chapters.map((c) => ({ id: c.chapter_id, name: c.name, due: c.due, fresh: c.fresh })), book.learning_chapter_id, newLeft)
          : []);
      } catch (e) { if (!gone) setError(String(e)); }
    })();
    return () => { gone = true; };
  }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const book = today?.books.find((b) => b.book_id === bookId);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40" onClick={onClose}>
      <div className="w-[min(72rem,94vw)] h-[min(48rem,92vh)] rounded-xl overflow-hidden shadow-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        {steps ? (
          <ReviewRun steps={steps} load={cachedPackage} outside={outside} store={store} conflicts={conflicts} onClose={onClose}
            noLearning={!book?.learning_chapter_id && (
              <span>New moves come from the book's learning chapter: choose one in the chapters' ⋯ menu, <em>Learn new moves from this chapter</em>.</span>
            )} />
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-body-md text-on-surface-variant">
            {error ? <span className="text-error">{error}</span> : <span>Looking for today's moves…</span>}
            <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">Close</button>
          </div>
        )}
      </div>
    </div>
  );
}
