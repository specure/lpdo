// Difficult moves (#327): where a move is in its chapter, and the move one
// keeps playing there instead.

import { Chess } from "chess.js";
import type { PNode } from "./format";
import type { Drill } from "./drill";

/** Moves as text: "1.e4 e5 2.Nf3 Nc6" (from the start). */
export const movesText = (moves: PNode[]) =>
  moves.map((m, i) => `${i % 2 === 0 ? `${i / 2 + 1}.` : ""}${m.san}`).join(" ");

/** The moves to `node` in its chapter (not counting it); null when absent. */
export function pathTo(drill: Drill, node: PNode): PNode[] | null {
  const walk = (level: PNode[], at: PNode[]): PNode[] | null => {
    for (const n of level) {
      if (n === node) return at;
      const found = walk(n.children, [...at, n]);
      if (found) return found;
    }
    return null;
  };
  return walk(drill.chapter.tree, []);
}

/** A move in SAN at `fen`, as UCI ("f1c4"); null where it cannot be played. */
export function uciOf(fen: string, san: string): string | null {
  try {
    const m = new Chess(fen).move(san);
    return m ? m.from + m.to + (m.promotion ?? "") : null;
  } catch { return null; }
}

/** A move in UCI at `fen`, as SAN; undefined where it cannot be played. */
export function sanOf(fen: string | undefined, uci: string): string | undefined {
  if (!fen) return undefined;
  try { return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined })?.san; } catch { return undefined; }
}

/** The move most often played instead at `key` (and how often). */
export function usualMiss(played: Record<string, number> | undefined): { san: string; n: number } | null {
  if (!played) return null;
  let out: { san: string; n: number } | null = null;
  for (const [san, n] of Object.entries(played)) if (!out || n > out.n) out = { san, n };
  return out;
}
