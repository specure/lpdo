// The phone trainer (#327): the chapters sent to this phone, and the drill
// on one. A static web app — on the home screen it works offline; the
// chapters and the cards stay in the phone's storage. See
// docs/design/opening-repertoire.md, "Taking chapters to the phone".

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasComments, validate, type LpdoChapter, type PNode, type Side } from "../trainer/format";
import StudyLogView from "../trainer/StudyLogView";
import { startSession, studiedToday } from "../trainer/studyLog";
import { promoteInPackage } from "../trainer/promote";
import { bookReview, chapterReview, type ChapterReview } from "../trainer/bookReview";
import { buildDrill, cardCounts, drillCoverage, drillCut, type Card } from "../trainer/drill";
import DrillView from "../trainer/DrillView";
import StudyRun, { type StudyChapter } from "../trainer/StudyRun";
import DrillSettings from "../trainer/DrillSettings";
import ScanView from "./ScanView";
import ServerView from "./ServerView";
import DifficultRun, { type DifficultBook } from "../trainer/DifficultRun";
import { disablePush, loadPush, sendWatch, setBadge, type WatchBook } from "./push";
import { cardStore, DEFAULT_PREFS, deleteChapter, keepData, listChapters, loadPrefs, saveChapter, savePrefs, type Prefs } from "./db";
import { setChapterActive, conflictMap, evaluateOnServer, loadLink, promoteOnServer, loadSyncState, saveLink, shareSettingsFromPhone, sync, syncingCardStore, type Link, type SyncState } from "./sync";

const syncedAt = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

const sentOn = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

/** A book's chapters in the book's order, whenever each was sent; a chapter
 *  from a package without its place (made before it was sent) after those
 *  with one, by name — "2…" before "10…". */
function inBook(a: LpdoChapter, b: LpdoChapter): number {
  const x = a.chapter.ord, y = b.chapter.ord;
  if (x != null && y != null && x !== y) return x - y;
  if ((x == null) !== (y == null)) return x == null ? 1 : -1;
  return a.name.localeCompare(b.name, undefined, { numeric: true });
}

/** The chapters by book (and colour), as sorted: White's books, then
 *  Black's, alphabetically; each one's chapters in its order. */
function byBook(chapters: LpdoChapter[]) {
  const groups = new Map<string, { book: string; color: LpdoChapter["book"]["color"]; chapters: LpdoChapter[] }>();
  for (const c of chapters) {
    const key = `${c.book.name}\u0000${c.book.color}`;
    if (!groups.has(key)) groups.set(key, { book: c.book.name, color: c.book.color, chapters: [] });
    groups.get(key)!.chapters.push(c);
  }
  return [...groups.values()];
}

const bookKey = (book: string, color: string) => `${book}\u0000${color}`;
const FAVOURITES = "\u0000favourites";
const asColor = (color: string) => (color === "white" ? "White" : "Black");

/** On an iPhone, not opened from the home screen: its storage may be cleared. */
const notInstalled = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator as Navigator & { standalone?: boolean }).standalone
  && !window.matchMedia("(display-mode: standalone)").matches;

