// A stretch of a line (#327): what is learnt at once — one's moves from a
// position on to the next junction, where the opponent has more than one
// reply on the drill's lines (or the line ends), the opponent's single
// replies between them; split after STRETCH_OWN of one's moves, so a long
// forced line is not learnt in one go. A new stretch is walked through
// first (its comments, the book's arrows, the opponent's replies after each
// of one's moves), then tested.

import { nextMoves, sideToMove, type Card, type Drill } from "./drill";
import { bareSan, type PNode, type Stats } from "./format";

/** One's moves in a stretch, at most. */
export const STRETCH_OWN = 6;

/** A stretch: the moves before it (`path`), its moves, and one's own moves
 *  in it never met (their cards' keys). */
export interface Stretch { path: PNode[]; moves: PNode[]; newKeys: string[] }

/** The stretch from `path` (one's move to play there) on the drill's lines:
 *  one's move — the one never met first, else the first — then the
 *  opponent's reply while it is the only one, to the next junction. */
export function stretchFrom(d: Drill, path: PNode[], cards: Record<string, Card>): Stretch {
  const moves: PNode[] = [];
  const newKeys: string[] = [];
  const p = [...path];
  let own = 0;
  for (;;) {
    if (sideToMove(p) === d.color) {
      const mine = nextMoves(d, p);
      const m = mine.find((n) => { const k = d.cardOf.get(n); return k && !cards[k]; }) ?? mine[0];
      if (!m) break;
      moves.push(m);
      p.push(m);
      const k = d.cardOf.get(m);
      if (k && !cards[k] && !newKeys.includes(k)) newKeys.push(k);
      if (++own >= STRETCH_OWN) break;
    } else {
      const replies = nextMoves(d, p);
      if (replies.length !== 1) break;
      moves.push(replies[0]);
      p.push(replies[0]);
    }
  }
  return { path, moves, newKeys };
}

/** Whether the opponent has more than one reply after `line[0..i)`. */
const junction = (d: Drill, line: PNode[], i: number) => nextMoves(d, line.slice(0, i)).length > 1;

/** The stretch of a line (`line`, its moves) that the ply `at` is in — to
 *  learn it again: back to the junction before (or the line's first move
 *  of one's own), on to the next, along this line; every move of one's own
 *  in it, met or not. */
export function stretchOf(d: Drill, line: PNode[], at: number): { start: number; end: number } {
  const ownAt = (i: number) => sideToMove(line.slice(0, i)) === d.color;
  const first = ownAt(0) ? 0 : 1;
  let start = Math.max(first, Math.min(at, line.length - 1));
  if (!ownAt(start)) start--;
  while (start > first && !junction(d, line, start - 1)) start -= 2;
  let end = start, own = 0;
  while (end < line.length) {
    if (ownAt(end)) { end++; if (++own >= STRETCH_OWN) break; continue; }
    if (junction(d, line, end)) break;
    end++;
  }
  return { start: Math.max(0, start), end };
}

/** A reply of the opponent's in a position, by the database: its share,
 *  and how one's book has it — on the drill's lines, in the book but left
 *  out (Lines, Cut rare ends), or not in the book. */
export interface Reply { san: string; share: number; mark: "lines" | "book" | "none" }

/** The opponent's replies after one's move (`after`, its node; `stats`, the
 *  position's figures), the most played first: those of `least` of the
 *  games or more, and the rest summed (`others`). */
export function repliesAt(d: Drill, after: PNode, stats: Stats | undefined, least = 0.03): { games: number; replies: Reply[]; others: number } | null {
  if (!stats?.moves.length) return null;
  const book = after.children.filter((n) => !n.off);
  const replies: Reply[] = [];
  let others = 0;
  for (const [san, share] of [...stats.moves].sort((a, b) => b[1] - a[1])) {
    if (share < least) { others += share; continue; }
    const n = book.find((x) => bareSan(x.san) === bareSan(san));
    replies.push({ san, share, mark: !n ? "none" : d.inSession.has(n) ? "lines" : "book" });
  }
  return { games: stats.games, replies, others };
}
