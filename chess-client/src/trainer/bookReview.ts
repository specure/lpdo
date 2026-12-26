// What a book's daily review asks (#327), counted on the drill's own lines —
// the session's Lines and Cut rare ends, as a chapter's drill takes them —
// on the phone and on the desktop alike. A move learnt on a line the
// settings now leave out keeps its schedule but is not asked: counted apart
// (`outside`), to be told.

import { buildDrill, cardCounts, type Card, type Drill } from "./drill";
import type { LpdoChapter, PNode, Stats } from "./format";
import { stretchFrom } from "./stretch";

/** One chapter's part in the review. */
export interface ChapterReview {
  id: number;
  name: string;
  /** Moves due on the drill's lines (the difficult ones apart), those never
   *  met there, and the difficult ones (the backlog). */
  due: number;
  fresh: number;
  hard: number;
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
  // A difficult move is in the backlog, not among those due.
  const isDue = (k: string) => !!cards[k] && cards[k].due <= now && !cards[k].hard;
  const keys = new Set(drill.cardOf.values());
  const dueKeys = new Set([...keys].filter(isDue));
  const freshKeys = new Set([...drill.cardOf.values()].filter((k) => !cards[k]));
  const everyDueKeys = new Set([...buildDrill(c, 1, false).cardOf.values()].filter(isDue));
  const n = cardCounts(drill, cards, now);
  return { id: c.chapter.id, name: c.name, due: dueKeys.size, fresh: n.fresh, hard: n.hard, keys, dueKeys, freshKeys, everyDueKeys };
}

/** A book's moves on its chapters' drill lines — in all, due and new — each
 *  card once (a move in two chapters is one card), the difficult ones, and those due only on lines the
 *  settings leave out — asked in none of its chapters. */
export function bookReview(rows: ChapterReview[], cards: Record<string, Card>): { total: number; due: number; fresh: number; hard: number; outside: number } {
  const due = new Set<string>(), every = new Set<string>(), fresh = new Set<string>(), all = new Set<string>();
  for (const r of rows) {
    for (const k of r.keys) all.add(k);
    for (const k of r.dueKeys) due.add(k);
    for (const k of r.freshKeys) fresh.add(k);
    for (const k of r.everyDueKeys) every.add(k);
  }
  let outside = 0;
  for (const k of every) if (!due.has(k)) outside++;
  const hard = [...all].filter((k) => cards[k]?.hard).length;
  return { total: all.size, due: due.size, fresh: fresh.size, hard, outside };
}

/** "4 moves due outside your lines (80%, rare ends cut) are not asked —
 *  raise Lines …": what the review leaves out, in words; null for none.
 *  (At 100% nothing is cut: none is left out.) */
export function outsideNote(outside: number, coverage: number, cut: boolean): string | null {
  if (outside <= 0) return null;
  const one = outside === 1;
  return `${outside} ${one ? "move" : "moves"} due outside your lines (${Math.round(coverage * 100)}%${cut ? ", rare ends cut" : ""}) ${one ? "is" : "are"} not asked — raise Lines${cut ? " or untick Cut rare ends" : ""} in Session to include ${one ? "it" : "them"}.`;
}

/** A step of a book's study round: its difficult moves (`difficult`, the
 *  cards, looked at then tested — across the chapters), a chapter's drill
 *  asking only `keys` (its share of the round's moves due), or — `learn` —
 *  teaching `newKeys`, in that order. */
export interface StudyStep { chapterId: number; name: string; learn: boolean; keys?: Set<string>; newKeys?: string[]; difficult?: string[] }

/** Difficult moves a round looks at, then tests. */
export const DIFFICULT_PER_ROUND = 10;

/** A new move of one's own, ranked: where it is first met (`path`, the
 *  moves to it; `drill`, its chapter's). */
