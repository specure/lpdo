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

// The difficult moves practised today, in completed batches — kept on this
// device, so the drill started again the same day goes on with the rest.
const DONE_KEY = "lpdoDifficultDone";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The moves (card keys) practised today in a completed batch. */
export function practisedToday(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(DONE_KEY) ?? "null") as { day: string; keys: string[] } | null;
    return new Set(v && v.day === today() ? v.keys : []);
  } catch { return new Set(); }
}

/** A batch completed: its moves kept as practised today. */
export function markPractised(keys: string[]): void {
  const s = practisedToday();
  for (const k of keys) s.add(k);
  try { localStorage.setItem(DONE_KEY, JSON.stringify({ day: today(), keys: [...s] })); } catch { /* not kept */ }
}

/** Today's practised moves forgotten: all of them asked again. */
export function clearPractised(): void {
  try { localStorage.removeItem(DONE_KEY); } catch { /* nothing kept */ }
}
