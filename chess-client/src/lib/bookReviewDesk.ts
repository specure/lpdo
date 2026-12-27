// A book's study on the desktop (#327), its moves due counted on the drill's
// own lines (trainer/bookReview) as the phone counts them. The server counts
// every main line (`/drill/today`) — more than the drill's lines can hold,
// never fewer — so its chapters are built into packages and counted again
// (every one: the book's moves in all are counted too). The packages are kept
// for the study that follows, until the page lets them go (`forgetPackages`:
// the books changed, a drill closed).

import { chapterPackage } from "./practicePackage";
import type { BookToday } from "./drillServer";
import { bookReview, chapterReview } from "../trainer/bookReview";
import { drillCoverage, drillCut, type Card } from "../trainer/drill";
import type { LpdoChapter } from "../trainer/format";

const packages = new Map<number, Promise<LpdoChapter>>();

/** The packages kept: let go, to be built again from the server. */
export const forgetPackages = () => packages.clear();

/** A chapter's package, kept once built. */
export function cachedPackage(id: number): Promise<LpdoChapter> {
  let p = packages.get(id);
  if (!p) {
    p = chapterPackage(id);
    packages.set(id, p);
    p.catch(() => packages.delete(id));
  }
  return p;
}

/** The server's figures for a book narrowed to the drill's lines (Lines and
 *  Cut rare ends as now set): its chapters' moves due and new, the book's
 *  moves in all (`total`), due and new (`fresh`) each card once, the difficult ones (`hard`, by
 *  chapter; the book's in `book.hard`), and `outside` — the moves due only
 *  on lines the settings leave out. */
export async function narrowBook(book: BookToday, cards: Record<string, Card>): Promise<{ book: BookToday; total: number; fresh: number; outside: number; hard: Map<number, number> }> {
  const coverage = drillCoverage(), cut = drillCut(), now = Date.now();
  const need = book.chapters;
  // A few at a time: a chapter not analysed yet has its figures worked out
  // on the spot, on the server.
  const parts: ReturnType<typeof chapterReview>[] = [];
  for (let i = 0; i < need.length; i += 3) {
    const batch = await Promise.all(need.slice(i, i + 3).map(async (c) => chapterReview(await cachedPackage(c.chapter_id), cards, now, coverage, cut)));
    parts.push(...batch);
  }
  const byId = new Map(parts.map((p) => [p.id, p]));
  const { total, due, fresh, hard, outside } = bookReview(parts, cards);
  return {
    total,
    fresh,
    outside,
    hard: new Map(parts.map((p) => [p.id, p.hard])),
    book: {
      ...book,
      due,
      hard,
      chapters: book.chapters.map((c) => {
        const r = byId.get(c.chapter_id);
        return { ...c, due: r?.due ?? 0, fresh: r?.fresh ?? 0 };
      }),
    },
  };
}
