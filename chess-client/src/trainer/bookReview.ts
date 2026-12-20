// What a book's daily review asks (#327), counted on the drill's own lines —
// the session's Lines and Cut rare ends, as a chapter's drill takes them —
// on the phone and on the desktop alike. A move learnt on a line the
// settings now leave out keeps its schedule but is not asked: counted apart
// (`outside`), to be told.

import { buildDrill, cardCounts, type Card } from "./drill";
import type { LpdoChapter } from "./format";

/** One chapter's part in the review. */
export interface ChapterReview {
  id: number;
  name: string;
  /** Moves due on the drill's lines, and those never met there. */
  due: number;
  fresh: number;
  /** The cards on the drill's lines; those due; due on every main line; never met. */
  keys: Set<string>;
  dueKeys: Set<string>;
  freshKeys: Set<string>;
  everyDueKeys: Set<string>;
}

/** A chapter's moves due and new on its drill's lines (`coverage`, `cut`),
 *  and its moves due on every main line. */
export function chapterReview(c: LpdoChapter, cards: Record<string, Card>, now: number, coverage: number, cut: boolean): ChapterReview {
  const drill = buildDrill(c, coverage, cut);
  const isDue = (k: string) => !!cards[k] && cards[k].due <= now;
  const keys = new Set(drill.cardOf.values());
  const dueKeys = new Set([...keys].filter(isDue));
  const freshKeys = new Set([...drill.cardOf.values()].filter((k) => !cards[k]));
  const everyDueKeys = new Set([...buildDrill(c, 1, false).cardOf.values()].filter(isDue));
  return { id: c.chapter.id, name: c.name, due: dueKeys.size, fresh: cardCounts(drill, cards, now).fresh, keys, dueKeys, freshKeys, everyDueKeys };
}

/** A book's moves on its chapters' drill lines — in all, due and new — each
 *  card once (a move in two chapters is one card), and those due only on lines the
 *  settings leave out — asked in none of its chapters. */
export function bookReview(rows: ChapterReview[]): { total: number; due: number; fresh: number; outside: number } {
  const due = new Set<string>(), every = new Set<string>(), fresh = new Set<string>(), all = new Set<string>();
  for (const r of rows) {
    for (const k of r.keys) all.add(k);
    for (const k of r.dueKeys) due.add(k);
    for (const k of r.freshKeys) fresh.add(k);
    for (const k of r.everyDueKeys) every.add(k);
  }
  let outside = 0;
  for (const k of every) if (!due.has(k)) outside++;
  return { total: all.size, due: due.size, fresh: fresh.size, outside };
}

/** "4 moves due outside your lines (80%, rare ends cut) are not asked —
 *  raise Lines …": what the review leaves out, in words; null for none.
 *  (At 100% nothing is cut: none is left out.) */
export function outsideNote(outside: number, coverage: number, cut: boolean): string | null {
  if (outside <= 0) return null;
  const one = outside === 1;
  return `${outside} ${one ? "move" : "moves"} due outside your lines (${Math.round(coverage * 100)}%${cut ? ", rare ends cut" : ""}) ${one ? "is" : "are"} not asked — raise Lines${cut ? " or untick Cut rare ends" : ""} in Session to include ${one ? "it" : "them"}.`;
}

/** A step of a book's study round: a chapter's drill asking only `keys`
 *  (its share of the round's moves due), or — `learn` — teaching its new
 *  moves. */
export interface StudyStep { chapterId: number; name: string; learn: boolean; keys?: Set<string> }

/** A round of a book's study (`pkgs`: its chapters, in the book's order):
 *  up to `quota` of the moves due on the drill's lines, the most overdue
 *  first — each card once, asked in the first chapter that has it; by
 *  chapter, the one with the most overdue move first — then the chapters
 *  with new moves on their lines, in the book's order. */
export function planRound(pkgs: LpdoChapter[], cards: Record<string, Card>, now: number, coverage: number, cut: boolean, quota: number): StudyStep[] {
  const owner = new Map<string, LpdoChapter>();
  const learn: StudyStep[] = [];
  for (const c of pkgs) {
    const drill = buildDrill(c, coverage, cut);
    for (const k of drill.cardOf.values()) {
      if (cards[k] && cards[k].due <= now && !owner.has(k)) owner.set(k, c);
    }
    if (cardCounts(drill, cards, now).fresh > 0) learn.push({ chapterId: c.chapter.id, name: c.name, learn: true });
  }
  const due = [...owner.keys()].sort((a, b) => cards[a].due - cards[b].due).slice(0, quota);
  const byChapter = new Map<number, StudyStep>();
  for (const k of due) {
    const c = owner.get(k)!;
    let s = byChapter.get(c.chapter.id);
    if (!s) byChapter.set(c.chapter.id, s = { chapterId: c.chapter.id, name: c.name, learn: false, keys: new Set() });
    s.keys!.add(k);
  }
  return [...byChapter.values(), ...learn];
}
