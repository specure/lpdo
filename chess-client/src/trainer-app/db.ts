// The phone trainer's storage (#327): the chapters sent to it, the cards'
// schedules and the list's settings (favourites, which colour), in the
// browser's IndexedDB — on the phone only, nothing sent anywhere. A chapter
// sent again replaces the one held (by its id on the desktop); the cards are
// keyed by position and move, and the favourites by the chapter's id, so
// they stay.

import type { LpdoChapter } from "../trainer/format";
import { applyEvent, storePositions, type Card, type CardStore, type Played } from "../trainer/drill";

const DB = "lpdo-trainer";
const CHAPTERS = "chapters";
const CARDS = "cards";
const PREFS = "prefs";

let opened: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    // Version 2: the settings' store.
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const s of [CHAPTERS, CARDS, PREFS]) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opened = null; reject(req.error); };
  });
  return opened;
}

function run<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const req = f(d.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

/** Every key and value of a store. */
function entries<T>(store: string): Promise<[string, T][]> {
  return db().then((d) => new Promise((resolve, reject) => {
    const out: [string, T][] = [];
    const req = d.transaction(store, "readonly").objectStore(store).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(out); return; }
      out.push([String(c.key), c.value as T]);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  }));
}

const chapterKey = (c: LpdoChapter) => String(c.chapter.id);

export const listChapters = () => entries<LpdoChapter>(CHAPTERS).then((es) => es.map(([, c]) => c));
/** A chapter kept, with the position before each move on it: the drill
 *  then opens it without replaying its lines. */
export const saveChapter = (c: LpdoChapter) => run(CHAPTERS, "readwrite", (s) => s.put(storePositions(c), chapterKey(c))).then(() => undefined);
export const deleteChapter = (c: LpdoChapter) => run(CHAPTERS, "readwrite", (s) => s.delete(chapterKey(c))).then(() => undefined);
export const deleteChapterById = (id: number) => run(CHAPTERS, "readwrite", (s) => s.delete(String(id))).then(() => undefined);

export const cardStore: CardStore = {
  all: () => entries<Card>(CARDS).then((es) => Object.fromEntries(es)),
  record: async (e) => {
    const before = await run<Card | undefined>(CARDS, "readonly", (s) => s.get(e.card));
    await run(CARDS, "readwrite", (s) => s.put(applyEvent(before, e.kind, e.at), e.card));
    // A miss: the move played instead, counted (the server's, all devices',
    // taken in at the next sync).
    if (e.kind === "wrong" && e.played) {
      const p = (await getMeta<Played>("played")) ?? {};
      const m = (p[e.card] ??= {});
      m[e.played] = (m[e.played] ?? 0) + 1;
      await putMeta("played", p);
    }
  },
  played: async () => (await getMeta<Played>("played")) ?? {},
};

/** The list's settings: the favourite chapters (by id), only those shown,
 *  the favourite books (by name and colour), only those shown, and which
 *  colour's books. */
export interface Prefs {
  favourites: number[];
  favouritesOnly: boolean;
  favouriteBooks: string[];
  favouriteBooksOnly: boolean;
  color: "white" | "black" | "both";
}
export const DEFAULT_PREFS: Prefs = { favourites: [], favouritesOnly: false, favouriteBooks: [], favouriteBooksOnly: false, color: "both" };

/** The cards replaced by these — the server's, after a sync. In one
 *  transaction: the drill never sees half of them. */
export function replaceCards(cards: Record<string, Card>): Promise<void> {
  return db().then((d) => new Promise<void>((resolve, reject) => {
    const tx = d.transaction(CARDS, "readwrite");
    const s = tx.objectStore(CARDS);
    s.clear();
    for (const [k, c] of Object.entries(cards)) s.put(c, k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

/** Other things kept by name, beside the list's settings: the server's
 *  address and token, what the last sync brought, the answers not yet sent. */
export const getMeta = <T,>(key: string) => run<T | undefined>(PREFS, "readonly", (s) => s.get(key)).then((v) => v ?? null);
export const putMeta = (key: string, value: unknown): Promise<void> => value === null
  ? run(PREFS, "readwrite", (s) => s.delete(key)).then(() => undefined)
  : run(PREFS, "readwrite", (s) => s.put(value, key)).then(() => undefined);

export const loadPrefs = (): Promise<Prefs> =>
  run<Partial<Prefs> | undefined>(PREFS, "readonly", (s) => s.get("list")).then((p) => ({ ...DEFAULT_PREFS, ...(p ?? {}) }));
export const savePrefs = (p: Prefs) => run(PREFS, "readwrite", (s) => s.put(p, "list")).then(() => undefined);

/** Ask the browser to keep the data — without it Safari may clear a site's
 *  storage after a while unused. Granted for an app on the home screen. */
export function keepData(): void {
  void navigator.storage?.persist?.().catch(() => {});
}
