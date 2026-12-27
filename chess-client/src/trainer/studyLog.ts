// The study log (#327), kept on this device — and, when the phone is linked,
// on the server too, for good (sync.ts): what was studied each day —
// a book's Study (its rounds) or a chapter's drill — the difficult moves
// tested, the moves reviewed and learnt, the first answers right and missed, and the time spent (between
// answers, long pauses left out). The last 30 days are kept. A book's rounds
// of the day are read from it: the next round's number, and a round left
// part-way resumed.

import type { Side } from "./format";

/** What a study is of: a book's colour, or — "both" — every book shown at
 *  once (Study all). */
export type StudyColor = Side | "both";

/** One session: a book's study, or a chapter's drill. */
export interface LogEntry {
  id: string;
  /** The local day it began ("2026-12-20"), and when; its last answer. */
  day: string;
  start: number;
  end: number;
  /** The time spent, in ms: the gaps between answers, each at most PAUSE. */
  active: number;
  kind: "study" | "drill";
  book: string;
  color: StudyColor;
  /** A drill's chapter. */
  chapter?: string;
  chapterId?: number;
  /** A study's rounds finished. */
  rounds: number;
  /** Moves met before and answered; new moves shown. */
  reviewed: number;
  fresh: number;
  /** Difficult moves looked at and tested (a study), and those cleared —
   *  right at the first answer (absent on entries kept before: none). */
  difficult?: number;
  cleared?: number;
  /** First answers to each move, right and missed. */
  right: number;
  wrong: number;
  /** The moves answered so far (each counted once), and those shown. */
  keys: string[];
  shownKeys: string[];
}

/** A book's study on a day: rounds finished, and the round going on — the
 *  moves it has reviewed and taught so far, and its first answers right and
 *  missed (absent on days kept before: none). */
export interface BookDay { rounds: number; reviewed: number; fresh: number; right?: number; wrong?: number }

interface Log { entries: LogEntry[]; books: Record<string, BookDay> }

const KEY = "lpdoStudyLog";
export const LOG_DAYS = 30;
/** A gap between answers longer than this counts as this much. */
const PAUSE = 2 * 60 * 1000;

export const localDay = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function read(): Log {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) ?? "null") as Log | null;
    if (l && Array.isArray(l.entries)) return { entries: l.entries, books: l.books ?? {} };
  } catch { /* not kept */ }
  return { entries: [], books: {} };
}

function write(l: Log): void {
  // The last LOG_DAYS days kept; a book's rounds only today's.
  const oldest = localDay(Date.now() - (LOG_DAYS - 1) * 24 * 60 * 60 * 1000);
  const today = localDay();
  l.entries = l.entries.filter((e) => e.day >= oldest);
  l.books = Object.fromEntries(Object.entries(l.books).filter(([k]) => k.startsWith(`${today}|`)));
  try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* full or off: not kept */ }
}

const bookKey = (book: string, color: StudyColor, day = localDay()) => `${day}|${color}|${book}`;

/** The sessions of the last 30 days, the newest first. */
export const logEntries = (): LogEntry[] => read().entries.slice().sort((a, b) => b.start - a.start);

/** The sessions answered in after `after` (ms): to be sent to the server. */
export const changedSince = (after: number): LogEntry[] => read().entries.filter((e) => e.end > after);

/** The server's sessions taken in: those not here added, and those with
 *  later answers than here replacing these (the last 30 days kept). */
export function mergeEntries(remote: LogEntry[]): number {
  const l = read();
  const byId = new Map(l.entries.map((e, i) => [e.id, i]));
  let n = 0;
  for (const r of remote) {
    if (!r || typeof r.id !== "string" || typeof r.day !== "string" || typeof r.end !== "number") continue;
    const i = byId.get(r.id);
    if (i === undefined) { byId.set(r.id, l.entries.length); l.entries.push(r); n++; }
    else if (l.entries[i].end < r.end) { l.entries[i] = r; n++; }
  }
  if (n) write(l);
  return n;
}

/** A book's Study today, summed over its sessions. */
export function studiedToday(book: string, color: StudyColor): { rounds: number; reviewed: number; fresh: number } {
  const today = localDay();
  return read().entries.filter((e) => e.day === today && e.kind === "study" && e.book === book && e.color === color)
    .reduce((s, e) => ({ rounds: s.rounds + e.rounds, reviewed: s.reviewed + e.reviewed, fresh: s.fresh + e.fresh }), { rounds: 0, reviewed: 0, fresh: 0 });
}

