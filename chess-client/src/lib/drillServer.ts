// The drill's progress on the server (#327, chess-db's drill.rs): every
// answer sent as an event, the cards worked out there — one schedule for
// the desktop and, later, the phone. The cards this browser kept before are
// brought to the server once (`/drill/import`) and left in place. An event
// the server could not take waits in this browser's storage and goes with
// the next one.

import { apiGet, postJson, putJson } from "../api";
import { applySettings, currentSettings, localCardStore, setSettingsSink, type Card, type CardStore, type DrillEvent, type DrillSettings, type Played } from "../trainer/drill";

/** Today's work, as the server counts it: by active book and chapter. */
export interface ChapterToday { chapter_id: number; name: string; due: number; fresh: number; total: number }
export interface BookToday { book_id: number; name: string; color: "white" | "black"; due: number; hard?: number; learning_chapter_id: number | null; chapters: ChapterToday[] }
export interface DrillToday { new_today: number; books: BookToday[] }

/** A position where one's active books (or chapters) disagree on one's move. */
export interface ConflictSource { book_id: number; book: string; chapter_id: number; chapter: string }
export interface ConflictMove { san: string; uci: string; card: string; sources: ConflictSource[] }
export interface Conflict { color: "white" | "black"; position: string; key: string; path: string[]; moves: ConflictMove[] }

export const getDrillToday = (since: number) => apiGet<DrillToday>(`/drill/today?since=${since}`);
export const getDrillConflicts = () => apiGet<Conflict[]>("/drill/conflicts");

/** The conflicts by position (its hash, as in a card's key), for the drill. */
export type ConflictIndex = Map<string, ConflictMove[]>;
export const conflictIndex = (cs: Conflict[]): ConflictIndex => new Map(cs.map((c) => [c.position, c.moves]));

const DEVICE = "desktop";
const IMPORTED_KEY = "lpdoDrillImported";
const PENDING_KEY = "lpdoDrillPending";

const readPending = (): DrillEvent[] => {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]") ?? []; } catch { return []; }
};
const writePending = (es: DrillEvent[]) => {
  try { if (es.length) localStorage.setItem(PENDING_KEY, JSON.stringify(es)); else localStorage.removeItem(PENDING_KEY); } catch { /* not kept */ }
};

/** Events sent, those waiting first; kept to wait again when the server
 *  cannot take them. */
async function send(events: DrillEvent[]): Promise<void> {
  const all = [...readPending(), ...events];
  if (!all.length) return;
  try {
    await postJson("/drill/reviews", { events: all.map((e) => ({ ...e, device: DEVICE })) });
    writePending([]);
  } catch {
    writePending(all);
  }
}

/** This browser's cards from before, brought to the server — once. */
async function importOnce(): Promise<void> {
  try { if (localStorage.getItem(IMPORTED_KEY)) return; } catch { return; }
  const cards: Record<string, Card> = await localCardStore().all();
  if (Object.keys(cards).length) await postJson("/drill/import", { cards, device: DEVICE });
  try { localStorage.setItem(IMPORTED_KEY, new Date().toISOString()); } catch { /* asked again next time; the server ignores a card it has */ }
}

/** The drill's settings: the server's taken in, and a change here sent to
 *  it — one set for the desktop and the phone. */
export async function shareSettings(): Promise<void> {
  try { applySettings(await apiGet<DrillSettings>("/drill/settings")); } catch { /* an older server: this device's own */ }
  setSettingsSink((s) => { void putJson("/drill/settings", s).catch(() => {}); });
}

/** The settings as now set here, sent to the server — before anything reads
 *  them back from it. */
export const putSettings = () => putJson("/drill/settings", currentSettings());

/** The cards on the server — the desktop drill's store. */
export function serverCardStore(): CardStore {
  return {
    all: async () => {
      await importOnce();
      await send([]);
      await shareSettings();
      return apiGet<Record<string, Card>>("/drill/cards");
    },
    record: (e) => send([e]),
    newToday: async (since) => (await getDrillToday(since)).new_today,
    played: () => apiGet<Played>("/drill/played").catch(() => ({})),
  };
}