export interface NewMove { key: string; chapterId: number; name: string; path: PNode[]; drill: Drill }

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
    const walk = (level: PNode[], stats: Stats | undefined, path: PNode[], before: string | null) => {
      for (const n of level) {
        if (!d.inSession.has(n)) continue;
        const key = d.cardOf.get(n);
        let next = before;
        if (key && !cards[key]) {
          if (!items.has(key)) items.set(key, { key, chapterId: chapter.chapter.id, name: chapter.name, path, drill: d, games: stats?.games ?? 0, ply: path.length, seq: seq++, before });
          next = key;
        }
        walk(n.children, n.stats, [...path, n], next);
      }
    };
    walk(chapter.tree, chapter.start.stats, [], null);
  }
  const ranked = [...items.values()].sort((a, b) => b.games - a.games || a.ply - b.ply || a.seq - b.seq);
  const out: NewMove[] = [];
  const placed = new Set<string>();
  const place = (it: Item) => {
    if (placed.has(it.key)) return;
    placed.add(it.key);
    const pre = it.before ? items.get(it.before) : undefined;
    if (pre) place(pre);
    out.push({ key: it.key, chapterId: it.chapterId, name: it.name, path: it.path, drill: it.drill });
  };
  for (const it of ranked) place(it);
  return out;
}

/** The new moves in stretches (stretch.ts), in the order to learn them: a
 *  stretch from each move as ranked (rankNew) not taken by one before —
 *  its new moves, in their order — until `quota` new moves are taken; the
 *  last stretch whole, however many that makes. */
export function rankStretches(drills: Drill[], cards: Record<string, Card>, quota = Infinity): NewMove[] {
  const out: NewMove[] = [];
  const taken = new Set<string>();
  for (const m of rankNew(drills, cards)) {
    if (out.length >= quota) break;
    if (taken.has(m.key)) continue;
    const s = stretchFrom(m.drill, m.path, cards);
    let at = m.path;
    for (const node of s.moves) {
      const k = m.drill.cardOf.get(node);
      if (k && s.newKeys.includes(k) && !taken.has(k)) {
        taken.add(k);
        out.push({ ...m, key: k, path: at });
      }
      at = [...at, node];
    }
    if (!taken.has(m.key)) { taken.add(m.key); out.push(m); }
  }
  return out;
}

/** A round of a book's study (`pkgs`: its chapters, in the book's order):
 *  first up to `hardQuota` of its difficult moves on the drill's lines, the
 *  longest in the backlog first, whether due or not; then up to `quota` of
 *  the moves due there (the difficult ones apart), the most overdue first —
 *  each card once, asked in the first chapter that has it; by chapter, the
 *  one with the most overdue move first — then about `newQuota` new moves,
 *  stretch by stretch in the order to learn them (rankStretches): each run
 *  of them in one chapter a step. */
export function planRound(pkgs: LpdoChapter[], cards: Record<string, Card>, now: number, coverage: number, cut: boolean, quota: number, newQuota = Infinity, hardQuota = DIFFICULT_PER_ROUND): StudyStep[] {
  const owner = new Map<string, LpdoChapter>();
  const hard = new Set<string>();
  const drills = pkgs.map((c) => buildDrill(c, coverage, cut));
  for (const drill of drills) {
    for (const k of drill.cardOf.values()) {
      const c = cards[k];
      if (!c) continue;
      if (c.hard) hard.add(k);
      else if (c.due <= now && !owner.has(k)) owner.set(k, drill.chapter);
    }
  }
  const inBacklog = (k: string) => cards[k].since || cards[k].last;
  const difficult = [...hard].sort((a, b) => inBacklog(a) - inBacklog(b) || (a < b ? -1 : 1)).slice(0, hardQuota);
  const due = [...owner.keys()].sort((a, b) => cards[a].due - cards[b].due).slice(0, quota);
  const byChapter = new Map<number, StudyStep>();
  for (const k of due) {
    const c = owner.get(k)!;
    let s = byChapter.get(c.chapter.id);
    if (!s) byChapter.set(c.chapter.id, s = { chapterId: c.chapter.id, name: c.name, learn: false, keys: new Set() });
    s.keys!.add(k);
  }
  const learn: StudyStep[] = [];
  for (const m of rankStretches(drills, cards, newQuota)) {
    const last = learn[learn.length - 1];
    if (last && last.chapterId === m.chapterId) last.newKeys!.push(m.key);
    else learn.push({ chapterId: m.chapterId, name: m.name, learn: true, newKeys: [m.key] });
  }
  const first: StudyStep[] = difficult.length ? [{ chapterId: -1, name: "Difficult moves", learn: false, difficult }] : [];
  return [...first, ...byChapter.values(), ...learn];
}
