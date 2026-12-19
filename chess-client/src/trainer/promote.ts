// One's move made the main one at its position, from the drill: which of
// the chapter's alternatives one plays. Done on the chapter's PGN (as the
// server keeps it) and on the package the drill has, the same way.

import type { AnnotatedGame, MoveNode } from "../lib/parsePgnTree";
import { bareSan, type LpdoChapter, type PNode } from "./format";

const same = (a: string, b: string) => bareSan(a) === bareSan(b);

/** The moves from the position before `line[i]`: that one and its
 *  variations (and theirs, where a variation's first move has some) — as
 *  the package lists a position's moves. Each with where it stands. */
function alternatives(line: MoveNode[], i: number): { line: MoveNode[]; i: number }[] {
  if (i >= line.length) return [];
  const out = [{ line, i }];
  for (const v of line[i].variations) out.push(...alternatives(v, 0));
  return out;
}

/** `san` made `line[i]`: the variation that has it promoted into the line,
 *  level by level (as the editor's Promote does it, repeated) — the line's
 *  old continuation becomes its first variation, the other variations
 *  follow. False when no move from here is `san`. */
function raise(line: MoveNode[], i: number, san: string): boolean {
  const head = line[i];
  if (!head) return false;
  if (same(head.san, san)) return true;
  for (const v of head.variations) {
    if (!raise(v, 0, san)) continue;
    const siblings = head.variations.filter((x) => x !== v);
    const oldTail = line.slice(i);
    head.variations = [];
    line.length = i;
    line.push(...v);
    const promoted = line[i];
    promoted.variations = [oldTail, ...siblings, ...promoted.variations];
    return true;
  }
  return false;
}

/** The last of the moves `sans` (from the start) made the main move at its
 *  position, in the chapter's tree, in place. "changed"; "already" when it
 *  was the main move; "missing" when the tree has no such line. */
export function promoteInGame(game: AnnotatedGame, sans: string[]): "changed" | "already" | "missing" {
  if (!sans.length) return "missing";
  const last = sans[sans.length - 1];
  // The position before the last move: every way down the moves tried — a
  // book may give the same move in two variations.
  const find = (line: MoveNode[], i: number, k: number): { line: MoveNode[]; i: number } | null => {
    if (k === sans.length - 1) return alternatives(line, i).some((a) => same(a.line[a.i].san, last)) ? { line, i } : null;
    for (const a of alternatives(line, i)) {
      if (!same(a.line[a.i].san, sans[k])) continue;
      const at = find(a.line, a.i + 1, k + 1);
      if (at) return at;
    }
    return null;
  };
  const at = find(game.mainLine, 0, 0);
  if (!at) return "missing";
  if (same(at.line[at.i].san, last)) return "already";
  return raise(at.line, at.i, last) ? "changed" : "missing";
}

/** The move at the end of `path` made the first of its position's moves in
 *  the package, in place (the same nodes: a drill's lines stay good). */
export function promoteInPackage(chapter: LpdoChapter, path: PNode[]): boolean {
  const node = path[path.length - 1];
  if (!node) return false;
  const level = path.length > 1 ? path[path.length - 2].children : chapter.tree;
  const at = level.indexOf(node);
  if (at <= 0) return false;
  level.splice(at, 1);
  level.unshift(node);
  return true;
}
