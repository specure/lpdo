// Where one's active books — or chapters of one book — disagree on one's
// move (#327): "after 1.c4 e5 2.Nc3 Nf6, Classical English plays 3.Nf3,
// Other plays 3.g3". In a game only one can be played: decide, and switch
// the other off in its chapter (Lines tab, or the move's switch) — the line
// below it goes with it. Left as it is, both are one's moves: the drill
// takes either without a miss, and asks each in its own book.

import { useEffect } from "react";
import type { Conflict } from "../../lib/drillServer";

/** "1.c4 e5 2.Nc3 Nf6" */
export function movesText(path: string[]): string {
  return path.map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}.${san}` : san)).join(" ");
}

/** "3.Nf3" or "3…g6": a move after `path`. */
const moveText = (path: string[], san: string) => `${Math.floor(path.length / 2) + 1}${path.length % 2 ? "…" : "."}${san}`;

export default function ConflictsDialog({ conflicts, bookId, onOpen, onClose }: {
  conflicts: Conflict[];
  /** The book the list was opened from: its own conflicts first. */
  bookId: number;
  /** A chapter opened at the position. */
  onOpen: (chapterId: number, c: Conflict) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const mine = (c: Conflict) => c.moves.some((m) => m.sources.some((s) => s.book_id === bookId));
  const list = [...conflicts.filter(mine), ...conflicts.filter((c) => !mine(c))];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40" onClick={onClose}>
      <div className="w-[min(46rem,94vw)] max-h-[86vh] flex flex-col rounded-xl shadow-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-4 pb-3 border-b border-outline/40">
          <div className="text-title-md text-on-surface">Where your books disagree</div>
          <div className="mt-1 text-body-sm text-on-surface-variant">
            Positions where your active books (or chapters) play different moves of yours. In a game you play one:
            switch the other off in its chapter, and the line below it goes too. Left as they are, both count as
            yours: the drill asks each in its own book, and takes the other without a miss.
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 flex flex-col gap-4">
          {list.length === 0 && <div className="text-body-md text-on-surface-variant">Your active books agree everywhere.</div>}
          {list.map((c) => (
            <div key={`${c.color}:${c.position}`} className="flex flex-col gap-1">
              <div className="text-label-md text-on-surface-variant">
                {c.color === "white" ? "White" : "Black"} · {c.path.length ? <>after <span className="font-mono text-on-surface">{movesText(c.path)}</span></> : "the start position"}
              </div>
              {c.moves.map((m) => (
                <div key={m.uci} className="flex items-baseline gap-3 pl-2">
                  <span className="w-16 shrink-0 font-mono text-body-md text-on-surface">{moveText(c.path, m.san)}</span>
                  <div className="flex-1 min-w-0 flex flex-wrap gap-x-3 gap-y-0.5">
                    {m.sources.map((s) => (
                      <button key={s.chapter_id} onClick={() => onOpen(s.chapter_id, c)}
                        title="Open the chapter at this position"
                        className={`text-left text-body-sm hover:underline ${s.book_id === bookId ? "text-primary" : "text-on-surface-variant"}`}>
                        {s.book} · {s.chapter}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="px-5 py-3 border-t border-outline/40 flex justify-end">
          <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary hover:bg-primary/8">Close</button>
        </div>
      </div>
    </div>
  );
}
