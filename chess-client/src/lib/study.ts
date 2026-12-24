// The Study board: one's own games taken through an analysis — added, then
// analysed by oneself, scheduled for a training (a date and a trainer), the
// training's comments added, done. The server keeps each game's steps
// (chess-db study.rs); the column a card is in follows from them.

import { apiDelete, apiGet, putJson } from "../api";

export type Stage = "analyse" | "analysed" | "scheduled" | "comments" | "done";

export interface Study {
  added_at: string;
  analysed_at: string | null;
  training_date: string | null;
  trainer: string | null;
  done_at: string | null;
}

export interface StudyCard extends Study {
  id: number;
  white: string;
  black: string;
  white_id: number;
  black_id: number;
  white_fide_id: number | null;
  black_fide_id: number | null;
  white_elo: number | null;
  black_elo: number | null;
  event: string | null;
  date: string | null;
  result: string | null;
  eco: string | null;
  opening_line: string | null;
  stage: Stage;
}

export interface StudyBoard {
  cards: StudyCard[];
  /** The trainers named so far, the latest training's first. */
  trainers: string[];
  /** The server's today (YYYY-MM-DD), which the columns follow. */
  today: string;
  /** How long a finished card stays on the board. */
  done_days: number;
}

/** The columns, in order. "comments" is not chosen: a card gets there when
 *  its training's day comes. */
export const COLUMNS: { stage: Stage; title: string; hint: string }[] = [
  { stage: "analyse", title: "To analyse", hint: "Games picked for an analysis" },
  { stage: "analysed", title: "Analysed myself", hint: "Ready to submit for a training" },
  { stage: "scheduled", title: "Scheduled", hint: "Submitted for a training: its date and trainer" },
  { stage: "comments", title: "Add comments", hint: "The training has been: write down what came up in it" },
  { stage: "done", title: "Done", hint: "Finished — the last 30 days" },
];

export const stageTitle = (s: Stage) => COLUMNS.find((c) => c.stage === s)?.title ?? s;

/** The game lists' word for a game's place: "Analysed" once done. */
export const stageMark = (s: Stage) => (s === "done" ? "Analysed" : stageTitle(s));

/** Where a card is put. */
export interface StudyMove {
  stage: "analyse" | "analysed" | "scheduled" | "done";
  training_date?: string;
  trainer?: string;
}

/** Told when a game's place on the board changes, so that lists and
 *  Details showing it read it again. */
export const STUDY_CHANGED = "lpdo:study-changed";
const changed = () => window.dispatchEvent(new Event(STUDY_CHANGED));

export const getStudyBoard = (all = false) => apiGet<StudyBoard>(`/study${all ? "?all=true" : ""}`);

export async function setStudy(id: number, move: StudyMove): Promise<{ study: Study; stage: Stage }> {
  const r = await putJson<{ study: Study; stage: Stage }>(`/games/${id}/study`, move);
  changed();
  return r;
}

/** Several games put on the board at once; the number put there. */
export async function addToStudy(ids: number[]): Promise<number> {
  let n = 0;
  for (const id of ids) {
    await setStudy(id, { stage: "analyse" });
    n++;
  }
  return n;
}

export async function removeFromStudy(id: number): Promise<void> {
  await apiDelete(`/games/${id}/study`);
  changed();
}

/** "12 Jan" — "12 Jan 2026" when not this year. */
export function shortDate(iso: string | null | undefined, today?: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const year = (today ?? new Date().toISOString()).slice(0, 4);
  return `${d} ${months[m - 1]}${String(y) === year ? "" : ` ${y}`}`;
}

/** Today here, as YYYY-MM-DD. */
export function localToday(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
