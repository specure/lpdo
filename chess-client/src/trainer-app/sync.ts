// The phone trainer's sync with one's LPDO server (#327), reached over
// Tailscale (an https://….ts.net address, which Tailscale Serve forwards to
// the server) with the server's access token. Offline-first: the drill goes
// on without the server, its answers kept here, and a sync — when the
// trainer opens, after a drill, or by hand — sends them, takes the merged
// cards back, and brings the active books' chapters as they now are (built
// into practice packages here, as the desktop builds them). The cards this
// phone kept before it synced go to the server once; a card the server
// already has history for keeps it. Chapters added by QR code or file stay
// as they are; those the sync brought go when they leave the active
// repertoire.

import { buildPackage, type PositionStat } from "../trainer/buildPackage";
import { parsePgnTree } from "../lib/parsePgnTree";
import { serializeMovetext } from "../lib/serializeMovetext";
import { promoteInGame } from "../trainer/promote";
import { applyEvent, applySettings, currentSettings, setSettingsSink, type Card, type DrillEvent, type DrillSettings, type Played } from "../trainer/drill";
import type { Eval, LpdoChapter, Side } from "../trainer/format";
import type { OtherMove } from "../trainer/DrillView";
import { changedSince, LOG_DAYS, localDay, mergeEntries, type LogEntry } from "../trainer/studyLog";
import { cardStore, deleteChapterById, getMeta, listChapters, putMeta, replaceCards, saveChapter } from "./db";

/** The server: its address and access token. */
export interface Link { url: string; token: string }

/** What the last sync brought, kept for the drill offline. */
export interface SyncState {
  /** The phone's cards from before the first sync: sent. */
  imported: boolean;
  /** When the last sync was done (ISO), and what it did. */
  at: string | null;
  summary: string | null;
  /** The chapters the sync brought — `updated|analysed` as they were then. */
  chapters: Record<number, string>;
  /** The active books: their learning chapter, for the review. */
  books: { id: number; name: string; color: Side; learning_chapter_id: number | null }[];
  /** The active books' chapters left out of the active repertoire (not on
   *  the phone to drill): listed, to be taken in — each with its package
   *  (`stamp`: `updated|analysed` as it was built), for its moves' count. */
  off: { id: number; name: string; ord: number; book: string; color: Side; stamp?: string; pkg?: LpdoChapter }[];
  /** Where one's books disagree, for the drill. */
  conflicts: { position: string; moves: OtherMove[] }[];
  /** The settings changed here while the server was not reached. */
  settingsDirty: boolean;
  /** The study log sent up to here: its sessions answered in until then (ms). */
  logSent: number;
}

const EMPTY: SyncState = { imported: false, at: null, summary: null, chapters: {}, books: [], off: [], conflicts: [], settingsDirty: false, logSent: 0 };

export const loadLink = () => getMeta<Link>("server");
export const saveLink = (l: Link | null) => putMeta("server", l);
export const loadSyncState = async (): Promise<SyncState> => ({ ...EMPTY, ...((await getMeta<Partial<SyncState>>("sync")) ?? {}) });
const saveSyncState = (s: SyncState) => putMeta("sync", s);
const loadPending = async () => (await getMeta<DrillEvent[]>("pending")) ?? [];
const savePending = (es: DrillEvent[]) => putMeta("pending", es);

/** The address as typed, made a URL: https:// added, no trailing slash. */
export function normalizeUrl(raw: string): string {
  const t = raw.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
}

