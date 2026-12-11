// The book's moves from a position: every move the chapter has there, in its
// order — the main move first, then its alternatives — wherever in the
// chapter the position is reached (by transposition too). The Moves tab
// shows them next to the database's moves where the book has more than one.

import type { AnnotatedGame, MoveNode } from "./parsePgnTree";

/** A position's key: the pieces, the side to move, castling and en passant —
 *  not the move counters, so a transposition is the same position. */
export const positionKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

/** The chapter's moves from each position, by `positionKey`, in the
 *  chapter's order: a line's move before its variations. */
export function bookMoveIndex(game: AnnotatedGame): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (fen: string, san: string) => {
    const k = positionKey(fen);
    const list = out.get(k);
    if (!list) out.set(k, [san]);
    else if (!list.includes(san)) list.push(san);
  };
  const walk = (line: MoveNode[], startFen: string) => {
    let before = startFen;
    for (const n of line) {
      if (n.scratch) break;
      add(before, n.san);
      for (const v of n.variations) walk(v, before);
      before = n.fen;
    }
  };
  walk(game.mainLine, game.startFen);
  return out;
}
