// A book's study on the desktop (#327): its active chapters with what the
// server counts today (moves due, new ones) narrowed to the drill's lines
// (lib/bookReviewDesk), run round by round by the shared StudyRun. One
// schedule for the whole book (the server's: drill.rs), so a move in
// several chapters is asked once. Where one's books disagree on one's move,
// another book's move is a miss all the same, the drill saying whose it is.

import { useEffect, useMemo, useState } from "react";
import { cachedPackage, narrowBook } from "../../lib/bookReviewDesk";
import { conflictIndex, getDrillConflicts, getDrillToday, serverCardStore, shareSettings, type ConflictIndex } from "../../lib/drillServer";
import { dayStart } from "../../trainer/drill";
import StudyRun, { type StudyChapter } from "../../trainer/StudyRun";
import DifficultRun, { type DifficultBook } from "../../trainer/DifficultRun";

export default function StudyDialog({ bookId, difficult, onClose }: { bookId: number; difficult?: boolean; onClose: () => void }) {
  const store = useMemo(() => serverCardStore(), []);
  const [chapters, setChapters] = useState<StudyChapter[] | null>(null);
  const [book, setBook] = useState<{ name: string; color: "white" | "black" } | null>(null);
  const [conflicts, setConflicts] = useState<ConflictIndex | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [outside, setOutside] = useState(0);
  // The Difficult drill: the book's active chapters, all of them.
  const [all, setAll] = useState<DifficultBook[] | null>(null);

  // The chapters, as the day stands when the study starts.
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        await shareSettings();
        const [t, cs, cards] = await Promise.all([getDrillToday(dayStart()), getDrillConflicts().catch(() => []), store.all()]);
        const all = t.books.find((b) => b.book_id === bookId);
        const narrowed = all ? await narrowBook(all, cards) : null;
        if (gone) return;
        setConflicts(conflictIndex(cs));
        if (all) setBook({ name: all.name, color: all.color });
        setAll(all ? [{ book: all.name, color: all.color, chapters: all.chapters.map((c) => ({ id: c.chapter_id, name: c.name })) }] : []);
        setOutside(narrowed?.outside ?? 0);
        setChapters(narrowed?.book.chapters.map((c) => ({ id: c.chapter_id, name: c.name, due: c.due, fresh: c.fresh })) ?? []);
      } catch (e) { if (!gone) setError(String(e)); }
    })();
    return () => { gone = true; };
  }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40" onClick={onClose}>
      <div className="w-[min(72rem,94vw)] h-[min(48rem,92vh)] rounded-xl overflow-hidden shadow-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        {difficult && chapters && all ? (
          <DifficultRun title={book?.name ?? ""} books={all} load={cachedPackage} store={store} conflicts={conflicts} onClose={onClose} />
        ) : chapters ? (
          <StudyRun book={book?.name ?? ""} color={book?.color ?? "white"} chapters={chapters} load={cachedPackage} outside={outside} store={store} conflicts={conflicts} onClose={onClose} />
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