export async function call<T>(link: Link, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${link.url}${path}`, {
    method: init?.method ?? "GET",
    headers: { "x-lpdo-token": link.token, ...(init?.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401) throw new Error("The server refused the access token.");
  if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

/** Whether the server answers, and takes the token. */
export async function testLink(link: Link): Promise<void> {
  try {
    const res = await fetch(`${link.url}/status`);
    if (!res.ok) throw new Error();
  } catch {
    throw new Error("The server does not answer at this address. Is Tailscale on, and the address right?");
  }
  await call(link, "/drill/settings");
}

/** The phone's drill store: the cards here, each answer also kept to be
 *  sent at the next sync (when the phone is linked to a server). */
export const syncingCardStore = {
  all: () => cardStore.all(),
  played: () => cardStore.played!(),
  record: async (e: DrillEvent) => {
    await cardStore.record(e);
    if (await loadLink()) await savePending([...(await loadPending()), e]);
  },
};

/** A change of the drill's settings on the phone: sent to the server, or
 *  kept to be sent at the next sync. */
export function shareSettingsFromPhone(): void {
  setSettingsSink((s) => {
    void (async () => {
      const link = await loadLink();
      if (!link) return;
      const state = await loadSyncState();
      try { await call(link, "/drill/settings", { method: "PUT", body: s }); await saveSyncState({ ...state, settingsDirty: false }); }
      catch { await saveSyncState({ ...state, settingsDirty: true }); }
    })();
  });
}

interface ServerChapter { id: number; name: string; ord: number; active: boolean; model: boolean; updated_at: string | null; analysed_at: string | null }
interface ServerBook { id: number; name: string; color: Side; author: string | null; active: boolean; learning_chapter_id?: number | null; chapters: ServerChapter[] }

/** One sync: answers sent, cards taken back, settings, chapters, books and
 *  their disagreements. Returns what it did, in words. */
export async function sync(link: Link, onStep?: (what: string) => void): Promise<string> {
  const state = await loadSyncState();
  onStep?.("Reaching the server…");
  // 1. The cards from before, once.
  if (!state.imported) {
    const cards: Record<string, Card> = await cardStore.all();
    if (Object.keys(cards).length) await call(link, "/drill/import", { method: "POST", body: { cards, device: "phone" } });
    state.imported = true;
    await saveSyncState(state);
  }
  // 2. The answers since the last sync.
  const pending = await loadPending();
  if (pending.length) {
    onStep?.(`Sending ${pending.length} ${pending.length === 1 ? "answer" : "answers"}…`);
    await call(link, "/drill/reviews", { method: "POST", body: { events: pending.map((e) => ({ ...e, device: "phone" })) } });
    // Only those sent: an answer given meanwhile waits for the next sync.
    const left = (await loadPending()).filter((e) => !pending.some((p) => p.id === e.id));
    await savePending(left);
  }
  // 2b. The study log: kept on the server for good — this phone's sessions
  // sent, and the server's last 30 days taken in (a phone cleared gets its
  // log back). A server without it (older): the log stays on the phone.
  try {
    const now = Date.now();
    const mine = changedSince(state.logSent);
    if (mine.length) await call(link, "/drill/log", { method: "POST", body: { entries: mine } });
    state.logSent = now;
    const since = localDay(now - (LOG_DAYS - 1) * 24 * 60 * 60 * 1000);
    mergeEntries(await call<LogEntry[]>(link, `/drill/log?since=${since}`));
    await saveSyncState(state);
  } catch (e) {
    if (!(e instanceof Error && / 404 /.test(e.message))) throw e;
  }
  // 3. The settings: this phone's change first, then the server's.
  if (state.settingsDirty) {
    await call(link, "/drill/settings", { method: "PUT", body: currentSettings() });
    state.settingsDirty = false;
  }
  applySettings(await call<DrillSettings>(link, "/drill/settings"));
  // 4. The cards, merged on the server; and the moves played at misses, on
  // every device (an older server: this phone's own kept).
  await replaceCardsKeepingPending(await call<Record<string, Card>>(link, "/drill/cards"));
  try { await putMeta("played", await call<Played>(link, "/drill/played")); } catch { /* an older server */ }
  // 5. The active books' chapters, those changed fetched again.
  onStep?.("Looking for changed chapters…");
  const books = (await call<ServerBook[]>(link, "/repertoire")).filter((b) => b.active);
  const wanted = books.flatMap((b) => b.chapters.filter((c) => c.active && !c.model).map((c) => ({ b, c })));
  const held = new Map((await listChapters()).map((c) => [c.chapter.id, c]));
  const stampOf = (c: ServerChapter) => `${c.updated_at ?? ""}|${c.analysed_at ?? ""}`;
  /** A chapter as a practice package, built here from the server's. */
  const fetchPackage = async (b: ServerBook, c: ServerChapter): Promise<LpdoChapter> => {
    const [detail, stats] = await Promise.all([
      call<{ pgn: string }>(link, `/repertoire/chapters/${c.id}`),
      call<{ positions: PositionStat[] }>(link, `/repertoire/chapters/${c.id}/stats`),
    ]);
    return buildPackage({
      chapter: { id: c.id, name: c.name, updated_at: c.updated_at, pgn: detail.pgn, ord: c.ord },
      book: { name: b.name, author: b.author, color: b.color },
      stats: stats.positions,
    });
  };
  let fetched = 0;
  for (const { b, c } of wanted) {
    const stamp = stampOf(c);
    if (held.has(c.id) && state.chapters[c.id] === stamp) continue;
    onStep?.(`Fetching “${c.name}” (${fetched + 1})…`);
    const pkg = await fetchPackage(b, c);
    await saveChapter(pkg);
    state.chapters[c.id] = stamp;
    fetched++;
  }
  // Chapters the sync brought that are no longer active: gone. Those sent by QR code or file stay.
  const ids = new Set(wanted.map((w) => w.c.id));
  let removed = 0;
  for (const id of Object.keys(state.chapters).map(Number)) {
    if (ids.has(id)) continue;
    await deleteChapterById(id);
    delete state.chapters[id];
    removed++;
  }
  // 6. The books' learning chapters, and where they disagree.
  state.books = books.map((b) => ({ id: b.id, name: b.name, color: b.color, learning_chapter_id: b.learning_chapter_id ?? null }));
  // The chapters left out: kept for their count, fetched again when changed.
  const offBefore = new Map((state.off ?? []).map((o) => [o.id, o]));
  const off: SyncState["off"] = [];
  for (const b of books) {
    for (const c of b.chapters.filter((x) => !x.active && !x.model)) {
      const stamp = stampOf(c);
      const was = offBefore.get(c.id);
      let pkg = was?.stamp === stamp ? was.pkg : undefined;
      if (!pkg) {
        onStep?.(`Counting “${c.name}”…`);
        pkg = await fetchPackage(b, c).catch(() => undefined);
      }
      off.push({ id: c.id, name: c.name, ord: c.ord, book: b.name, color: b.color, stamp: pkg ? stamp : undefined, pkg });
    }
  }
  state.off = off;
  state.conflicts = (await call<{ position: string; moves: OtherMove[] }[]>(link, "/drill/conflicts").catch(() => []))
    .map((c) => ({ position: c.position, moves: c.moves }));
  state.at = new Date().toISOString();
  const parts = [
    pending.length ? `${pending.length} ${pending.length === 1 ? "answer" : "answers"} sent` : null,
    fetched ? `${fetched} ${fetched === 1 ? "chapter" : "chapters"} updated` : null,
    removed ? `${removed} removed` : null,
  ].filter(Boolean);
  state.summary = parts.length ? parts.join(" · ") : "up to date";
  await saveSyncState(state);
  return state.summary;

  /** The server's cards, with this phone's answers not yet sent replayed on
   *  top — none is lost if one was given while the sync ran. */
  async function replaceCardsKeepingPending(server: Record<string, Card>) {
    const left = await loadPending();
    for (const e of [...left].sort((a, b) => a.at - b.at)) server[e.card] = applyEvent(server[e.card], e.kind, e.at);
    await replaceCards(server);
  }
}

/** One's move made the main one at its position, in the chapter on the
 *  server: the chapter read as it is there now, the move promoted in it,
 *  saved. The next sync brings the chapter as the server now has it. */
/** A position evaluated by the server's Stockfish, as the ends of the lines
 *  are (the repertoire's depth), and kept there: the evaluation, from White's
 *  side, as a package has it. */
export async function evaluateOnServer(link: Link, fen: string): Promise<{ eval: Eval; depth: number; name: string }> {
  let res: Response;
  try {
    res = await fetch(`${link.url}/repertoire/evaluate`, {
      method: "POST",
      headers: { "x-lpdo-token": link.token, "content-type": "application/json" },
      body: JSON.stringify({ fen }),
    });
  } catch {
    throw new Error("The server does not answer — is Tailscale on?");
  }
  if (res.status === 401) throw new Error("The server refused the access token.");
  if (res.status === 404 || res.status === 405) throw new Error("The server does not offer this yet — update LPDO on the computer.");
  if (!res.ok) throw new Error((await res.text().catch(() => "")).slice(0, 200) || `The server: ${res.status}`);
  const r = await res.json() as { cp?: number; mate?: number; depth: number; engine: string };
  return { eval: r.mate != null ? { mate: r.mate } : { cp: r.cp ?? 0 }, depth: r.depth, name: r.engine };
}

export async function promoteOnServer(link: Link, chapterId: number, sans: string[]): Promise<void> {
  const detail = await call<{ pgn: string }>(link, `/repertoire/chapters/${chapterId}`);
  const game = parsePgnTree(detail.pgn);
  const done = promoteInGame(game, sans);
  if (done === "missing") throw new Error("The chapter on the server no longer has this line — sync, and try again.");
  if (done === "already") return;
  await call(link, `/repertoire/chapters/${chapterId}/moves`, { method: "PUT", body: { moves: serializeMovetext(game) } });
}

/** A chapter taken into the active repertoire, or left out of it — on the
 *  server, for the computer too; the next sync brings it to the phone, or
 *  takes it off. */
export async function setChapterActive(link: Link, chapterId: number, active: boolean): Promise<void> {
  await call(link, `/repertoire/chapters/${chapterId}`, { method: "PUT", body: { active } });
}

/** The disagreements, as the drill takes them. */
export const conflictMap = (s: SyncState) => new Map(s.conflicts.map((c) => [c.position, c.moves]));