export default function TrainerApp() {
  const [chapters, setChapters] = useState<LpdoChapter[] | null>(null);
  const [cards, setCards] = useState<Record<string, Card>>({});
  const [drilling, setDrilling] = useState<LpdoChapter | null>(null);
  // A chapter's drill: logged (studyLog), a session a drill.
  const drillLog = useMemo(() => drilling && startSession({ kind: "drill", book: drilling.book.name, color: drilling.book.color, chapter: drilling.name, chapterId: drilling.chapter.id }), [drilling]);
  const [logOpen, setLogOpen] = useState(false);
  // The daily review of a book: its steps.
  const [studying, setStudying] = useState<{ book: string; color: Side; chapters: StudyChapter[]; outside: number } | null>(null);
  // The Difficult drill: a book's difficult moves, or those of the books shown.
  const [difficult, setDifficult] = useState<{ title: string; books: DifficultBook[] } | null>(null);
  // The server: linked or not, the last sync, a sync going on (its step).
  const [link, setLink] = useState<Link | null>(null);
  const [syncState, setSyncState] = useState<SyncState | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [serverOpen, setServerOpen] = useState(false);
  // The review reminder (push.ts): on or not.
  const [pushOn, setPushOn] = useState(false);
  // The book open in the list (its key; FAVOURITES for the favourites), or
  // none: the books.
  const [openBook, setOpenBook] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const changePrefs = (patch: Partial<Prefs>) => setPrefs((p) => {
    if (!p) return p;
    const next = { ...p, ...patch };
    void savePrefs(next);
    return next;
  });
  const toggleFavourite = (id: number) => changePrefs({
    favourites: prefs?.favourites.includes(id) ? prefs.favourites.filter((f) => f !== id) : [...(prefs?.favourites ?? []), id],
  });
  const toggleFavouriteBook = (key: string) => changePrefs({
    favouriteBooks: prefs?.favouriteBooks.includes(key) ? prefs.favouriteBooks.filter((f) => f !== key) : [...(prefs?.favouriteBooks ?? []), key],
  });
  const file = useRef<HTMLInputElement>(null);

  const load = async () => {
    const [cs, cards] = await Promise.all([listChapters(), cardStore.all()]);
    // White's books first, then Black's; each colour's alphabetically.
    cs.sort((a, b) => Number(a.book.color === "black") - Number(b.book.color === "black") || a.book.name.localeCompare(b.book.name) || inBook(a, b));
    setChapters(cs);
    setCards(cards);
    // Kept before the positions were: kept again with them, once.
    for (const c of cs) if (c.tree.length && !c.tree[0].before) void saveChapter(c).catch(() => {});
  };
  /** A sync with the server, when linked: answers out, cards and chapters in. */
  const runSync = async (l: Link | null = link) => {
    if (!l || syncing) return;
    setSyncing("Syncing…");
    try {
      const summary = await sync(l, setSyncing);
      setNote({ text: `Synced — ${summary}` });
    } catch (e) {
      setNote({ text: `Not synced: ${e instanceof Error ? e.message : String(e)}`, error: true });
    } finally {
      setSyncing(null);
      setSyncState(await loadSyncState());
      await load();
    }
  };

  useEffect(() => {
    keepData();
    shareSettingsFromPhone();
    void load().catch((e) => setNote({ text: String(e), error: true }));
    void loadPush().then((p) => setPushOn(!!p)).catch(() => {});
    void loadPrefs().then(setPrefs).catch(() => setPrefs(DEFAULT_PREFS));
    void (async () => {
      const l = await loadLink();
      setLink(l);
      setSyncState(await loadSyncState());
      // On opening: brought up to date, when linked.
      if (l) await runSync(l);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** A chapter received: saved — over the one held, if it was sent before. */
  const add = useCallback(async (pkg: LpdoChapter) => {
    const had = (await listChapters()).some((c) => c.chapter.id === pkg.chapter.id);
    await saveChapter(pkg);
    await load();
    setNote({ text: `${had ? "Updated" : "Added"} “${pkg.name}”` });
  }, []);

  const [scanning, setScanning] = useState(false);
  // Stable, so the scan's camera is not started again on every render.
  const scanned = useCallback((pkg: LpdoChapter) => {
    setScanning(false);
    void add(pkg).catch((e) => setNote({ text: String(e), error: true }));
  }, [add]);
  const stopScan = useCallback(() => setScanning(false), []);

  async function addFile(f: File) {
    try {
      const pkg = JSON.parse(await f.text()) as LpdoChapter;
      const problem = validate(pkg);
      if (problem) throw new Error(`${f.name}: ${problem}`);
      await add(pkg);
    } catch (e) {
      setNote({ text: e instanceof SyntaxError ? `${f.name} is not a chapter file` : String(e instanceof Error ? e.message : e), error: true });
    }
  }

  // The open book's chapters being managed — ticked in or out — rather than
  // drilled; left when the book is (the ticks not yet applied dropped).
  const [managing, setManaging] = useState(false);
  // The ticks changed while managing (chapter id → ticked), sent to the
  // server only on Done, then one sync.
  const [ticks, setTicks] = useState<Map<number, boolean>>(new Map());
  const [applying, setApplying] = useState(false);
  useEffect(() => { setManaging(false); setTicks(new Map()); }, [openBook]);
  /** A tick changed: only here, until Done. Back as it was: no change. */
  function tick(id: number, was: boolean, on: boolean) {
    setTicks((t) => {
      const next = new Map(t);
      if (on === was) next.delete(id); else next.set(id, on);
      return next;
    });
  }
  /** Done: the ticks changed sent to the server, then one sync. */
  async function applyTicks() {
    if (!link || applying || syncing) return;
    if (!ticks.size) { setManaging(false); return; }
    setApplying(true);
    let failed = 0;
    let why = "";
    for (const [id, on] of ticks) {
      try {
        await setChapterActive(link, id, on);
      } catch (e) {
        failed++;
        why = e instanceof Error ? e.message : String(e);
      }
    }
    setTicks(new Map());
    setManaging(false);
    setApplying(false);
    await runSync();
    if (failed) setNote({ text: `${failed} of ${ticks.size} chapters not changed: ${why}`, error: true });
  }

  async function remove(c: LpdoChapter) {
    if (!window.confirm(`Remove “${c.name}” from this phone? What you have learnt is kept, should you add it again.`)) return;
    await deleteChapter(c);
    await load();
  }

  // Bumped when the settings are changed here: the figures counted again.
  const [, setSettingsRev] = useState(0);
  const coverage = drillCoverage();
  const cut = drillCut();
  const conflicts = useMemo(() => (syncState ? conflictMap(syncState) : undefined), [syncState]);
  // Each chapter's figures, worked out once per load (not on every render —
  // a sync renders at each step): its drill's moves due, new and in all, and
  // its part in the review (on the same lines).
  const figures = useMemo(() => {
    const out = new Map<number, { n: ReturnType<typeof cardCounts>; review: ChapterReview }>();
    const now = Date.now();
    for (const c of chapters ?? []) {
      out.set(c.chapter.id, { n: cardCounts(buildDrill(c, coverage, cut), cards, now), review: chapterReview(c, cards, now, coverage, cut) });
    }
    return out;
  }, [chapters, cards, coverage, cut]);
  // Each book's study: its moves due today (each card once, on the drill's
  // lines) and new, those due only on lines left out, and its chapters.
  const studies = useMemo(() => {
    const out = new Map<string, { total: number; due: number; fresh: number; outside: number; chapters: StudyChapter[] }>();
    if (!chapters) return out;
    for (const { book, color, chapters: cs } of byBook(chapters)) {
      const parts = cs.flatMap((c) => figures.get(c.chapter.id)?.review ?? []);
      const rows = parts.map((r) => ({ id: r.id, name: r.name, due: r.due, fresh: r.fresh }));
      const { total, due, fresh, outside } = bookReview(parts);
      out.set(`${book}\u0000${color}`, { total, due, fresh, outside, chapters: rows });
    }
    return out;
  }, [chapters, figures]);
  // The review reminder: the books the list shows (its colour, ★ Favourites
  // only), each with the moves the drill asks there — told to the server,
  // which counts those due. And the app's badge, while the app is open: the
  // moves due in the books at the threshold or over.
  const watched = useMemo(() => {
    if (!chapters || !prefs) return null;
    const favs = new Set(prefs.favouriteBooks);
    return byBook(chapters)
      .filter((b) => prefs.color === "both" || b.color === prefs.color)
      .filter((b) => !prefs.favouriteBooksOnly || favs.has(bookKey(b.book, b.color)))
      .map((b): WatchBook & { due: number } => {
        const keys = new Set<string>();
        for (const c of b.chapters) for (const k of figures.get(c.chapter.id)?.review.keys ?? []) keys.add(k);
        return { name: b.book, color: b.color, cards: [...keys].sort(), due: studies.get(bookKey(b.book, b.color))?.due ?? 0 };
      });
  }, [chapters, prefs, figures, studies]);
  const watchJson = useMemo(() => watched && JSON.stringify(watched.map(({ name, color, cards }) => ({ name, color, cards }))), [watched]);
  useEffect(() => {
    if (!pushOn || !link || !watchJson) return;
    const t = setTimeout(() => { void sendWatch(link, JSON.parse(watchJson) as WatchBook[]).catch(() => {}); }, 1500);
    return () => clearTimeout(t);
  }, [pushOn, link, watchJson]);
  useEffect(() => {
    if (!pushOn || !watched) return;
    void setBadge(watched.filter((b) => b.due >= 45).reduce((s, b) => s + b.due, 0));
  }, [pushOn, watched]);
  // Each book's difficult moves on the drill's lines, each card once.
  const hardBy = useMemo(() => {
    const out = new Map<string, number>();
    if (!chapters) return out;
    for (const { book, color, chapters: cs } of byBook(chapters)) {
      const keys = new Set(cs.flatMap((c) => [...(figures.get(c.chapter.id)?.review.keys ?? [])]));
      out.set(bookKey(book, color), [...keys].filter((k) => cards?.[k]?.hard).length);
    }
    return out;
  }, [chapters, figures, cards]);
  // The moves of the chapters left out, on the drill's lines as for the others.
  const offTotals = useMemo(() => {
    const out = new Map<number, number>();
    for (const o of syncState?.off ?? []) if (o.pkg) out.set(o.id, new Set(buildDrill(o.pkg, coverage, cut).cardOf.values()).size);
    return out;
  }, [syncState, coverage, cut]);
  const store = link ? syncingCardStore : cardStore;
  /** One's move made the main one, in a chapter the sync brought: on the
   *  server, then in the package here (kept, for the drill offline). */
  const fromServer = (c: LpdoChapter) => c.chapter.id in (syncState?.chapters ?? {});
  const promote = link
    ? async (c: LpdoChapter, path: PNode[]) => {
        if (!fromServer(c)) throw new Error("This chapter came by QR code or file: change it on the computer.");
        await promoteOnServer(link, c.chapter.id, path.map((n) => n.san));
        promoteInPackage(c, path);
        await saveChapter(c);
      }
    : undefined;
  /** A position evaluated by the server's Stockfish: put on its move in the
   *  chapter here, and kept — there offline from now on. */
  const evaluate = link
    ? async (c: LpdoChapter, node: PNode, fen: string) => {
        node.engine = await evaluateOnServer(link, fen);
        await saveChapter(c);
      }
    : undefined;
  const backToList = () => { setDrilling(null); setStudying(null); setDifficult(null); void load(); void runSync(); };

  if (scanning) return <ScanView onDone={scanned} onCancel={stopScan} />;
  if (logOpen) {
    return (
      <div className="h-[100dvh] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] bg-surface">
        <StudyLogView onClose={() => setLogOpen(false)} difficult={Object.values(cards ?? {}).filter((c) => c.hard).length} />
      </div>
    );
  }
  if (serverOpen) {
    return <ServerView link={link} onClose={() => setServerOpen(false)} pushOn={pushOn} onPush={setPushOn}
      onSave={(l) => {
        void saveLink(l); setLink(l); setServerOpen(false);
        if (l) void runSync(l);
        else { setNote({ text: "Unlinked from the server" }); if (pushOn) { void disablePush(link); setPushOn(false); } }
      }} />;
  }

  const screen = "h-[100dvh] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] bg-surface";
  if (drilling) {
    return (
      <div className={screen}>
        <DrillView chapter={drilling} store={store} conflicts={conflicts} onClose={backToList} log={drillLog ?? undefined}
          onEvaluate={evaluate && ((node, fen) => evaluate(drilling, node, fen))}
          onPromote={promote && fromServer(drilling) ? (path) => promote(drilling, path) : undefined} />
      </div>
    );
  }
  if (difficult) {
    const byId = new Map((chapters ?? []).map((c) => [c.chapter.id, c]));
    return (
      <div className={screen}>
        <DifficultRun title={difficult.title} books={difficult.books} store={store} conflicts={conflicts} onClose={backToList} onPromote={promote} onEvaluate={evaluate}
          load={async (id) => { const c = byId.get(id); if (!c) throw new Error("That chapter is no longer on this phone."); return c; }} />
      </div>
    );
  }
  if (studying) {
    const byId = new Map((chapters ?? []).map((c) => [c.chapter.id, c]));
    return (
      <div className={screen}>
        <StudyRun book={studying.book} color={studying.color} chapters={studying.chapters} outside={studying.outside} store={store} conflicts={conflicts} onClose={backToList} onPromote={promote} onEvaluate={evaluate}
          load={async (id) => { const c = byId.get(id); if (!c) throw new Error("That chapter is no longer on this phone."); return c; }} />
      </div>
    );
  }
  const favourites = new Set(prefs?.favourites ?? []);
  // The books as the setting shows them: one colour's, or both.
  // and of those, only the favourite books, where so chosen.
  const favouriteBooks = new Set(prefs?.favouriteBooks ?? []);
  const favouriteBooksOnly = !!prefs?.favouriteBooksOnly;
  const coloured = byBook((chapters ?? []).filter((c) => !prefs || prefs.color === "both" || c.book.color === prefs.color));
  const books = favouriteBooksOnly ? coloured.filter((b) => favouriteBooks.has(bookKey(b.book, b.color))) : coloured;
  const favouriteChapters = (chapters ?? []).filter((c) => favourites.has(c.chapter.id));
  // A book's chapters: only the favourites, where so chosen (not while they
  // are being managed — every chapter is ticked in or out there).
  const favouritesOnly = !!prefs?.favouritesOnly;
  const shownFavouritesOnly = favouritesOnly && !managing;
  const open = openBook === FAVOURITES
    ? (favouriteChapters.length ? { title: "★ Favourites", color: null, chapters: favouriteChapters } : null)
    : (() => {
        const b = byBook(chapters ?? []).find((g) => bookKey(g.book, g.color) === openBook);
        return b ? { title: b.book, color: b.color, chapters: b.chapters } : null;
      })();
  const chip = "h-8 px-3 rounded-full text-label-md";
  /** Books as the Difficult drill takes them. */
  const difficultBooks = (bs: { book: string; color: string; chapters: LpdoChapter[] }[]): DifficultBook[] =>
    bs.map((b) => ({ book: b.book, color: b.color as Side, chapters: b.chapters.map((c) => ({ id: c.chapter.id, name: c.name })) }));
  /** The book's Difficult button: its difficult moves (none: not shown). */
  const difficultButton = (book: string, color: string, cs: LpdoChapter[]) => {
    const n = hardBy.get(bookKey(book, color)) ?? 0;
    if (!n) return null;
    return (
      <button onClick={(e) => { e.stopPropagation(); setDifficult({ title: book, books: difficultBooks([{ book, color, chapters: cs }]) }); }}
        aria-label={`Difficult moves: ${n}`}
        className={`shrink-0 ${chip} border border-outline/60 text-on-surface-variant`}>
        Difficult · {n}
      </button>
    );
  };
  /** The book's Study button: its moves due today / new ones to learn. */
  const studyButton = (book: string, color: string) => {
    const r = studies.get(bookKey(book, color));
    if (!r) return null;
    return (
      <button onClick={(e) => { e.stopPropagation(); setStudying({ book, color: color as Side, chapters: r.chapters, outside: r.outside }); }}
        aria-label={`Study: ${r.due} due, ${r.fresh} new`}
        className={`shrink-0 ${chip} ${r.due > 0 || r.fresh > 0 ? "bg-secondary-container text-on-secondary-container" : "text-primary"}`}>
        Study{r.due > 0 || r.fresh > 0 ? ` · ${r.due}/${r.fresh}` : ""}
      </button>
    );
  };
  const chapterRow = (c: LpdoChapter, withBook: boolean) => {
    const n = figures.get(c.chapter.id)?.n ?? { total: 0, due: 0, fresh: 0 };
    const managed = managing && !!link && fromServer(c);
    return (
      <li key={c.chapter.id} className="flex items-center gap-2">
        <button onClick={() => (managed ? tick(c.chapter.id, true, !(ticks.get(c.chapter.id) ?? true)) : managing ? undefined : setDrilling(c))} className="flex-1 min-w-0 text-left px-2 py-2.5 active:bg-on-surface/8 rounded-md">
          <div className="text-body-lg truncate">{c.name}</div>
          {withBook && <div className="text-label-sm text-on-surface-variant truncate">{c.book.name} · as {asColor(c.book.color)}</div>}
          <div className="text-label-md mt-0.5 truncate">
            {n.due + n.fresh > 0
              ? <><span className="text-primary">{n.due} due</span> · {n.fresh} new · {n.total} moves</>
              : <span className="text-success">all {n.total} known</span>}
          </div>
          <div className="text-label-sm text-on-surface-variant truncate">
            sent {sentOn(c.sent)} · {hasComments(c) ? "with comments" : "no comments"}
          </div>
        </button>
        {managed ? activeBox(c.chapter.id, c.name, true) : !managing && (<>
          <button onClick={() => toggleFavourite(c.chapter.id)} aria-pressed={favourites.has(c.chapter.id)}
            aria-label={favourites.has(c.chapter.id) ? `Remove ${c.name} from the favourites` : `Make ${c.name} a favourite`}
            className={`shrink-0 w-10 h-10 rounded-full text-title-md active:bg-on-surface/8 ${favourites.has(c.chapter.id) ? "text-warning" : "text-on-surface-variant"}`}>
            {favourites.has(c.chapter.id) ? "★" : "☆"}
          </button>
          {/* A chapter sent by QR code or file: taken off here. (One the
              sync brought is left out in Manage chapters.) */}
          {!(link && fromServer(c)) && (
            <button onClick={() => void remove(c)} aria-label={`Remove ${c.name}`}
              className="shrink-0 w-10 h-10 rounded-full text-on-surface-variant active:bg-on-surface/8">✕</button>
          )}
        </>)}
      </li>
    );
  };
  /** In the active repertoire (and so on this phone), or left out: ticked
   *  or not — changed on the server on Done. `was`: as it is there now. */
  const activeBox = (id: number, name: string, was: boolean) => {
    const on = ticks.get(id) ?? was;
    return (
      <label className="shrink-0 w-10 h-10 flex items-center justify-center" title={on ? "Untick to remove it from this phone" : "Tick to sync it to this phone"}>
        <input type="checkbox" checked={on} disabled={applying || !!syncing}
          onChange={(e) => tick(id, was, e.target.checked)}
          aria-label={on ? `Untick ${name}: remove it from this phone` : `Tick ${name}: sync it to this phone`} className="w-5 h-5 accent-primary" />
      </label>
    );
  };
  /** A chapter of the book left out of the active repertoire: not on this
   *  phone, listed to be taken in. */
  const offRow = (o: SyncState["off"][number]) => (
    <li key={`off-${o.id}`} className="flex items-center gap-2">
      <button onClick={() => tick(o.id, false, !(ticks.get(o.id) ?? false))} className="flex-1 min-w-0 text-left px-2 py-2.5 text-on-surface-variant active:bg-on-surface/8 rounded-md">
        <div className="text-body-lg truncate">{o.name}</div>
        {offTotals.has(o.id) && <div className="text-label-md mt-0.5 truncate">{offTotals.get(o.id)} moves</div>}
      </button>
      {activeBox(o.id, o.name, false)}
    </li>
  );
  return (
    <div className="min-h-[100dvh] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] bg-surface text-on-surface flex flex-col">
      <header className="px-4 py-3 flex items-center gap-3 border-b border-outline/40">
        <img src="./icon-192.png" alt="" className="w-8 h-8 rounded-md" />
        <h1 className="text-title-md flex-1">LPDO Trainer</h1>
        <button onClick={() => setServerOpen(true)} aria-label="Your LPDO server"
          className={`h-9 px-3 rounded-full text-label-lg ${link ? "text-primary" : "text-on-surface-variant"}`}>Server</button>
        <button onClick={() => file.current?.click()}
          className="h-9 px-4 rounded-full bg-secondary-container text-on-secondary-container text-label-lg">File</button>
        <button onClick={() => { setNote(null); setScanning(true); }}
          className="h-9 px-4 rounded-full bg-primary text-on-primary text-label-lg">Scan</button>
        <input ref={file} type="file" accept=".json,application/json" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addFile(f); }} />
      </header>

      {notInstalled() && (
        <div className="mx-4 mt-3 p-3 rounded-md bg-secondary-container text-on-secondary-container text-body-sm">
          Add this page to your Home Screen (Share → Add to Home Screen) and open it from there: it then works offline and
          keeps your chapters and what you have learnt.
        </div>
      )}
      {/* Linked to the server: the last sync, or the one going on. */}
      {link && (
        <div className="mx-4 mt-3 flex items-center gap-2 text-body-sm text-on-surface-variant">
          <span className="flex-1 min-w-0 truncate">
            {syncing ?? (syncState?.at ? `Synced ${syncedAt(syncState.at)} · ${syncState.summary ?? ""}` : "Not synced yet")}
          </span>
          <button onClick={() => void runSync()} disabled={!!syncing}
            className="h-8 px-3 rounded-full text-label-md text-primary disabled:opacity-50">Sync</button>
        </div>
      )}
      {note && (
        <div className={`mx-4 mt-3 text-body-sm ${note.error ? "text-error" : "text-success"}`}>{note.text}</div>
      )}

      {/* The drill's settings: the books' and chapters' figures follow them. */}
      {!!chapters?.length && <DrillSettings className="mx-4 mt-3" onChange={() => setSettingsRev((n) => n + 1)} />}

      <main className="flex-1 px-2 py-2">
        {chapters === null ? (
          <p className="p-4 text-body-md text-on-surface-variant">Loading…</p>
        ) : chapters.length === 0 ? (
          <div className="p-4 space-y-2 text-body-md text-on-surface-variant">
            <p>No chapters on this phone yet.</p>
            <p>Link it to your LPDO server with <b>Server</b>, and your active books' chapters come by themselves.</p>
            <p>In LPDO on your computer, choose <b>Send to phone…</b> in a chapter's menu on the Repertoire page and tap
              <b> Scan</b> here, the camera on the code.</p>
            <p>Or <b>Save for phone…</b> there, get the file onto this phone, and open it here with <b>File</b>.</p>
          </div>
        ) : open ? (<>
          {/* A book: its chapters. */}
          <div className="px-1 pb-1 flex items-center gap-1 border-b border-outline/40">
            <button onClick={() => setOpenBook(null)} aria-label="Back to the books"
              className="shrink-0 h-10 px-2 rounded-full text-title-md text-primary active:bg-on-surface/8">‹</button>
            <h2 className="flex-1 min-w-0 truncate">
              <span className="text-title-sm font-semibold">{open.title}</span>
              {open.color && <span className="text-label-md text-on-surface-variant"> · as {asColor(open.color)}</span>}
              {open.color && studies.get(bookKey(open.title, open.color)) && (
                <span className="text-label-md text-on-surface-variant"> · {studies.get(bookKey(open.title, open.color))!.total} moves</span>
              )}
            </h2>
            {!managing && open.color && difficultButton(open.title, open.color, open.chapters)}
            {!managing && open.color && studyButton(open.title, open.color)}
          </div>
          {/* Only the favourites shown, or every chapter; the book's chapters
              ticked in or out — those on this phone, and those left out:
              Manage chapters, and Done, in the one place. */}
          {open.color && (
            <div className="px-2 py-1 flex items-center gap-2 border-b border-outline/40">
              {managing ? (
                <span className="flex-1 min-w-0 truncate text-label-md text-on-surface-variant">
                  {applying ? "Changing the chapters on the server…"
                    : ticks.size ? `${ticks.size} ${ticks.size === 1 ? "change" : "changes"} — sent on Done`
                    : "Tick the chapters to have on this phone"}
                </span>
              ) : (
                <span className="flex-1 min-w-0">
                  <button onClick={() => changePrefs({ favouritesOnly: !favouritesOnly })} aria-pressed={favouritesOnly}
                    className={`${chip} ${favouritesOnly ? "bg-secondary-container text-on-secondary-container" : "border border-outline/60 text-on-surface-variant"}`}>
                    <span className={favouritesOnly ? "text-warning" : ""}>★</span> Favourites only
                  </button>
                </span>
              )}
              {link && (managing
                ? (<>
                    {ticks.size > 0 && !applying && (
                      <button onClick={() => { setTicks(new Map()); setManaging(false); }} className={`shrink-0 ${chip} text-primary active:bg-primary/8`}>Cancel</button>
                    )}
                    <button onClick={() => void applyTicks()} disabled={applying || !!syncing} className={`shrink-0 ${chip} bg-primary text-on-primary disabled:opacity-50`}>Done</button>
                  </>)
                : <button onClick={() => setManaging(true)} className={`shrink-0 ${chip} text-primary active:bg-primary/8`}>Manage chapters</button>)}
            </div>
          )}
          <ul className="divide-y divide-outline/30">
            {(() => {
              // The book's chapters left out, among the others in the book's order.
              const off = managing && open.color && link ? (syncState?.off ?? []).filter((o) => o.book === open.title && o.color === open.color) : [];
              const rows = [
                ...open.chapters.filter((c) => !shownFavouritesOnly || favourites.has(c.chapter.id))
                  .map((c) => ({ ord: c.chapter.ord ?? Infinity, row: () => chapterRow(c, !open.color) })),
                ...off.map((o) => ({ ord: o.ord, row: () => offRow(o) })),
              ];
              return (off.length ? rows.sort((a, b) => a.ord - b.ord) : rows).map((r) => r.row());
            })()}
          </ul>
          {shownFavouritesOnly && !open.chapters.some((c) => favourites.has(c.chapter.id)) && (
            <p className="p-4 text-body-md text-on-surface-variant">
              No favourites in this book yet. Turn ★ Favourites only off, and tap ☆ on the chapters you want here.
            </p>
          )}
        </>) : (<>
          {/* The books: one colour's or both. */}
          {prefs && (
            <div className="px-2 pb-2 flex items-center gap-2">
              <div className="inline-flex rounded-full border border-outline/40 overflow-hidden" role="group" aria-label="Repertoire">
                {(["white", "both", "black"] as const).map((c) => (
                  <button key={c} onClick={() => changePrefs({ color: c })}
                    className={`h-8 px-3 text-label-md ${prefs.color === c ? "bg-secondary-container text-on-secondary-container" : "text-on-surface-variant"}`}>
                    {c === "white" ? "White" : c === "black" ? "Black" : "Both"}
                  </button>
                ))}
              </div>
              <button onClick={() => changePrefs({ favouriteBooksOnly: !favouriteBooksOnly })} aria-pressed={favouriteBooksOnly}
                className={`${chip} ${favouriteBooksOnly ? "bg-secondary-container text-on-secondary-container" : "border border-outline/60 text-on-surface-variant"}`}>
                <span className={favouriteBooksOnly ? "text-warning" : ""}>★</span> Favourites only
              </button>
              <span className="flex-1" />
              {/* What was studied, today and the last 30 days. */}
              <button onClick={() => setLogOpen(true)} className={`${chip} text-primary active:bg-primary/8`}>Log</button>
            </div>
          )}
          <ul className="divide-y divide-outline/30">
            {favouriteChapters.length > 0 && (
              <li>
                <button onClick={() => setOpenBook(FAVOURITES)} className="w-full text-left px-2 py-3 active:bg-on-surface/8 rounded-md flex items-center gap-2">
                  <span className="flex-1 min-w-0">
                    <span className="block text-body-lg"><span className="text-warning">★</span> Favourites</span>
                    <span className="block text-label-md text-on-surface-variant">
                      {favouriteChapters.length} {favouriteChapters.length === 1 ? "chapter" : "chapters"}, of every book
                    </span>
                  </span>
                </button>
              </li>
            )}
            {(() => {
              // The difficult moves of the books shown, each once.
              const n = new Set(books.flatMap((b) => b.chapters.flatMap((c) => [...(figures.get(c.chapter.id)?.review.keys ?? [])].filter((k) => cards?.[k]?.hard)))).size;
              return n > 0 ? (
                <li>
                  <button onClick={() => setDifficult({ title: "", books: difficultBooks(books) })} className="w-full text-left px-2 py-3 active:bg-on-surface/8 rounded-md flex items-center gap-2">
                    <span className="flex-1 min-w-0">
                      <span className="block text-body-lg">Difficult moves</span>
                      <span className="block text-label-md text-on-surface-variant">
                        {n} in the books shown — missed twice after learning; practise them now
                      </span>
                    </span>
                  </button>
                </li>
              ) : null;
            })()}
            {books.map(({ book, color, chapters: cs }) => {
              // The book's moves, each once however many chapters have it;
              // what is due and new shows on the Study button.
              const r = studies.get(bookKey(book, color));
              const known = !r || r.due + r.fresh === 0;
              return (
                <li key={bookKey(book, color)} className="flex items-center gap-2 pr-2">
                  <button onClick={() => setOpenBook(bookKey(book, color))} className="flex-1 min-w-0 text-left px-2 py-3 active:bg-on-surface/8 rounded-md">
                    <div className="text-body-lg truncate">
                      <span className="font-semibold">{book}</span>
                      <span className="text-label-md text-on-surface-variant"> · as {asColor(color)}</span>
                    </div>
                    <div className="text-label-md mt-0.5 truncate text-on-surface-variant">
                      {cs.length} {cs.length === 1 ? "chapter" : "chapters"}
                      {(() => { const off = link ? (syncState?.off ?? []).filter((o) => o.book === book && o.color === color).length : 0; return off ? <> ({off} left out)</> : null; })()}
                      {r && <> · {r.total} {r.total === 1 ? "move" : "moves"}</>}
                      {(hardBy.get(bookKey(book, color)) ?? 0) > 0 && <> · <span className="text-tertiary">{hardBy.get(bookKey(book, color))} difficult</span></>}
                      {known && <> · <span className="text-success">all known</span></>}
                    </div>
                    {(() => {
                      const d = studiedToday(book, color);
                      return d.rounds + d.reviewed + d.fresh > 0 ? (
                        <div className="text-label-sm text-on-surface-variant truncate">
                          Studied today: {d.rounds ? `${d.rounds} ${d.rounds === 1 ? "round" : "rounds"}` : "a round begun"}
                        </div>
                      ) : null;
                    })()}
                  </button>
                  {studyButton(book, color)}
                  {(() => {
                    const k = bookKey(book, color);
                    const fav = favouriteBooks.has(k);
                    return (
                      <button onClick={() => toggleFavouriteBook(k)} aria-pressed={fav}
                        aria-label={fav ? `Remove ${book} from the favourites` : `Make ${book} a favourite`}
                        className={`shrink-0 w-10 h-10 -mr-1 rounded-full text-title-md active:bg-on-surface/8 ${fav ? "text-warning" : "text-on-surface-variant"}`}>
                        {fav ? "★" : "☆"}
                      </button>
                    );
                  })()}
                </li>
              );
            })}
          </ul>
          {books.length === 0 && (favouriteBooksOnly && coloured.length > 0 ? (
            <p className="p-4 text-body-md text-on-surface-variant">
              No favourite books{prefs?.color === "both" ? "" : ` for ${prefs?.color === "white" ? "White" : "Black"}`} yet. Turn ★ Favourites only off, and tap ☆ on the books you want here.
            </p>
          ) : (
            <p className="p-4 text-body-md text-on-surface-variant">No books for {prefs?.color === "white" ? "White" : "Black"} on this phone.</p>
          ))}
        </>)}
      </main>
      <footer className="px-4 py-3 text-label-sm text-on-surface-variant">
        {link ? (pushOn
          ? "Synced with your own LPDO server, over Tailscale; the review reminder comes through Apple's push service, encrypted."
          : "Synced with your own LPDO server, over Tailscale — nothing goes anywhere else.") : "Everything stays on this phone — no account, nothing sent anywhere."}
        <span className="block mt-1 opacity-70">Build {typeof __TRAINER_BUILD__ === "string" ? __TRAINER_BUILD__ : "dev"}</span>
      </footer>
    </div>
  );
}