/** A book's study today: its rounds, and the round going on. */
export const bookDay = (book: string, color: StudyColor): BookDay => read().books[bookKey(book, color)] ?? { rounds: 0, reviewed: 0, fresh: 0 };

/** "Studied today: …" for a book's line: the rounds finished, and the one
 *  begun and left part-way (its moves counted, not yet finished). */
export function studiedTodayLine(book: string, color: StudyColor): string | null {
  const b = bookDay(book, color);
  const s = studiedToday(book, color);
  const rounds = Math.max(b.rounds, s.rounds);
  const going = b.reviewed + b.fresh > 0 || (rounds === 0 && s.reviewed + s.fresh > 0);
  if (!rounds && !going) return null;
  const done = rounds ? `${rounds} ${rounds === 1 ? "round" : "rounds"}` : "";
  const now = going ? (rounds ? `round ${rounds + 1} in progress` : "round in progress") : "";
  return `Studied today: ${[done, now].filter(Boolean).join(" · ")}`;
}

/** A book's round finished today: the next one begins from nothing. */
export function roundDone(book: string, color: StudyColor): void {
  const l = read();
  const k = bookKey(book, color);
  const b = l.books[k] ?? { rounds: 0, reviewed: 0, fresh: 0 };
  l.books[k] = { rounds: b.rounds + 1, reviewed: 0, fresh: 0 };
  const e = l.entries.find((x) => x.id === currentStudy.get(k));
  if (e) e.rounds++;
  write(l);
}

// The study session going on for a book today (its entry's id).
const currentStudy = new Map<string, string>();

/** A session's answers kept as they come: given to the drill. */
export interface LogSession {
  /** One's move answered (its card's key), right or not. */
  answer(key: string, right: boolean): void;
  /** A new move shown. */
  shown(key: string): void;
  /** A difficult move tested (its first answer): cleared, or not. */
  difficult(key: string, cleared: boolean): void;
}

/** A session begun: its entry made at its first answer. */
export function startSession(what: { kind: "study" | "drill"; book: string; color: StudyColor; chapter?: string; chapterId?: number }): LogSession {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const start = Date.now();
  if (what.kind === "study") currentStudy.set(bookKey(what.book, what.color), id);
  const update = (f: (e: LogEntry, l: Log) => void) => {
    const l = read();
    let e = l.entries.find((x) => x.id === id);
    const now = Date.now();
    if (!e) {
      e = { id, day: localDay(start), start, end: start, active: 0, ...what, rounds: 0, reviewed: 0, fresh: 0, right: 0, wrong: 0, keys: [], shownKeys: [] };
      l.entries.push(e);
    }
    e.active += Math.min(now - e.end, PAUSE);
    e.end = now;
    f(e, l);
    write(l);
  };
  /** The book's round going on, moved on (a study). */
  const round = (l: Log, d: Partial<BookDay>) => {
    if (what.kind !== "study") return;
    const k = bookKey(what.book, what.color);
    const b = l.books[k] ?? { rounds: 0, reviewed: 0, fresh: 0 };
    l.books[k] = { rounds: b.rounds, reviewed: b.reviewed + (d.reviewed ?? 0), fresh: b.fresh + (d.fresh ?? 0), right: (b.right ?? 0) + (d.right ?? 0), wrong: (b.wrong ?? 0) + (d.wrong ?? 0) };
  };
  return {
    answer: (key, right) => update((e, l) => {
      if (e.keys.includes(key)) return;
      e.keys.push(key);
      if (right) e.right++; else e.wrong++;
      round(l, right ? { right: 1 } : { wrong: 1 });
      if (!e.shownKeys.includes(key)) { e.reviewed++; round(l, { reviewed: 1 }); }
    }),
    difficult: (key, cleared) => update((e) => {
      if (e.keys.includes(key)) return;
      e.keys.push(key);
      if (cleared) e.right++; else e.wrong++;
      e.difficult = (e.difficult ?? 0) + 1;
      if (cleared) e.cleared = (e.cleared ?? 0) + 1;
    }),
    shown: (key) => update((e, l) => {
      if (e.shownKeys.includes(key)) return;
      e.shownKeys.push(key);
      e.fresh++;
      round(l, { fresh: 1 });
    }),
  };
}
