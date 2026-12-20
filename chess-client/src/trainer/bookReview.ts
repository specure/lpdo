// What a book's daily review asks (#327), counted on the drill's own lines —
// the session's Lines and Cut rare ends, as a chapter's drill takes them —
// on the phone and on the desktop alike. A move learnt on a line the
// settings now leave out keeps its schedule but is not asked: counted apart
// (`outside`), to be told.

import { buildDrill, cardCounts, type Card, type Drill } from "./drill";
import type { LpdoChapter, PNode, Stats } from "./format";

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
 *  (its share of the round's moves due), or — `learn` — teaching `newKeys`,
 *  in that order. */
export interface StudyStep { chapterId: number; name: string; learn: boolean; keys?: Set<string>; newKeys?: string[] }

/** A new move of one's own, ranked. */
export interface NewMove { key: string; chapterId: number; name: string }

/** The new moves on the drills' lines (`drills`: a book's chapters in the
 *  book's order, or one chapter), in the order to learn them: the position
 *  with the most games in the database first, whichever chapter it is in —
 *  the earlier in its line, then the earlier in the book, among equals — but
 *  never a move before a new move of one's own on the way to it. A move in
 *  several chapters comes once, in the first that has it. A position without
 *  figures (a chapter not analysed) counts no games. */
export function rankNew(drills: Drill[], cards: Record<string, Card>): NewMove[] {
  interface Item extends NewMove { games: number; ply: number; seq: number; before: string | null }
  const items = new Map<string, Item>();
  let seq = 0;
  for (const d of drills) {
    const { chapter } = d;
    const walk = (level: PNode[], stats: Stats | undefined, ply: number, before: string | null) => {
      for (const n of level) {
        if (!d.inSession.has(n)) continue;
        const key = d.cardOf.get(n);
        let next = before;
        if (key && !cards[key]) {
          if (!items.has(key)) items.set(key, { key, chapterId: chapter.chapter.id, name: chapter.name, games: stats?.games ?? 0, ply, seq: seq++, before });
          next = key;
        }
        walk(n.children, n.stats, ply + 1, next);
      }
    };
    walk(chapter.tree, chapter.start.stats, 0, null);
  }
  const ranked = [...items.values()].sort((a, b) => b.games - a.games || a.ply - b.ply || a.seq - b.seq);
  const out: NewMove[] = [];
  const placed = new Set<string>();
  const place = (it: Item) => {
    if (placed.has(it.key)) return;
    placed.add(it.key);
    const pre = it.before ? items.get(it.before) : undefined;
    if (pre) place(pre);
    out.push({ key: it.key, chapterId: it.chapterId, name: it.name });
  };
  for (const it of ranked) place(it);
  return out;
}

/** A round of a book's study (`pkgs`: its chapters, in the book's order):
 *  up to `quota` of the moves due on the drill's lines, the most overdue
 *  first — each card once, asked in the first chapter that has it; by
 *  chapter, the one with the most overdue move first — then up to
 *  `newQuota` new moves, in the order to learn them (rankNew): each run of
 *  them in one chapter a step. */
export function planRound(pkgs: LpdoChapter[], cards: Record<string, Card>, now: number, coverage: number, cut: boolean, quota: number, newQuota = Infinity): StudyStep[] {
  const owner = new Map<string, LpdoChapter>();
  const drills = pkgs.map((c) => buildDrill(c, coverage, cut));
  for (const drill of drills) {
    for (const k of drill.cardOf.values()) {
      if (cards[k] && cards[k].due <= now && !owner.has(k)) owner.set(k, drill.chapter);
    }
  }
  const due = [...owner.keys()].sort((a, b) => cards[a].due - cards[b].due).slice(0, quota);
  const byChapter = new Map<number, StudyStep>();
  for (const k of due) {
    const c = owner.get(k)!;
    let s = byChapter.get(c.chapter.id);
    if (!s) byChapter.set(c.chapter.id, s = { chapterId: c.chapter.id, name: c.name, learn: false, keys: new Set() });
    s.keys!.add(k);
  }
  const learn: StudyStep[] = [];
  for (const m of rankNew(drills, cards).slice(0, newQuota)) {
    const last = learn[learn.length - 1];
    if (last && last.chapterId === m.chapterId) last.newKeys!.push(m.key);
    else learn.push({ chapterId: m.chapterId, name: m.name, learn: true, newKeys: [m.key] });
  }
  return [...byChapter.values(), ...learn];
}
