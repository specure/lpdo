// The Repertoire page (#327): the books in a panel on the left, the selected
// book's chapters in a panel beside it — each folding away to a strip, as the
// Players page keeps its players — and the chapter being studied on the
// right, with the Analysis page's own layout (board, moves, Reference /
// Games / Lines, engines) but no rail of open games. Switching chapters, or
// books, stays on this page.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { GameSummary, Job } from "../types";
import {
  addChapters, bookPgnPath, chapterPgnPath, createBook, deleteBook, deleteChapter, getChapter, listRepertoire,
  saveChapterMoves, updateBook, updateChapter, documentOf, analyseChapters, getBookGames, scorePct, importBooks, importBooksZip, restoreBooks, deleteChapters, orderChapters,
  type BookGames, type Score, type BookColor, type BookWithChapters, type ChapterSummary, type GameResult, GAME_RESULTS,
} from "../lib/repertoire";
import { saveTextFile } from "../lib/exportPgn";
import { useJobProgress } from "../hooks/useJobProgress";
import { currentMyPlayer } from "./MyStatsWidget";
import { buildPlayback } from "../lib/useGamePgn";
import { apiUrl, JOB_SETTLED_EVENT } from "../api";
import AnalysisPage, { type AnalysisTab } from "./AnalysisPage";
import PrintDialog, { gameFromPgn, type ExportableGame } from "./games/PrintDialog";
import type { MenuEntry } from "./games/GameMoreMenu";
import Flyout, { PinButton } from "./Flyout";
import MergeChaptersDialog from "./repertoire/MergeChaptersDialog";
import DrillDialog from "./repertoire/DrillDialog";
import StudyDialog from "./repertoire/StudyDialog";
import ConflictsDialog from "./repertoire/ConflictsDialog";
import { forgetPackages, narrowBook } from "../lib/bookReviewDesk";
import { outsideNote } from "../trainer/bookReview";
import { getDrillConflicts, getDrillToday, putSettings, serverCardStore, type BookToday, type Conflict, type DrillToday } from "../lib/drillServer";
import { dayStart, drillCoverage, drillCut } from "../trainer/drill";
import SendToPhoneDialog from "./repertoire/SendToPhoneDialog";
import DrillSettings from "../trainer/DrillSettings";
import { chapterPackage } from "../lib/practicePackage";
import RenameChaptersDialog from "./repertoire/RenameChaptersDialog";
import { mergeChapters, resolveMerge, type MergeChoices } from "../lib/mergeChapters";
import { parsePgnTree } from "../lib/parsePgnTree";
import { serializeMovetext } from "../lib/serializeMovetext";
import { stripFens } from "../lib/stripFens";
import type { CursorPath } from "../lib/moveTreeNav";
import { cursorForGame } from "../lib/repertoireLines";
import { positionKey } from "../trainer/buildPackage";

interface Props {
  /** Open games (a related game from the Games tab) in the Analysis page. */
  onOpenGame: (games: GameSummary[]) => Promise<number>;
  /** A chapter to open, at a position (Analysis, a game's Repertoire tab);
   *  `onOpened` once it is. */
  open?: RepertoireOpen | null;
  onOpened?: () => void;
}

/** A chapter asked for from elsewhere, and where to put its board: the
 *  position's key (`positionKey`), in the variation a game's `moves` (SAN,
 *  from the start) took. */
export interface RepertoireOpen { chapterId: number; key: string; moves: string[]; seq: number }

const field = "h-8 px-2 rounded-sm bg-surface-container border border-outline/40 text-body-sm text-on-surface";
const tonal = "h-7 px-3 inline-flex items-center rounded-full bg-secondary-container text-on-secondary-container text-label-md hover:brightness-110 disabled:opacity-50 transition-all duration-short3 ease-standard whitespace-nowrap";
const plain = "h-7 px-2 inline-flex items-center rounded-full text-label-md text-on-surface-variant hover:bg-on-surface/8 disabled:opacity-40 transition-colors duration-short3 ease-standard whitespace-nowrap";
const nav = "w-6 h-6 inline-flex items-center justify-center rounded-full text-on-surface-variant hover:bg-on-surface/8 disabled:opacity-30 text-[10px]";
// ▲ ▼ in a row being arranged: as tall as the row's line of text, so the
// rows keep their spacing while they are moved; the buttons overhang it.
const moveNav = `${nav} -my-1`;
const box = "h-full overflow-hidden flex flex-col bg-surface-container-low border border-outline/40 rounded-md";
const CHAPTER_KEY = "repertoireChapter";
// The book shown, and whether its "whole book" line is picked: as left.
const BOOK_KEY = "repertoireBook";
const BOOK_PICKED_KEY = "repertoireBookPicked";
function stored(key: string): number | null {
  try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
}
function store(key: string, v: string | null) {
  try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* not kept */ }
}
const BOOKS_FOLDED_KEY = "repertoireBooksCollapsed";
const CHAPTERS_FOLDED_KEY = "repertoireChaptersCollapsed";

/** Where the board was in each chapter — the position, the cursor in the
 *  moves, which way up — so leaving the page (or the chapter) and coming
 *  back finds it there. The 50 chapters looked at last. */
const VIEWS_KEY = "repertoireChapterViews";
type ChapterView = { fen: string | null; cursor: CursorPath | null; flipped: boolean };

function readViews(): Record<string, ChapterView> {
  try {
    const v = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch { return {}; }
}

function saveView(chapterId: number, view: ChapterView) {
  try {
    const all = readViews();
    delete all[chapterId];
    all[chapterId] = view;
    const ids = Object.keys(all);
    for (const id of ids.slice(0, Math.max(0, ids.length - 50))) delete all[id];
    localStorage.setItem(VIEWS_KEY, JSON.stringify(all));
  } catch { /* storage full or off: the view is simply not kept */ }
}

/** A cursor read back from storage, if it is one — the moves may have been
 *  edited since; the board copes with a path that no longer fits. */
function validCursor(raw: unknown): CursorPath | null {
  if (!raw || typeof raw !== "object") return null;
  const { steps, index } = raw as Partial<CursorPath>;
  if (!Array.isArray(steps) || typeof index !== "number" || !Number.isFinite(index)) return null;
  if (!steps.every((s) => s && typeof s.node === "number" && typeof s.varIdx === "number")) return null;
  return { steps, index };
}

/** An Analysis tab for a chapter, fetched afresh — the board where it was
 *  left in this chapter. */
async function loadTab(chapterId: number): Promise<AnalysisTab> {
  const c = await getChapter(chapterId);
  const view = readViews()[chapterId];
  const game: GameSummary = {
    id: -c.id, white: c.name, black: c.book.name, white_elo: null, black_elo: null,
    // A model game's result — a chapter has none.
    event: c.book.name, date: null, result: c.model ? c.result : null, eco: null, move_count: null, opening_line: null,
  };
  return {
    key: `c${c.id}`, game,
    loaded: { id: -c.id, white: c.name, black: c.book.name, result: c.model ? c.result : null, date: null, event: c.book.name, pgn: c.pgn, gameUrl: null, ...buildPlayback(c.pgn) },
    fen: typeof view?.fen === "string" ? view.fen : null,
    cursor: validCursor(view?.cursor),
    flipped: typeof view?.flipped === "boolean" ? view.flipped : c.book.color === "black",
    document: documentOf(c),
  };
}

function useFolded(key: string): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => localStorage.getItem(key) === "1");
  useEffect(() => { localStorage.setItem(key, v ? "1" : "0"); }, [key, v]);
  return [v, setV];
}

/** A course link, opened outside the app (a bare "chessable.com/…" too). */
function openLink(url: string) {
  const full = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
  openUrl(full).catch(() => window.open(full, "_blank", "noopener"));
}

export default function RepertoirePage({ onOpenGame, open, onOpened }: Props) {
  const [books, setBooks] = useState<BookWithChapters[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [booksFolded, setBooksFolded] = useFolded(BOOKS_FOLDED_KEY);
  const [chaptersFolded, setChaptersFolded] = useFolded(CHAPTERS_FOLDED_KEY);
  // The folded books, out for a moment over the chapters (the strip that
  // opened them, while open). A book is picked rarely and the chapters all the
  // time, so the books spend their life folded and come out to pick from.
  const [booksOut, setBooksOut] = useState<HTMLElement | null>(null);
  // The chapter on the board, as an Analysis tab of one.
  const [tab, setTab] = useState<AnalysisTab | null>(null);
  // The strip is drawn anew when the board's view comes or goes, and gone
  // when the books unfold: a flyout anchored to the old one would float loose.
  const boardShown = tab != null;
  useEffect(() => { setBooksOut(null); }, [boardShown, booksFolded]);
  // A position asked for in a chapter (see `open` below), and a load of the
  // chapter afresh to take it.
  const pendingCursor = useRef<{ chapterId: number; cursor: CursorPath } | null>(null);
  const [openLoad, setOpenLoad] = useState(0);
  const [chapterId, setChapterId] = useState<number | null>(() => stored(CHAPTER_KEY));
  const [selectedBook, setSelectedBook] = useState<number | null>(() => stored(BOOK_KEY));
  // "Your games": the book's line picked instead of a chapter — My games then
  // lists the whole book's games (the chapter stays on the board).
  const [bookPicked, setBookPicked] = useState(() => selectedBook != null && stored(BOOK_PICKED_KEY) === 1);
  // Bumped when the chapter on the board was changed here, outside the
  // editor (FENs removed, chapters merged into it): the board reads it again.
  const [docReload, setDocReload] = useState(0);
  // Another book shown: its line not picked. Not when the page comes back
  // with the book it was left at.
  const shownBook = useRef(selectedBook);
  useEffect(() => {
    if (shownBook.current === selectedBook) return;
    if (shownBook.current != null) setBookPicked(false);
    shownBook.current = selectedBook;
  }, [selectedBook]);
  useEffect(() => { store(BOOK_KEY, selectedBook == null ? null : String(selectedBook)); }, [selectedBook]);
  useEffect(() => { store(BOOK_PICKED_KEY, bookPicked ? "1" : null); }, [bookPicked]);
  // Chapters being merged: the lines already merged, the conflicts to choose.
  // The chapter being drilled; the one being sent to the phone.
  const [drilling, setDrilling] = useState<number | null>(null);
  // The daily review (#327): the book being reviewed; what is due by book and
  // chapter, and where one's books disagree — read again when the books
  // change or a drill closes.
  const [reviewing, setReviewing] = useState<number | null>(null);
  // Its Difficult drill instead of the study.
  const [difficultMode, setDifficultMode] = useState(false);
  const [drillToday, setDrillToday] = useState<DrillToday | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [showConflicts, setShowConflicts] = useState(false);
  const [drillReload, setDrillReload] = useState(0);
  // Bumped when the drill's settings are changed above the chapters: shown
  // at once; once the server has them, the book's figures counted again on
  // its new lines (the count reads the server's settings: not before).
  const [, setSettingsShown] = useState(0);
  const [settingsRev, setSettingsRev] = useState(0);
  useEffect(() => {
    let gone = false;
    // A server without the drill's routes: no counts, the rest as before.
    getDrillToday(dayStart()).then((t) => { if (!gone) setDrillToday(t); }, () => { if (!gone) setDrillToday(null); });
    getDrillConflicts().then((c) => { if (!gone) setConflicts(c); }, () => { if (!gone) setConflicts([]); });
    return () => { gone = true; };
  }, [books, drillReload]);
  const [sending, setSending] = useState<{ id: number; filename: string } | null>(null);
  const [merging, setMerging] = useState<{
    target: ChapterSummary; others: ChapterSummary[]; labels: string[]; result: ReturnType<typeof mergeChapters>;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const b = await listRepertoire();
      setBooks(b);
      setError(null);
      return b;
    } catch (e) { setError(String(e)); return null; }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // The book shown follows the chapter on the board — when another chapter
  // is chosen, not on every reading of the books: a save while another book
  // is shown (its details being edited) must not switch back to the
  // chapter's. When the books first come, the book the page was left at.
  const followed = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (!books) return;
    const owner = chapterId != null ? books.find((b) => b.chapters.some((c) => c.id === chapterId)) : undefined;
    if (followed.current === undefined && selectedBook != null && books.some((b) => b.id === selectedBook)) followed.current = chapterId;
    if (owner && followed.current !== chapterId) { followed.current = chapterId; setSelectedBook(owner.id); }
    else if (selectedBook == null || !books.some((b) => b.id === selectedBook)) setSelectedBook(owner?.id ?? books[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [books, chapterId]);

  // The chapter on the board: loaded when chosen, kept while its names
  // change (the tab's document carries them), dropped when it is gone.
  useEffect(() => {
    if (chapterId == null) { setTab(null); return; }
    localStorage.setItem(CHAPTER_KEY, String(chapterId));
    let gone = false;
    loadTab(chapterId)
      .then((t) => {
        if (gone) return;
        setError((e) => (e?.startsWith("Could not load the chapter") ? null : e));
        // A position asked for (a game's Repertoire tab) outranks the one
        // the chapter was left at.
        const asked = pendingCursor.current;
        if (asked?.chapterId === chapterId) {
          pendingCursor.current = null;
          setTab({ ...t, fen: null, cursor: asked.cursor });
          return;
        }
        setTab((prev) => (prev?.key === t.key ? { ...t, fen: prev.fen, cursor: prev.cursor, flipped: prev.flipped } : t));
      })
      .catch((e) => {
        if (gone) return;
        // Not read — the server busy or restarting: kept, and tried again
        // shortly. Dropped only once the books say it is gone (below).
        setError(`Could not load the chapter: ${String(e instanceof Error ? e.message : e)}`);
        retry = setTimeout(() => setOpenLoad((n) => n + 1), 3000);
      });
    let retry: ReturnType<typeof setTimeout> | undefined;
    return () => { gone = true; clearTimeout(retry); };
  }, [chapterId, openLoad]);
  // The chapter on the board deleted (elsewhere, or before the page came
  // back): dropped.
  useEffect(() => {
    if (books && chapterId != null && !books.some((b) => b.chapters.some((c) => c.id === chapterId))) dropChapter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [books, chapterId]);
  // A rename, or a move to another book, reaches the tab's names.
  useEffect(() => {
    if (!tab || !books) return;
    const owner = books.find((b) => b.chapters.some((c) => c.id === tab.document?.id));
    const c = owner?.chapters.find((x) => x.id === tab.document?.id);
    if (!owner || !c || !tab.document) return;
    if (c.name !== tab.document.chapterName || owner.name !== tab.document.bookName || owner.color !== tab.document.color || c.analysed_at !== (tab.document.analysedAt ?? null)) {
      setTab({ ...tab, game: { ...tab.game, white: c.name, black: owner.name, event: owner.name }, document: { ...tab.document, chapterName: c.name, bookName: owner.name, color: owner.color, analysedAt: c.analysed_at } });
    }
  }, [books, tab]);

  // A chapter asked for (a game's Repertoire tab in Analysis): its board put
  // where the game left it — the chapter loaded afresh with that cursor,
  // even the one on the board (whose board would report its own position
  // over it). Not through the stored views: a write there may fail, and is
  // let fail.
  // Also asked from this page: a position where one's books disagree.
  const [openHere, setOpenHere] = useState<RepertoireOpen | null>(null);
  // The last of the outside's asks done: not done again once this page's is.
  const openDone = useRef<number | null>(null);
  useEffect(() => {
    const outside = open && open.seq !== openDone.current ? open : null;
    const o = openHere ?? outside;
    if (!o) return;
    let gone = false;
    void (async () => {
      let bookId: number | null = null;
      try {
        const c = await getChapter(o.chapterId);
        bookId = c.book.id;
        const at = cursorForGame(parsePgnTree(c.pgn), o.moves, o.key, positionKey);
        if (gone) return;
        if (at) {
          pendingCursor.current = { chapterId: o.chapterId, cursor: at };
          setTab(null);
          setOpenLoad((n) => n + 1);
        }
      } catch { /* gone: the chapter as it is */ }
      if (gone) return;
      setChapterId(o.chapterId);
      if (bookId != null) setSelectedBook(bookId);
      setBookPicked(false);
      if (o === openHere) setOpenHere(null);
      else { openDone.current = o.seq; onOpened?.(); }
    })();
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.seq, openHere?.seq]);

  /** Run a change, then read everything again. */
  async function run(f: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try { await f(); await load(); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  const onTabState = useCallback((key: string, patch: { fen?: string; cursor?: CursorPath; flipped?: boolean }) => {
    setTab((t) => (t && t.key === key ? { ...t, ...patch } : t));
  }, []);
  // Keep where the board is in the chapter, for coming back to it.
  useEffect(() => {
    if (tab?.document) saveView(tab.document.id, { fen: tab.fen, cursor: tab.cursor, flipped: tab.flipped });
  }, [tab?.document?.id, tab?.fen, tab?.cursor, tab?.flipped]);
  function dropChapter() { setChapterId(null); localStorage.removeItem(CHAPTER_KEY); }

  const book = books?.find((b) => b.id === selectedBook) ?? null;

  // The open book's figures for today narrowed to the drill's lines (as its
  // review asks them): the server counts every main line. Until they are
  // ready, the book's Review shows no counts.
  const [narrowed, setNarrowed] = useState<{ id: number; today: BookToday; total: number; fresh: number; outside: number } | null>(null);
  useEffect(() => forgetPackages(), [books, drillReload]);
  useEffect(() => {
    const all = drillToday?.books.find((b) => b.book_id === book?.id);
    if (!all) { setNarrowed(null); return; }
    let gone = false;
    void (async () => {
      try {
        const r = await narrowBook(all, await serverCardStore().all());
        if (!gone) setNarrowed({ id: all.book_id, today: r.book, total: r.total, fresh: r.fresh, outside: r.outside });
      } catch { if (!gone) setNarrowed(null); }
    })();
    return () => { gone = true; };
  }, [drillToday, book?.id, settingsRev]);
  const bookToday = (id: number): BookToday | null => {
    if (narrowed?.id === id) return narrowed.today;
    const all = drillToday?.books.find((b) => b.book_id === id);
    return all ? { ...all, due: 0, chapters: all.chapters.map((c) => ({ ...c, due: 0 })) } : null;
  };

  // A new empty chapter goes on the board, its name ready to change. Only
  // once the books are read again: before, the chapter was not among them,
  // and was dropped as gone the moment it was put on the board.
  const addEmpty = async (bookId: number, name: string) => {
    let id: number | null = null;
    await run(async () => { const [c] = await addChapters(bookId, { name }); id = c?.id ?? null; });
    if (id != null) setChapterId(id);
    return id;
  };
  // Books from LPDO's own export (a book, or a backup): made again, each a
  // new book — never added to the one selected.
  const importBookFiles = (items: BookFile[]) => run(async () => {
    let first: number | null = null;
    try {
      for (const [i, it] of items.entries()) {
        setImporting({ i: i + 1, n: items.length, file: it.file ?? null });
        const made = await ("zip" in it ? importBooksZip(it.zip) : importBooks(it.pgn, it.file)).catch((e) => { throw new Error(it.file ? `${it.file}: ${String(e)}` : String(e)); });
        first ??= made[0]?.id ?? null;
      }
    } finally {
      setImporting(null);
    }
    if (first != null) setSelectedBook(first);
  });

  // An import going on: which file of how many — shown above the chapters,
  // so a long one is not taken for nothing happening.
  const [importing, setImporting] = useState<{ i: number; n: number; file: string | null } | null>(null);
  /** Chapters made model games, or model games chapters again. */
  const convert = (ids: number[], model: boolean) => run(async () => {
    for (const id of ids) {
      const c = await updateChapter(id, { model });
      if (c.model !== model) throw new Error("The server does not know model games yet. Update the server (lpdo-server 0.21.42 or later).");
    }
  });
  // Model games — or reference games — being printed, or saved as a PDF:
  // one document, in the list's order, named for the book.
  const [printing, setPrinting] = useState<{ games: ExportableGame[]; primary: "print" | "save"; title: string } | null>(null);
  const printGames = async (ids: number[], primary: "print" | "save", title: string) => {
    if (ids.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const views = readViews();
      const cs = await Promise.all(ids.map((id) => getChapter(id)));
      // Each game's diagrams the way its board stands: as it was left, else
      // from the book's side.
      setPrinting({
        primary, title,
        games: cs.map((c) => gameFromPgn(c.pgn, typeof views[c.id]?.flipped === "boolean" ? views[c.id].flipped : c.book.color === "black")),
      });
    } catch (e) {
      setError(`Could not load the games: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };
  // The games selected in each of the two lists, as the lists report them —
  // what "the N selected" means in the board's More menu.
  const [gamesPicked, setGamesPicked] = useState<{ models: number[]; reference: number[] }>({ models: [], reference: [] });
  const pickGames = useCallback((kind: "models" | "reference", ids: number[]) => {
    setGamesPicked((p) => (p[kind].length === ids.length && p[kind].every((id, i) => id === ids[i]) ? p : { ...p, [kind]: ids }));
  }, []);

  /** `model`: the games are model games of the book. */
  const importPgn = async (bookId: number, items: { pgn: string; file?: string }[], model = false) => {
    // One file at a time, in the order picked: each adds its chapters at the
    // end. A file that fails stops the rest.
    let first: number | null = null;
    await run(async () => { try {
      for (const [i, it] of items.entries()) {
        setImporting({ i: i + 1, n: items.length, file: it.file ?? null });
        const cs = await addChapters(bookId, { ...it, model }).catch((e) => { throw new Error(it.file ? `${it.file}: ${String(e)}` : String(e)); });
        // A server from before model games takes them for chapters, silently.
        if (model && cs.some((c) => c.model !== true)) {
          throw new Error("The server does not know model games yet — they were added as chapters. Update the server (lpdo-server 0.21.42 or later), then select them and use “Make N model games”.");
        }
        first ??= cs[0]?.id ?? null;
      }
    } finally {
      setImporting(null);
    } });
    // The first on the board once the books have it (as a new empty one).
    if (first != null && chapterId == null) setChapterId(first);
  };

  // Analysing chapters for practice (#327): a background job on the server,
  // started only from here; the list is read again when it ends (a cancelled
  // run keeps the chapters it finished).
  const analysis = useJobProgress("repertoire-analyse");
  const analysing = analysis.running || analysis.queued;
  const startAnalysis = (ids: number[]) => {
    if (!ids.length || analysing) return;
    analysis.runJob(() => analyseChapters(ids));
  };
  const wasAnalysing = useRef(false);
  useEffect(() => {
    if (wasAnalysing.current && !analysing) void load();
    wasAnalysing.current = analysing;
  }, [analysing, load]);
  // The server's own analysis, a chapter at a time: each one ended puts its
  // mark in the list.
  useEffect(() => {
    const onSettled = (e: Event) => {
      const job = (e as CustomEvent<Job>).detail;
      if (job.type === "repertoire_analyse" && job.status !== "error") void load();
    };
    window.addEventListener(JOB_SETTLED_EVENT, onSettled);
    return () => window.removeEventListener(JOB_SETTLED_EVENT, onSettled);
  }, [load]);

  // Merge the chapters into the topmost of them: its tree gains the others'
  // lines and comments, then they are deleted.
  // Reading and merging many chapters can take a while before the window
  // opens: until then the page waits under a "Please wait" cover, so nothing
  // else is clicked and the merge isn't started twice.
  const [preparingMerge, setPreparingMerge] = useState(false);
  const startMerge = (ids: number[]) => !preparingMerge && run(async () => {
    const cs = (book?.chapters ?? []).filter((c) => ids.includes(c.id)).sort((a, b) => a.ord - b.ord);
    if (cs.length < 2) return;
    setPreparingMerge(true);
    try { await prepareMerge(cs); } finally { setPreparingMerge(false); }
  });
  const prepareMerge = async (cs: ChapterSummary[]) => {
    const [first, ...rest] = await Promise.all(cs.map((c) => getChapter(c.id)));
    // Names as the list shows them; a repeated one numbered "(2)", "(3)" in
    // list order, so the merge window tells them apart.
    const seen = new Map<string, number>();
    const labels = cs.map((c) => {
      const n = (seen.get(c.name) ?? 0) + 1;
      seen.set(c.name, n);
      return n > 1 ? `${c.name} (${n})` : c.name;
    });
    // The merge itself holds the page: let the cover paint first.
    await new Promise((r) => setTimeout(r, 30));
    const result = mergeChapters({ name: labels[0], pgn: first.pgn }, rest.map((c, i) => ({ name: labels[i + 1], pgn: c.pgn })));
    setMerging({ target: cs[0], others: cs.slice(1), labels, result });
  };
  // How many FENs each chapter's comments hold — nothing changed.
  const countFens = async (ids: number[]): Promise<{ id: number; name: string; n: number }[]> => {
    const out: { id: number; name: string; n: number }[] = [];
    for (const id of ids) {
      const c = await getChapter(id);
      out.push({ id, name: c.name, n: stripFens(parsePgnTree(c.pgn)) });
    }
    return out;
  };

  // FEN strings left in the comments (exports from other tools): removed,
  // the chapters saved; how many were removed — null when it failed (the
  // error shows instead).
  const removeFens = async (ids: number[]): Promise<number | null> => {
    let total = 0;
    let done = false;
    await run(async () => {
      for (const id of ids) {
        const c = await getChapter(id);
        const tree = parsePgnTree(c.pgn);
        const n = stripFens(tree);
        if (n === 0) continue;
        await saveChapterMoves(id, serializeMovetext(tree));
        total += n;
      }
      if (total && chapterId != null && ids.includes(chapterId)) {
        setTab(await loadTab(chapterId));
        setDocReload((v) => v + 1);
      }
      done = true;
    });
    return done ? total : null;
  };

  const finishMerge = (choices: MergeChoices, noteChapters: boolean) => merging && run(async () => {
    const { target, others, result } = merging;
    await saveChapterMoves(target.id, resolveMerge(result, choices, noteChapters));
    // All at once, in one transaction: one request a chapter, each renumbering
    // the rest, made merging 50 chapters take minutes.
    await deleteChapters(others.map((o) => o.id));
    setMerging(null);
    // The merged chapter on the board, read again.
    if (chapterId === target.id) { setTab(await loadTab(target.id)); setDocReload((v) => v + 1); }
    else setChapterId(target.id);
  });

  // The keys go where one is working, as in a file manager: the panel
  // clicked last. ↑ ↓ step through its books or chapters (elsewhere, the
  // board's lines); F2 edits the book, else renames the chapter(s).
  const keysFor = useRef<"books" | "chapters" | "models" | "reference" | "board">("board");
  useEffect(() => {
    // Ahead of the panels' own (capturing) handlers, which then claim it.
    const away = () => { keysFor.current = "board"; };
    window.addEventListener("mousedown", away, true);
    return () => window.removeEventListener("mousedown", away, true);
  }, []);
  const f2Books = useCallback(() => keysFor.current === "books", []);
  const f2Chapters = useCallback(() => keysFor.current === "chapters" || keysFor.current === "board", []);
  const arrowsChapters = useCallback(() => keysFor.current === "chapters", []);
  const f2Models = useCallback(() => keysFor.current === "models" || keysFor.current === "board", []);
  const arrowsModels = useCallback(() => keysFor.current === "models", []);
  const f2Reference = useCallback(() => keysFor.current === "reference" || keysFor.current === "board", []);
  const arrowsReference = useCallback(() => keysFor.current === "reference", []);
  // The books list: in its panel, or out of the strip in a flyout — where a
  // pick closes it, and the pin unfolds the panel for good.
  const booksList = (onFold: () => void, onPin?: () => void) => (
    <div className={box} onMouseDownCapture={() => { keysFor.current = "books"; }}>
      <BooksPanel
        books={books} selected={selectedBook} busy={busy} error={error} f2Here={f2Books}
        onSelect={(id) => { setSelectedBook(id); setBooksOut(null); }} onFold={onFold} onPin={onPin}
        onCreate={(b) => run(async () => { const nb = await createBook(b); setSelectedBook(nb.id); })}
        onUpdate={(id, patch) => run(() => updateBook(id, patch))}
        onImportBooks={importBookFiles}
        onRestore={(file) => run(async () => {
          const made = await restoreBooks(file);
          dropChapter();
          setSelectedBook(made[0]?.id ?? null);
        })}
        onDelete={(b) => run(async () => {
          await deleteBook(b.id);
          if (b.chapters.some((c) => c.id === chapterId)) dropChapter();
          setSelectedBook(null);
        })}
      />
    </div>
  );
  const booksPanel = booksFolded ? (<>
    <Strip label="Books" onOpen={(el) => setBooksOut((v) => (v ? null : el))} />
    {booksOut && (
      <Flyout anchor={booksOut} label="Books" onClose={() => setBooksOut(null)}>
        {booksList(() => setBooksOut(null), () => { setBooksOut(null); setBooksFolded(false); })}
      </Flyout>
    )}
  </>) : booksList(() => setBooksFolded(true));
  const chaptersPanel = chaptersFolded ? <Strip label={book ? book.name : "Chapters"} onOpen={() => setChaptersFolded(false)} /> : (
    <div className={box} onMouseDownCapture={() => { keysFor.current = "chapters"; }}>
      <div className="px-3 py-2 flex items-center gap-2 border-b border-outline/40 shrink-0">
        <span className="flex-1 min-w-0 truncate text-label-md text-on-surface-variant uppercase tracking-wider" title={book?.name}>Chapters</span>
        <button onClick={() => setChaptersFolded(true)} className="h-7 px-2 inline-flex items-center rounded-full text-on-surface-variant hover:bg-on-surface/8 text-body-md" title="Hide the chapters">«</button>
      </div>
      {importing && (
        <div className="px-3 py-2 shrink-0 border-b border-outline/40 flex flex-col gap-1">
          <span className="text-label-sm text-on-surface-variant truncate">
            Importing{importing.file ? ` “${importing.file}”` : " the PGN"}{importing.n > 1 ? ` (${importing.i} of ${importing.n})` : ""}…
          </span>
          <div className="h-1 rounded-full bg-on-surface/10 overflow-hidden">
            <div className="h-full bg-primary transition-all duration-medium2" style={{ width: `${Math.round(((importing.i - 0.5) / importing.n) * 100)}%` }} />
          </div>
        </div>
      )}
      {(analysing || analysis.error || analysis.done) && (
        <div className="px-3 py-2 shrink-0 border-b border-outline/40 flex flex-col gap-1">
          <div className="flex items-center gap-2 text-label-sm text-on-surface-variant">
            <span className="flex-1 min-w-0 truncate">
              {analysis.error ? <span className="text-error">{analysis.error}</span>
                : analysing ? (analysis.queued ? "Analysis waiting for its turn…" : analysis.message || "Analysing…")
                : analysis.doneMessage || "Analysed."}
            </span>
            {analysing
              ? <button onClick={analysis.cancel} className={plain}>Cancel</button>
              : <button onClick={analysis.reset} className={plain} title="Dismiss">×</button>}
          </div>
          {analysing && (
            <div className="h-1 rounded-full bg-on-surface/10 overflow-hidden">
              <div className="h-full bg-primary transition-all duration-medium2" style={{ width: `${analysis.percent}%` }} />
            </div>
          )}
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {book ? (<>
          {/* The drill's settings: the book's figures follow them. */}
          {drillToday && (
            <DrillSettings className="px-3 pt-2"
              onChange={() => { setSettingsShown((n) => n + 1); void putSettings().catch(() => {}).then(() => setSettingsRev((n) => n + 1)); }} />
          )}
          <ChaptersList f2Here={f2Chapters} arrowsHere={arrowsChapters}
            book={{ ...book, chapters: chaptersOf(book) }} busy={busy} current={chapterId}
            drill={{
              today: bookToday(book.id),
              outside: narrowed?.id === book.id ? narrowed.outside : 0,
              fresh: narrowed?.id === book.id ? narrowed.fresh : 0,
              total: narrowed?.id === book.id ? narrowed.total : undefined,
              conflicts: conflicts.filter((c) => c.moves.some((m) => m.sources.some((x) => x.book_id === book.id))).length,
              onReview: () => setReviewing(book.id),
              onDifficult: () => { setDifficultMode(true); setReviewing(book.id); },
              onConflicts: () => setShowConflicts(true),
            }}
            onConvert={(ids) => convert(ids, true)}
            onImportModels={(items) => importPgn(book.id, items, true)}
            onPick={(id) => { setChapterId(id); setBookPicked(false); }}
            bookPicked={bookPicked} onPickBook={setBookPicked}
            onMerge={startMerge}
            onSendToPhone={(id, filename) => setSending({ id, filename })}
            onAnalyse={startAnalysis} analysing={analysing}
            onRemoveFens={removeFens} onCountFens={countFens}
            onRenameMany={(changes) => run(async () => { for (const c of changes) await updateChapter(c.id, { name: c.name }); })}
            onChapter={(id, patch) => run(() => updateChapter(id, patch))}
            onDeleteChapter={(id) => run(async () => { await deleteChapter(id); if (id === chapterId) dropChapter(); })}
            onAddEmpty={(name) => addEmpty(book.id, name)} onImport={(items) => importPgn(book.id, items)}
            onDeleteChapters={(ids) => run(async () => { await deleteChapters(ids); if (chapterId != null && ids.includes(chapterId)) dropChapter(); })}
            onSetOverview={(ids, overview) => run(async () => {
              for (const id of ids) {
                const c = await updateChapter(id, { overview });
                if (c.overview_set === undefined) throw new Error("The server cannot set this yet. Update the server.");
              }
            })}
          />
          {/* The book's games, apart from the repertoire: model games —
              annotated, showing its ideas — and reference games, without
              comments; the same list, twice. */}
          {([["models", modelsOf(book), f2Models, arrowsModels], ["reference", referencesOf(book), f2Reference, arrowsReference]] as const).map(([kind, games, f2, arrows]) => games.length > 0 && (
            <div key={kind} onMouseDownCapture={() => { keysFor.current = kind; }}>
              <ChaptersList kind={kind} f2Here={f2} arrowsHere={arrows}
                book={{ ...book, chapters: [...games] }} busy={busy} current={chapterId}
                onPick={(id) => { setChapterId(id); setBookPicked(false); }}
                bookPicked={false} onPickBook={() => {}}
                onMerge={() => {}} onAnalyse={() => {}} analysing={false}
                onRemoveFens={removeFens} onCountFens={countFens}
                onRenameMany={(changes) => run(async () => { for (const c of changes) await updateChapter(c.id, { name: c.name }); })}
                onChapter={(id, patch) => run(() => updateChapter(id, patch))}
                onDeleteChapter={(id) => run(async () => { await deleteChapter(id); if (id === chapterId) dropChapter(); })}
                onAddEmpty={async () => null} onImport={() => {}}
                onImportModels={(items) => importPgn(book.id, items, true)}
                onConvert={(ids) => convert(ids, false)}
                onOrder={(ids) => run(() => orderChapters(ids))}
                onSetKind={(ids, annotated) => run(async () => {
                  for (const id of ids) {
                    const c = await updateChapter(id, { annotated });
                    if (annotated !== null && c.annotated_set === undefined) throw new Error("The server cannot set this yet. Update the server.");
                  }
                })}
                onDeleteChapters={(ids) => run(async () => { await deleteChapters(ids); if (chapterId != null && ids.includes(chapterId)) dropChapter(); })}
                onPrint={(ids, primary) => void printGames(ids, primary, printTitle(book.name, kind))}
                onPicked={pickGames}
              />
            </div>
          ))}
        </>) : (
          <div className="px-3 py-2 text-label-sm text-on-surface-variant">{books && books.length === 0 ? "Add a book first." : "Choose a book."}</div>
        )}
      </div>
    </div>
  );

  // A model game on the board: its list's games print from the board's More
  // menu too, where the Analysis page prints its open games — those selected
  // in the list, and all of them. (The game itself is the menu's own Print.)
  const printExtras: MenuEntry[] = (() => {
    const onBoard = book?.chapters.find((c) => c.id === chapterId);
    if (!book || !onBoard?.model) return [];
    const kind = onBoard.annotated !== false ? "models" as const : "reference" as const;
    const all = (kind === "models" ? modelsOf(book) : referencesOf(book)).map((c) => c.id);
    if (all.length < 2) return [];
    const some = all.filter((id) => gamesPicked[kind].includes(id));
    const subset = some.length >= 2 && some.length < all.length;
    const many = kind === "models" ? "model games" : "reference games";
    const title = printTitle(book.name, kind);
    return [
      ...(subset ? [
        { label: `Print the ${some.length} selected…`, onClick: () => void printGames(some, "print", title), disabled: busy },
        { label: `Export the ${some.length} selected as PDF…`, onClick: () => void printGames(some, "save", title), disabled: busy },
      ] : []),
      { label: `Print all ${many}…`, onClick: () => void printGames(all, "print", title), separated: subset, disabled: busy },
      { label: `Export all ${many} as PDF…`, onClick: () => void printGames(all, "save", title), disabled: busy },
    ];
  })();

  // Each fold has a layout of its own, which AnalysisPage applies in place —
  // never by remounting it, which would lose an edit of the lines in progress.
  const layoutId = `repertoire-${booksFolded ? "b" : "B"}${chaptersFolded ? "c" : "C"}`;
  return (<>
    {preparingMerge && <PleaseWait text="Merging the chapters…" />}
    {drilling != null && <DrillDialog chapterId={drilling} onClose={() => { setDrilling(null); setDrillReload((n) => n + 1); }} />}
    {reviewing != null && <StudyDialog bookId={reviewing} difficult={difficultMode} onClose={() => { setReviewing(null); setDifficultMode(false); setDrillReload((n) => n + 1); }} />}
    {showConflicts && book && (
      <ConflictsDialog conflicts={conflicts} bookId={book.id} onClose={() => setShowConflicts(false)}
        onOpen={(chapterId, c) => { setShowConflicts(false); setOpenHere({ chapterId, key: c.key, moves: c.path, seq: Date.now() }); }} />
    )}
    {sending && (
      <SendToPhoneDialog chapterId={sending.id} onClose={() => setSending(null)}
        onSaveFile={() => { const s = sending; setSending(null); void saveForPhone(s.id, s.filename).then((n) => n && setError(n.startsWith("Could not") ? n : null)); }} />
    )}
    {printing && (
      <PrintDialog games={printing.games} primary={printing.primary} title={printing.title} flipped={book?.color === "black"} onClose={() => setPrinting(null)} />
    )}
    {merging && (
      <MergeChaptersDialog
        target={merging.labels[0]}
        others={merging.labels.slice(1)}
        added={merging.result.added} carried={merging.result.carried} takenOver={merging.result.takenOver} conflicts={merging.result.conflicts}
        busy={busy} onMerge={finishMerge} onCancel={() => setMerging(null)}
      />
    )}
    <AnalysisPage
      tabs={tab ? [tab] : []}
      activeKey={tab?.key ?? null}
      onActivate={() => {}}
      onClose={dropChapter}
      onCloseMany={() => {}}
      onMove={() => {}}
      capacity={1}
      onOpenGame={onOpenGame}
      onTabState={onTabState}
      onGameMutated={() => void load()}
      myGamesBook={bookPicked && book ? { id: book.id, chapters: chaptersOf(book).map((c) => ({ id: c.id, name: c.name })) } : null}
      onPickChapter={(id, cursor) => {
        // From the whole book's games: where the game left it, the list
        // staying.
        if (cursor) pendingCursor.current = { chapterId: id, cursor };
        setChapterId(id);
      }}
      documentReload={docReload}
      onDrill={setDrilling}
      menuExtras={printExtras}
      leadingPanels={[
        booksFolded ? { id: "books", node: booksPanel, size: "3", strip: true }
          : { id: "books", node: booksPanel, size: "14", min: "9", max: "30", foldedSize: "3", onFold: () => setBooksFolded(true) },
        chaptersFolded ? { id: "chapters", node: chaptersPanel, size: "3", strip: true }
          : { id: "chapters", node: chaptersPanel, size: "16", min: "10", max: "34", foldedSize: "3", onFold: () => setChaptersFolded(true) },
      ]}
      layoutId={layoutId}
      emptyState={books && books.length === 0
        ? "No books yet. A book is one opening course or one topic — \"Najdorf for Black\" — with the colour you play it from; its chapters hold the lines. Add a book on the left."
        : "Choose a chapter on the left to study it here — or add one with the ⋯ above the chapters: empty, from pasted PGN, or from PGN files."}
    />
  </>);
}

// ── The panels ───────────────────────────────────────────────────────────────

/** A folded panel: its name down the strip; a click opens it. */
function Strip({ label, onOpen }: { label: string; onOpen: (strip: HTMLElement) => void }) {
  return (
    <button
      onClick={(e) => onOpen(e.currentTarget)}
      className="h-full w-full flex flex-col items-center gap-2 pt-3 bg-surface-container-low border border-outline/40 rounded-md text-on-surface-variant hover:text-on-surface hover:bg-on-surface/4 transition-colors duration-short3 ease-standard overflow-hidden"
      title={`Show ${label === "Books" ? "the books" : "the chapters"}`}
    >
      <span className="text-body-md">»</span>
      <span className="text-label-sm uppercase tracking-wider truncate max-h-full" style={{ writingMode: "vertical-rl" }}>{label}</span>
    </button>
  );
}

function ColorDot({ color }: { color: BookColor }) {
  return <span className={`inline-block w-3 h-3 rounded-full border border-outline shrink-0 ${color === "white" ? "bg-white" : "bg-black"}`} title={`Played as ${color}`} />;
}

function ColorPick({ value, onChange }: { value: BookColor; onChange: (c: BookColor) => void }) {
  const pill = (on: boolean) => `h-6 px-2 text-label-sm ${on ? "bg-primary text-on-primary" : "bg-surface-container text-on-surface-variant hover:bg-on-surface/8"}`;
  return (
    <span className="inline-flex rounded-full overflow-hidden border border-outline/40">
      <button type="button" className={pill(value === "white")} onClick={() => onChange("white")}>White</button>
      <button type="button" className={pill(value === "black")} onClick={() => onChange("black")}>Black</button>
    </span>
  );
}

type BookPatch = Parameters<typeof updateBook>[1];

/** The chapter's practice package as a file for the phone trainer
 *  (`<book>-<chapter>.lpdo.json`), opened there with Add chapter. */
async function saveForPhone(chapterId: number, filename: string): Promise<string | null> {
  try {
    const pkg = await chapterPackage(chapterId);
    const ok = await saveTextFile(filename.replace(/[^\w.-]+/g, "_") + ".lpdo.json", JSON.stringify(pkg), { name: "LPDO chapter", extensions: ["json"] });
    return ok ? "Saved for the phone: open it in the LPDO Trainer with Add chapter" : null;
  } catch (e) { return `Could not save: ${e instanceof Error ? e.message : String(e)}`; }
}

async function exportPgn(path: string, filename: string): Promise<string | null> {
  try {
    const r = await fetch(apiUrl(path));
    if (!r.ok) throw new Error(`${r.status}`);
    const ok = await saveTextFile(filename.replace(/[^\w.-]+/g, "_") + ".pgn", await r.text());
    return ok ? "Saved as PGN" : null;
  } catch (e) { return `Could not export: ${e instanceof Error ? e.message : String(e)}`; }
}

/** What a document of a book's games is called, in the page header and the
 *  file's name: "Classical English — model games". */
const printTitle = (bookName: string, kind: "models" | "reference") =>
  `${bookName} — ${kind === "models" ? "model games" : "reference games"}`;

type ImportItem = { pgn: string; file?: string };
/** A file picked for the books' Import…: a PGN, or a zip of them (a backup). */
type BookFile = ImportItem | { zip: Blob; file?: string };

/** A book's chapters — its repertoire — and its model games, apart. */
const chaptersOf = (b: BookWithChapters) => b.chapters.filter((c) => !c.model);
/** The games kept apart: all of them, those with comments (model games),
 *  and those without (reference games). */
const gamesOf = (b: BookWithChapters) => b.chapters.filter((c) => c.model);
// (A server from before the split says nothing: model games, then.)
const modelsOf = (b: BookWithChapters) => b.chapters.filter((c) => c.model && c.annotated !== false);
const referencesOf = (b: BookWithChapters) => b.chapters.filter((c) => c.model && c.annotated === false);

function BooksPanel({ books, selected, busy, error, f2Here, onSelect, onFold, onPin, onCreate, onUpdate, onImportBooks, onRestore, onDelete }: {
  books: BookWithChapters[] | null; selected: number | null; busy: boolean; error: string | null;
  /** Whether F2 is the books' (they were clicked last): Edit… the selected one. */
  f2Here: () => boolean;
  onSelect: (id: number) => void; onFold: () => void;
  /** Out of the strip in a flyout: unfold the panel for good. */
  onPin?: () => void;
  onCreate: (b: { name: string; author: string | null; color: BookColor }) => void;
  onUpdate: (id: number, patch: BookPatch) => void;
  /** Books from LPDO's own PGN (a book exported, or a backup). */
  onImportBooks: (items: BookFile[]) => void;
  /** Every book replaced by a backup's (Maintenance → Backup). */
  onRestore: (file: File) => void;
  onDelete: (b: BookWithChapters) => void;
}) {
  const [adding, setAdding] = useState(false);
  // A backup picked to restore from, waiting for the warning to be confirmed.
  const [restoring, setRestoring] = useState<File | null>(null);
  const restoreFileRef = useRef<HTMLInputElement>(null);
  // Putting the books in order: dragged with the mouse (HTML drag and drop
  // does not reach the page in the app's window), ▲ ▼, or ↑ ↓ for the one
  // selected — as the chapters are.
  const [arranging, setArranging] = useState(false);
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (dragged == null) return;
    const drop = () => {
      const to = books?.find((b) => b.id === over);
      if (to && over !== dragged) onUpdate(dragged, { ord: to.ord });
      setDragged(null); setOver(null);
    };
    window.addEventListener("mouseup", drop);
    return () => window.removeEventListener("mouseup", drop);
  }, [dragged, over, books, onUpdate]);
  // ↑ ↓ — the books clicked last — select the book before or after;
  // rearranging, they move the selected one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!arranging && !f2Here()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      // M starts rearranging (the books clicked last); Enter, Esc or M again ends it.
      if (arranging && (e.key === "Escape" || e.key === "Enter" || (e.key === "m" || e.key === "M") && !e.altKey && !e.ctrlKey && !e.metaKey)) { e.preventDefault(); setArranging(false); return; }
      if (!arranging && (e.key === "m" || e.key === "M") && !e.altKey && !e.ctrlKey && !e.metaKey && books && books.length > 1) { e.preventDefault(); setArranging(true); return; }
      if (!books || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.ctrlKey || e.metaKey) return;
      // Not also a step along the board's lines.
      e.preventDefault(); e.stopPropagation();
      const i = books.findIndex((b) => b.id === selected);
      const j = i + (e.key === "ArrowUp" ? -1 : 1);
      if (i < 0 || j < 0 || j >= books.length) return;
      if (arranging) { if (!busy) onUpdate(books[i].id, { ord: books[i].ord + (j - i) }); return; }
      onSelect(books[j].id);
      document.querySelector(`[data-book-id="${books[j].id}"]`)?.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [arranging, busy, books, selected, onUpdate, onSelect, f2Here]);
  const booksFileRef = useRef<HTMLInputElement>(null);
  async function pickBookFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (files.length === 0) return;
    onImportBooks(await Promise.all(files.map(async (f): Promise<BookFile> => /\.zip$/i.test(f.name)
      ? { zip: f, file: f.name }
      : { pgn: await f.text(), file: f.name.replace(/\.[^.]+$/, "") })));
  }
  const [name, setName] = useState("");
  const [author, setAuthor] = useState("");
  const [color, setColor] = useState<BookColor>("white");
  const book = books?.find((b) => b.id === selected) ?? null;
  /** The drop line: above the book when the dragged one goes up, below when down. */
  const dropAt = (id: number, i: number) => {
    if (!arranging || dragged == null || over !== id || over === dragged || !books) return "border-transparent";
    return books.findIndex((x) => x.id === dragged) > i ? "border-t-primary border-b-transparent" : "border-b-primary border-t-transparent";
  };
  return (
    <>
      <div className="px-3 py-2 flex items-center gap-1 border-b border-outline/40 shrink-0">
        <span className="flex-1 text-label-md text-on-surface-variant uppercase tracking-wider">Books</span>
        <Menu right title="Books: a new one, import, restore from a backup" entries={[
          { label: adding ? "Cancel the new book" : "New book…", onClick: () => setAdding((a) => !a), disabled: busy },
          // Books exported from LPDO — one, or a backup of them all — made again
          // as they were, each a new book beside those already here.
          { label: "Import…", onClick: () => booksFileRef.current?.click(), disabled: busy },
          { label: "Restore from backup…", onClick: () => restoreFileRef.current?.click(), disabled: busy, separated: true },
        ]} />
        <input ref={booksFileRef} type="file" multiple accept=".pgn,.zip,text/plain,application/zip" className="hidden" onChange={(e) => void pickBookFiles(e)} />
        <input ref={restoreFileRef} type="file" accept=".zip,.pgn,application/zip,text/plain" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setRestoring(f); }} />
        {onPin
          ? <PinButton pinned={false} onClick={onPin} title="Keep the books open beside the chapters" />
          : <PinButton pinned onClick={onFold} title="Unpin: fold the books to a strip" />}
        {onPin && <button onClick={onFold} className="h-7 px-2 inline-flex items-center rounded-full text-on-surface-variant hover:bg-on-surface/8 text-body-md" title="Hide the books">«</button>}
      </div>
      {error && <div className="px-3 py-1 text-body-sm text-error">{error}</div>}
      {restoring && (
        <div className="px-3 py-2 flex flex-col gap-1.5 border-b border-outline/40 bg-error/8 text-body-sm">
          <div className="text-on-surface">
            <span className="text-error font-medium">Restore from “{restoring.name}”?</span>{" "}
            {books && books.length > 0
              ? <>This deletes all {books.length === 1 ? "the book" : `${books.length} books`} here, with their{" "}
                  {books.reduce((n, b) => n + b.chapters.length, 0)} chapters and model games, and makes the books in the backup instead.</>
              : <>The books in the backup are made here.</>}
          </div>
          {books && books.length > 0 && (
            <div className="text-label-sm text-on-surface-variant">
              It cannot be undone. To keep the books here, back them up first (Maintenance → Backup). A file that is not a
              backup of the repertoire, or cannot be read, changes nothing.
            </div>
          )}
          <div className="flex items-center gap-1 flex-wrap">
            <button onClick={() => { const f = restoring; setRestoring(null); onRestore(f); }} disabled={busy}
              className="h-7 px-2 rounded-full text-label-md text-error hover:bg-error/8">
              {books && books.length > 0 ? "Delete all books and restore" : "Restore"}
            </button>
            <button onClick={() => setRestoring(null)} className={plain}>Cancel</button>
          </div>
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {adding && (
          <form className="px-3 py-2 flex flex-col gap-1.5 border-b border-outline/40"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              onCreate({ name: name.trim(), author: author.trim() || null, color });
              setName(""); setAuthor(""); setAdding(false);
            }}>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Name — Najdorf for Black" className={field} />
            <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author (optional)" className={field} />
            <div className="flex items-center gap-2 text-label-sm text-on-surface-variant">Played as <ColorPick value={color} onChange={setColor} /><button type="submit" disabled={busy || !name.trim()} className={`${tonal} ml-auto`}>Add</button></div>
          </form>
        )}
        <div className="flex flex-col py-1">
          {arranging && (
            <div className="px-3 pb-1 flex items-start gap-2 text-label-sm text-on-surface-variant">
              <span className="flex-1 min-w-0">Drag a book to its place, or move it with ▲ ▼ — or ↑ ↓ for the one selected; Enter when done.</span>
              <button onClick={() => setArranging(false)} className={tonal}>Done</button>
            </div>
          )}
          {books?.map((b, i) => {
            const on = chaptersOf(b).filter((c) => c.active).length;
            const sel = b.id === selected;
            return (
              <div key={b.id} data-book-id={b.id}
                {...(arranging ? {
                  // Not from ▲ ▼; no text selected while dragging.
                  onMouseDown: (e: React.MouseEvent) => {
                    if (e.button !== 0 || busy || (e.target as HTMLElement).closest("[data-nodrag]")) return;
                    e.preventDefault();
                    setDragged(b.id); setOver(b.id);
                  },
                  onMouseEnter: () => { if (dragged != null) setOver(b.id); },
                } : {})}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-colors duration-short3 ease-standard ${sel ? "bg-secondary-container text-on-secondary-container" : "text-on-surface hover:bg-on-surface/8"} ${b.active ? "" : "opacity-60"} ${arranging ? (dragged === b.id ? "cursor-grabbing opacity-50" : "cursor-grab") : ""} border-y-2 ${dropAt(b.id, i)}`}>
                {arranging
                  ? <span className="shrink-0 text-on-surface-variant text-body-sm select-none" aria-hidden>⠿</span>
                  : <input type="checkbox" checked={b.active} disabled={busy} onChange={(e) => onUpdate(b.id, { active: e.target.checked })}
                      className="accent-primary shrink-0" title="In the repertoire: off takes the whole book out, whatever its chapters say" />}
                <button onClick={() => onSelect(b.id)} className="flex-1 min-w-0 text-left flex items-center gap-2">
                  <ColorDot color={b.color} />
                  <span className="flex-1 min-w-0 flex flex-col">
                    <span className="truncate text-body-sm" title={b.name}>{b.name}</span>
                    {b.author && <span className="truncate text-label-sm opacity-70" title={b.author}>{b.author}</span>}
                  </span>
                  {!arranging && <span className="text-label-sm opacity-70 tabular-nums shrink-0" title={`${on} of ${chaptersOf(b).length} chapters active`}>{on}/{chaptersOf(b).length}</span>}
                </button>
                {arranging && (
                  <>
                    <button data-nodrag onClick={() => onUpdate(b.id, { ord: b.ord - 1 })} disabled={busy || i === 0} className={moveNav} title="Move up (↑)">▲</button>
                    <button data-nodrag onClick={() => onUpdate(b.id, { ord: b.ord + 1 })} disabled={busy || i === books.length - 1} className={moveNav} title="Move down (↓)">▼</button>
                  </>
                )}
              </div>
            );
          })}
          {books && books.length === 0 && !adding && <div className="px-3 py-1 text-label-sm text-on-surface-variant">None yet — the ⋯ above adds one, imports books, or restores a backup.</div>}
        </div>
        {book && books && (
          <BookDetails key={book.id} book={book} busy={busy} canArrange={books.length > 1} onArrange={() => setArranging(true)} f2Here={f2Here}
            onUpdate={(patch) => onUpdate(book.id, patch)} onDelete={() => onDelete(book)}
          />
        )}
      </div>
    </>
  );
}

/** The selected book: what it is, and its settings. */
function BookDetails({ book, busy, canArrange, onArrange, f2Here, onUpdate, onDelete }: {
  book: BookWithChapters; busy: boolean; f2Here: () => boolean;
  /** Rearranging the books: the list's mode for it. */
  canArrange: boolean; onArrange: () => void;
  onUpdate: (patch: BookPatch) => void; onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  // F2 — the books clicked last — opens Edit…, the name ready to change.
  const nameRef = useRef<HTMLInputElement>(null);
  const [focusName, setFocusName] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F2" || !f2Here()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      setEditing(true); setFocusName(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [f2Here]);
  useEffect(() => {
    if (editing && focusName) { nameRef.current?.focus(); nameRef.current?.select(); setFocusName(false); }
  }, [editing, focusName]);
  const [name, setName] = useState(book.name);
  const [author, setAuthor] = useState(book.author ?? "");
  const [url, setUrl] = useState(book.url ?? "");
  const [description, setDescription] = useState(book.description ?? "");
  // Each field follows its own saved value only: a save of one (which reads
  // the book again) must not reset another while it is being typed.
  useEffect(() => setName(book.name), [book.name]);
  useEffect(() => setAuthor(book.author ?? ""), [book.author]);
  useEffect(() => setUrl(book.url ?? ""), [book.url]);
  useEffect(() => setDescription(book.description ?? ""), [book.description]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const chapters = chaptersOf(book);
  const models = modelsOf(book).length;
  const references = referencesOf(book).length;
  const games = gamesOf(book).length;
  const active = chapters.filter((c) => c.active);
  const lines = chapters.reduce((n, c) => n + c.lines, 0);
  const off = chapters.reduce((n, c) => n + c.lines_off, 0);
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  /** Save a text field when it is left, if it changed. */
  const commit = (key: "author" | "url" | "description", v: string, was: string | null) => {
    if (v.trim() !== (was ?? "")) onUpdate({ [key]: v.trim() || null });
  };
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.currentTarget.blur(); };

  return (
    <div className="mt-auto border-t border-outline/40 px-3 py-2 flex flex-col gap-1.5 text-body-sm">
      <div className="flex items-start gap-2">
        <span className="pt-1"><ColorDot color={book.color} /></span>
        <div className="flex-1 min-w-0">
          <div className="text-title-sm text-on-surface break-words">{book.name}</div>
          {book.author && <div className="text-label-md text-on-surface-variant break-words">by {book.author}</div>}
        </div>
        <Menu up title="The book: edit, export, delete; rearrange the books" entries={[
          { label: editing ? "Done editing" : "Edit… (F2)", onClick: () => setEditing((e) => !e) },
          { label: "Rearrange books (M)", onClick: onArrange, disabled: busy || !canArrange },
          { label: "Export PGN…", onClick: () => void exportPgn(bookPgnPath(book.id), book.name).then(setNote), disabled: busy || book.chapters.length === 0 },
          { label: "Delete…", onClick: () => setConfirmDelete(true), disabled: busy, separated: true },
        ]} />
      </div>
      <div className="text-label-sm text-on-surface-variant">
        Played as {book.color} · {plural(chapters.length, "chapter")}{active.length !== chapters.length ? `, ${active.length} active` : ""} · {plural(lines, "line")}{off ? `, ${off} off` : ""}{models ? ` · ${plural(models, "model game")}` : ""}{references ? ` · ${plural(references, "reference game")}` : ""}
      </div>
      {!book.active && <div className="text-label-sm text-on-surface-variant">Off: the whole book is out of the repertoire.</div>}
      {book.url && (
        <button onClick={() => openLink(book.url!)} className="text-left text-label-md text-primary hover:underline truncate" title={book.url}>
          ↗ {book.url.replace(/^https?:\/\//, "")}
        </button>
      )}
      {book.description && <div className="text-body-sm text-on-surface-variant whitespace-pre-wrap break-words">{book.description}</div>}
      {confirmDelete && (
        <div className="flex items-center gap-1 flex-wrap">
          <button onClick={() => { setConfirmDelete(false); onDelete(); }} disabled={busy} className="h-7 px-2 rounded-full text-label-md text-error hover:bg-error/8">Delete it and its {plural(chapters.length, "chapter")}{games ? ` and ${plural(games, "game")}` : ""}</button>
          <button onClick={() => setConfirmDelete(false)} className={plain}>Cancel</button>
        </div>
      )}
      {editing && (
        <div className="flex flex-col gap-1.5">
          <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => { if (name.trim() && name.trim() !== book.name) onUpdate({ name: name.trim() }); }}
            onKeyDown={enter} className={field} title="Name" placeholder="Name" />
          <input value={author} onChange={(e) => setAuthor(e.target.value)} onBlur={() => commit("author", author, book.author)}
            onKeyDown={enter} className={field} placeholder="Author (optional)" />
          <div className="flex items-center gap-2 text-label-sm text-on-surface-variant">Played as <ColorPick value={book.color} onChange={(c) => onUpdate({ color: c })} /></div>
          <input value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => commit("url", url, book.url)}
            onKeyDown={enter} placeholder="Link to the course (optional)" className={field} />
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} onBlur={() => commit("description", description, book.description)}
            rows={3} placeholder="Notes (optional)" className="w-full text-body-sm p-2 rounded-sm bg-surface-container border border-outline/40 text-on-surface" />
          <button onClick={() => setEditing(false)} className={`${tonal} self-end`} title="Each field is saved as you leave it">Done</button>
        </div>
      )}
      {note && <div className="text-label-sm text-on-surface-variant">{note}</div>}
    </div>
  );
}

/** One line of a ⋯ menu: a command; or — `heading` — the name of the
 *  section below it, not a command (`asWritten`: a chapter's own name, not
 *  in capitals — they would turn its moves' e5 into E5). `danger`: a
 *  command that destroys (shown in red). */
type MenuItem = { label: string; onClick?: () => void; disabled?: boolean; separated?: boolean; heading?: boolean; asWritten?: boolean; danger?: boolean };

/** A menu's distance from its ⋯, and from the window's edge at the least. */
const MENU_GAP = 4;
const MENU_EDGE = 8;

/** Commands behind one ⋯. `up`: opens upwards (at the foot of a panel);
 *  `right`: opens rightwards, for a ⋯ near the window's left edge. Placed
 *  against the window (fixed), so a panel's edge never cuts it off; a scroll
 *  closes it rather than leave it behind. The window's own edge does not cut
 *  it off either: a menu too long for the room on its side of the ⋯ opens
 *  to the other side when there is more room there, and scrolls within
 *  itself when it is longer than either. */
function Menu({ entries, title, up = false, right = false }: {
  entries: MenuItem[]; title: string; up?: boolean; right?: boolean;
}) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const open = at !== null;
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Which way it opens this time: `up`, unless the menu does not fit there.
  const [upwards, setUpwards] = useState(up);
  const room = at ? { above: at.top - MENU_GAP - MENU_EDGE, below: window.innerHeight - at.bottom - MENU_GAP - MENU_EDGE } : null;
  useLayoutEffect(() => {
    if (!room) return;
    // Its whole length, whatever it is held to at the moment.
    const height = menu.current?.scrollHeight ?? 0;
    const [wanted, other] = up ? [room.above, room.below] : [room.below, room.above];
    setUpwards(height <= wanted || wanted >= other ? up : !up);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, up, entries.length]);
  useEffect(() => {
    if (!open) return;
    const close = () => setAt(null);
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const scrolled = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close(); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);
  const place: React.CSSProperties | undefined = at && room ? {
    ...(upwards ? { bottom: window.innerHeight - at.top + MENU_GAP } : { top: at.bottom + MENU_GAP }),
    ...(right ? { left: at.left } : { right: window.innerWidth - at.right }),
    maxHeight: Math.max(upwards ? room.above : room.below, 0),
  } : undefined;
  return (
    <div ref={ref} className="relative shrink-0">
      <button ref={button} onClick={() => setAt(open ? null : button.current?.getBoundingClientRect() ?? null)}
        className={`${nav} text-body-sm`} title={title} aria-haspopup="menu" aria-expanded={open}>⋯</button>
      {open && (
        <div ref={menu} role="menu" style={place} className="fixed z-50 min-w-44 py-1 rounded-md bg-surface-container-high border border-outline/40 shadow-lg flex flex-col overflow-y-auto *:shrink-0">
          {entries.map((e, i) => e.heading ? (
            <div key={`h${i}`} role="presentation"
              className={`px-3 pt-1.5 pb-0.5 max-w-80 truncate select-none ${e.asWritten ? "text-label-md font-medium text-on-surface-variant" : "text-label-sm uppercase tracking-wider text-on-surface-variant"} ${i > 0 ? "border-t border-outline/40 mt-1 pt-2" : ""}`}
              title={e.label}>
              {e.label}
            </div>
          ) : (
            <button key={`${i}${e.label}`} role="menuitem" disabled={e.disabled}
              onClick={() => { setAt(null); e.onClick?.(); }}
              className={`text-left px-3 py-1.5 text-body-sm hover:bg-on-surface/8 disabled:opacity-40 disabled:hover:bg-transparent ${e.danger ? "text-error" : "text-on-surface"} ${e.separated ? "border-t border-outline/40 mt-1 pt-2" : ""}`}>
              {e.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The book's chapters, with one menu for the chapter on the board and a
 *  mode for putting them in order. */
function ChaptersList({ book, busy, current, onPick, bookPicked, onPickBook, onMerge, onAnalyse, analysing, onRemoveFens, onCountFens, onRenameMany, onChapter, onDeleteChapter, onDeleteChapters, onAddEmpty, onImport, f2Here, arrowsHere, kind = "chapters", onImportModels, onConvert, onOrder, onSetKind, onSetOverview, onSendToPhone, onPrint, onPicked, drill }: {
  /** The book's study (#327), for the chapters' list: what is due in the
   *  book today (null: not known — a server without it), how many
   *  positions its moves disagree with another active book's (or
   *  chapter's); the study started, the conflicts shown. */
  drill?: { today: BookToday | null; total?: number; fresh?: number; outside?: number; conflicts: number; onReview: () => void; onDifficult: () => void; onConflicts: () => void };
  /** Which list: the chapters, or — with their own heading and commands —
   *  the model games (`book.chapters` holds the one or the other). */
  kind?: "chapters" | "models" | "reference";
  book: BookWithChapters; busy: boolean; current: number | null;
  onPick: (id: number) => void;
  onMerge: (ids: number[]) => void;
  /** Analyse chapters for practice; `analysing`: a run is going on. */
  onAnalyse: (ids: number[]) => void;
  /** Remove the FENs left in chapters' comments; resolves to how many
   *  (null: it failed, the error shows). */
  onRemoveFens: (ids: number[]) => Promise<number | null>;
  /** How many FENs each of these chapters holds, nothing changed. */
  onCountFens: (ids: number[]) => Promise<{ id: number; name: string; n: number }[]>;
  /** "Your games": the book's line picked, and picking it (or not). */
  bookPicked: boolean;
  onPickBook: (on: boolean) => void;
  analysing: boolean;
  onRenameMany: (changes: { id: number; name: string }[]) => Promise<void>;
  onChapter: (id: number, patch: { name?: string; ord?: number; active?: boolean; result?: GameResult }) => void;
  onDeleteChapter: (id: number) => void;
  onDeleteChapters: (ids: number[]) => void;
  /** Model games from PGN (pasted, or files). */
  onImportModels: (items: ImportItem[]) => void;
  /** Chapters made model games — or, in the model games' list, chapters again. */
  onConvert: (ids: number[]) => void;
  /** The list put in this order (the model games reversed). */
  onOrder?: (ids: number[]) => void;
  /** Games shown as model games (true) or reference games (false) whatever
   *  their comments; null: told by their comments again. */
  onSetKind?: (ids: number[], annotated: boolean | null) => void;
  /** Chapters set as overviews (true) or not (false) whatever their names;
   *  null: told by their names again. */
  onSetOverview?: (ids: number[], overview: boolean | null) => void;
  /** Send a chapter to the phone trainer by QR code. */
  onSendToPhone?: (id: number, filename: string) => void;
  /** Print these games (model games, reference games), or save them as a
   *  PDF, in this order. */
  onPrint?: (ids: number[], primary: "print" | "save") => void;
  /** The games selected here, in the list's order, whenever they change. */
  onPicked?: (kind: "models" | "reference", ids: number[]) => void;
  /** Adding chapters: an empty one, or from PGN (pasted, or files). */
  onAddEmpty: (name: string) => Promise<number | null>;
  onImport: (items: ImportItem[]) => void;
  /** Whether F2 is the chapters' (the books were not clicked last). */
  f2Here: () => boolean;
  /** Whether ↑ ↓ are the chapters' (they were clicked last): the chapter
   *  before or after, on the board. */
  arrowsHere: () => boolean;
}) {
  // The games kept apart — model games and reference games — share the
  // games' commands; only their names differ.
  const models = kind !== "chapters";
  // What a chapter is called here, one and several.
  const one = kind === "models" ? "model game" : kind === "reference" ? "reference game" : "chapter";
  const many = `${one}s`;
  const [note, setNote] = useState<string | null>(null);
  // Pasting PGN: as chapters, or as model games.
  const [pasting, setPasting] = useState<false | "chapters" | "models">(false);
  const [pasted, setPasted] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const filesAsModels = useRef(false);
  async function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (files.length === 0) return;
    const items = await Promise.all(files.map(async (f) => ({ pgn: await f.text(), file: f.name.replace(/\.[^.]+$/, "") })));
    (filesAsModels.current ? onImportModels : onImport)(items);
  }
  const pickFilesAs = (asModels: boolean) => { filesAsModels.current = asModels; fileRef.current?.click(); };
  // The model games' list folds away.
  const foldKey = kind === "reference" ? "repertoireReferenceFolded" : "repertoireModelsFolded";
  const [folded, setFolded] = useState(() => { try { return models && localStorage.getItem(foldKey) === "1"; } catch { return false; } });
  const fold = (f: boolean) => { setFolded(f); try { localStorage.setItem(foldKey, f ? "1" : "0"); } catch { /* not kept */ } };
  /** Moved one place within this list — to its neighbour's place: the
   *  chapters and the model games are numbered together. */
  const moveBy = (id: number, delta: number) => {
    const i = book.chapters.findIndex((c) => c.id === id);
    const to = book.chapters[i + delta];
    if (i >= 0 && to) onChapter(id, { ord: to.ord });
  };
  const [renaming, setRenaming] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Deleting the chapters selected: asked in the selection's bar.
  const [confirmDeleteMany, setConfirmDeleteMany] = useState(false);
  const [arranging, setArranging] = useState(false);
  // Rearranging by dragging — with the mouse, not HTML drag and drop, which
  // the app's window does not pass on to the page.
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (dragged == null) return;
    const drop = () => {
      const to = book.chapters.find((c) => c.id === over);
      if (to && over !== dragged) onChapter(dragged, { ord: to.ord });
      setDragged(null); setOver(null);
    };
    window.addEventListener("mouseup", drop);
    return () => window.removeEventListener("mouseup", drop);
  }, [dragged, over, book.chapters, onChapter]);
  // Merge mode: the chapters ticked for merging.
  const [selecting, setSelecting] = useState<number[] | null>(null);
  // The chapter clicked last in merge mode: where a Shift-click's range starts.
  const anchor = useRef<number | null>(null);
  // What the column on the right shows: the chapters' lines, or one's own
  // games in them (looked up live for the whole book).
  const [games, setGames] = useState<BookGames | null>(null);
  const [gamesNote, setGamesNote] = useState<string | null>(null);
  // Read again when the book's chapters change (an edit, a merge, a move).
  const chaptersKey = book.chapters.map((c) => `${c.id}:${c.updated_at}`).join(",");
  useEffect(() => {
    if (models) return;
    let gone = false;
    setGamesNote(null);
    void (async () => {
      const me = await currentMyPlayer();
      if (gone) return;
      if (!me) { setGames(null); setGamesNote("Set your player on the Home page to see your games per chapter."); return; }
      try {
        const g = await getBookGames(book.id, me.id);
        if (!gone) setGames(g);
      } catch (e) { if (!gone) { setGames(null); setGamesNote(String(e)); } }
    })();
    return () => { gone = true; };
  }, [book.id, chaptersKey]);
  // Which games count — for the tooltips: "Your games as Black, the last 12
  // months (set on the Maintenance page, Repertoire tab)".
  const gamesScope = games
    ? `Your games as ${games.color === "white" ? "White" : "Black"}, ${games.months ? `the last ${games.months} months` : "all of them"} (the period is set on the Maintenance page, Repertoire tab)`
    : null;
  const gamesFor = (id: number): Score | null => (games ? games.chapters.find((c) => c.id === id) ?? null : null);
  // Renaming chapters at once: which (all of them, or those selected).
  const [renamingAll, setRenamingAll] = useState<number[] | null>(null);
  // Chapters selected as in a file manager — a click one (and the board on
  // it), Shift-click a range from the one clicked last, Ctrl-click one more
  // or less — for Merge and Rename (F2) on several.
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => setPicked([]), [book.id]);
  useEffect(() => { if (current != null && !picked.includes(current)) setPicked([current]); }, [current]); // eslint-disable-line react-hooks/exhaustive-deps
  const multi = picked.filter((id) => book.chapters.some((c) => c.id === id));
  const several = multi.length >= 2;
  // Printed in the list's order, whatever order they were clicked in.
  const multiInOrder = book.chapters.filter((c) => multi.includes(c.id)).map((c) => c.id);
  const pickedKey = multiInOrder.join(",");
  useEffect(() => {
    if (kind !== "chapters") onPicked?.(kind, multiInOrder);
  }, [kind, pickedKey, onPicked]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!several) setConfirmDeleteMany(false); }, [several]);
  function clickChapter(id: number, i: number, e: React.MouseEvent) {
    if (e.shiftKey && anchor.current != null) {
      const from = book.chapters.findIndex((c) => c.id === anchor.current);
      if (from >= 0) { setPicked(book.chapters.slice(Math.min(from, i), Math.max(from, i) + 1).map((c) => c.id)); return; }
    }
    if (e.ctrlKey || e.metaKey) {
      anchor.current = id;
      setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
      return;
    }
    anchor.current = id;
    setPicked([id]);
    onPick(id);
  }
  // Removing FENs: which chapters, said how — the dialog counts first.
  const [fens, setFens] = useState<{ ids: number[]; what: string } | null>(null);
  useEffect(() => setSelecting(null), [book.id]);
  const chapter = book.chapters.find((c) => c.id === current) ?? null;
  useEffect(() => setConfirmDelete(false), [current]);
  const none = !chapter || busy;
  // F2 renames, as in a file manager: the chapter on the board in place, or
  // — several selected — those in the Rename dialog. Esc drops a selection
  // of several. Not while typing somewhere, ordering or ticking chapters.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy || selecting) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      // M — the chapters clicked last — starts rearranging; Enter, Esc or M
      // again ends it.
      if (arranging && (e.key === "Escape" || e.key === "Enter" || (e.key === "m" || e.key === "M") && !e.altKey && !e.ctrlKey && !e.metaKey)) { e.preventDefault(); setArranging(false); return; }
      if (!arranging && (e.key === "m" || e.key === "M") && !e.altKey && !e.ctrlKey && !e.metaKey && arrowsHere() && book.chapters.length > 1) { e.preventDefault(); setArranging(true); setRenaming(null); return; }
      // Rearranging: ↑ ↓ move the chapter on the board.
      if (arranging) {
        if (!chapter || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        // Not also a step along the board's lines.
        e.preventDefault(); e.stopPropagation();
        moveBy(chapter.id, e.key === "ArrowUp" ? -1 : 1);
        return;
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && arrowsHere() && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        // Not also a step along the board's lines.
        e.preventDefault(); e.stopPropagation();
        const i = book.chapters.findIndex((c) => c.id === current);
        const j = i < 0 ? 0 : i + (e.key === "ArrowUp" ? -1 : 1);
        const next = book.chapters[j];
        if (!next) return;
        anchor.current = next.id;
        setPicked([next.id]);
        onPick(next.id);
        document.querySelector(`[data-chapter-id="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (e.key === "Escape" && several) { setConfirmDeleteMany(false); setPicked(current != null ? [current] : []); return; }
      if (e.key !== "F2" || !f2Here()) return;
      if (several && arrowsHere()) { e.preventDefault(); setRenamingAll(multi); return; }
      if (!chapter) return;
      e.preventDefault();
      setRenaming(chapter.id);
    };
    // Capturing: ahead of the board's own keys.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [chapter, busy, arranging, selecting, several, multi.join(","), current, book.chapters]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex flex-col">
      {/* The book's row — its name, the ⋯, and Merge / Cancel or Done in
          those modes — stays at the top while the chapters scroll under it. */}
      <div className={models ? "mt-2 border-t border-outline/40" : "sticky top-0 z-10 bg-surface-container-low"}>
      <div className="px-3 pt-2 pb-1 flex items-center gap-2">
        {models ? (
          <button onClick={() => fold(!folded)} className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-label-md text-on-surface-variant uppercase tracking-wider"
            title={kind === "reference"
              ? (folded ? "Show the reference games — the book's games without comments" : "Fold the reference games away")
              : (folded ? "Show the model games — the book's annotated games" : "Fold the model games away")} aria-expanded={!folded}>
            <span className="text-[10px] w-3">{folded ? "▸" : "▾"}</span>
            {kind === "reference" ? "Reference games" : "Model games"} ({book.chapters.length})
          </button>
        ) : (<>
          <ColorDot color={book.color} />
          <span className="flex-1 min-w-0 truncate text-title-sm text-on-surface" title={book.name}>{book.name}</span>
          {/* The book's study: rounds of its moves due, then new ones. */}
          {drill?.today && !arranging && !selecting && (<>
            {drill.total != null && (
              <span className="shrink-0 text-label-md text-on-surface-variant"
                title="Your moves on the drill's lines across the book's active chapters (as Lines and Cut rare ends set them), each once however many chapters have it">
                {drill.total} {drill.total === 1 ? "move" : "moves"}
              </span>
            )}
            {drill.conflicts > 0 && (
              <button onClick={drill.onConflicts} className="h-7 px-2 rounded-full text-label-md text-tertiary hover:bg-tertiary/8"
                title={`${drill.conflicts} ${drill.conflicts === 1 ? "position where" : "positions where"} this book plays another move of yours than another active book or chapter — click to see them`}>
                ≠ {drill.conflicts}
              </button>
            )}
            {(drill.today.hard ?? 0) > 0 && (
              <button onClick={drill.onDifficult} className={plain}
                title={`Practise the book's ${drill.today.hard} difficult ${drill.today.hard === 1 ? "move" : "moves"} — missed twice after learning — whether due or not. A right answer before a move is due is practice; a miss counts.`}>
                Difficult · {drill.today.hard}
              </button>
            )}
            <button onClick={drill.onReview} className={drill.today.due > 0 || !!drill.fresh ? tonal : plain}
              title={`Study the book's active chapters, round by round: moves due on your drill's lines (${drill.today.due} today), the most overdue first, then new ones in the book's order (${drill.fresh ?? 0} to learn)${drill.outside ? `\n${outsideNote(drill.outside, drillCoverage(), drillCut())}` : ""}`}>
              Study{drill.today.due > 0 || !!drill.fresh ? ` · ${drill.today.due}/${drill.fresh ?? 0}` : ""}
            </button>
          </>)}
        </>)}
        {arranging ? (
          <button onClick={() => setArranging(false)} className={tonal}>Done</button>
        ) : selecting ? (
          <>
            <button onClick={() => setSelecting(null)} className={plain}>Cancel</button>
            <button onClick={() => { onMerge(selecting); setSelecting(null); }} disabled={busy || selecting.length < 2} className={tonal}>
              Merge{selecting.length >= 2 ? ` ${selecting.length}` : ""}
            </button>
          </>
        ) : (
          <Menu title={models
            ? (chapter ? `${kind === "reference" ? "Reference" : "Model"} games; the one on the board — ${chapter.name}` : `${kind === "reference" ? "Reference" : "Model"} games: rearrange them; choose one for the rest`)
            : (chapter ? `Add chapters; the chapter on the board — ${chapter.name}` : "Add chapters, rearrange them; choose one for the rest")} entries={[
            // In sections by what they act on — what is added, the chapter on
            // the board (or the ones picked), the phone, all of them — and
            // Delete last, apart and in red, where it is not hit by mistake.
            { label: "Add", heading: true },
            ...(models ? [] : [
              { label: "New empty chapter", onClick: () => void onAddEmpty(`Chapter ${book.chapters.length + 1}`).then((id) => { if (id != null) { anchor.current = id; setPicked([id]); setRenaming(id); } }), disabled: busy },
              { label: "Paste PGN…", onClick: () => setPasting("chapters"), disabled: busy },
              { label: "Import PGN files…", onClick: () => pickFilesAs(false), disabled: busy },
            ]),
            { label: "Paste model games…", onClick: () => setPasting("models"), disabled: busy },
            { label: "Import model games…", onClick: () => pickFilesAs(true), disabled: busy },
            // The chapter on the board — its name the section's — or the ones picked.
            ...(several || chapter ? [
              { label: several ? `${multi.length} selected ${many}` : chapter!.name, heading: true, asWritten: !several },
              several
                ? { label: `Rename ${multi.length} ${many}… (F2)`, onClick: () => { setRenamingAll(multi); setRenaming(null); }, disabled: busy }
                : { label: "Rename… (F2)", onClick: () => chapter && setRenaming(chapter.id), disabled: none },
              several
                ? { label: models ? `Make ${multi.length} chapters` : `Make ${multi.length} model games`, onClick: () => { onConvert(multi); setPicked([]); }, disabled: busy }
                : { label: models ? "Make it a chapter" : "Make it a model game", onClick: () => chapter && onConvert([chapter.id]), disabled: none },
              // A model game told by its comments — a finish after the last move
              // makes one — set as the other kind by hand, or left to them again.
              ...(models && onSetKind ? [
                several
                  ? { label: kind === "models" ? `Make ${multi.length} reference games` : `Make ${multi.length} model games`, onClick: () => { onSetKind(multi, kind !== "models"); setPicked([]); }, disabled: busy }
                  : { label: kind === "models" ? "Make it a reference game" : "Make it a model game", onClick: () => chapter && onSetKind([chapter.id], kind !== "models"), disabled: none },
                ...(!several && chapter?.annotated_set ? [{ label: "Model or reference: by its comments", onClick: () => onSetKind([chapter.id], null), disabled: none }] : []),
              ] : []),
              // An overview — a quickstarter, an introduction — takes none of
              // one's games from the other chapters; told by its name, or set.
              ...(!models && onSetOverview ? (() => {
                const allOverviews = several && multi.every((id) => book.chapters.find((c) => c.id === id)?.overview);
                return [
                  several
                    ? { label: allOverviews ? `Make ${multi.length} regular chapters` : `Make ${multi.length} overview chapters`, onClick: () => { onSetOverview(multi, !allOverviews); setPicked([]); }, disabled: busy }
                    : { label: chapter?.overview ? "Make it a regular chapter" : "Make it an overview chapter", onClick: () => chapter && onSetOverview([chapter.id], !chapter.overview), disabled: none },
                  ...(!several && chapter?.overview_set ? [{ label: "Overview or not: by its name", onClick: () => onSetOverview([chapter.id], null), disabled: none }] : []),
                ];
              })() : []),
              ...(models ? [] : [
                several
                  ? { label: `Merge ${multi.length} chapters…`, onClick: () => { onMerge(multi); setPicked([]); setRenaming(null); }, disabled: busy }
                  : null,
                several
                  ? { label: `Analyse ${multi.length} chapters`, onClick: () => onAnalyse(multi), disabled: busy || analysing }
                  : { label: "Analyse", onClick: () => chapter && onAnalyse([chapter.id]), disabled: none || analysing },
              ].filter((e) => e !== null)),
              // FENs left in the comments by other tools' exports — in model
              // and reference games as much as in chapters.
              several
                ? { label: `Remove FENs in ${multi.length} ${many}…`, disabled: busy, onClick: () => setFens({ ids: multi, what: `the ${multi.length} selected ${many}` }) }
                : { label: "Remove FENs from comments…", disabled: none, onClick: () => chapter && setFens({ ids: [chapter.id], what: `“${chapter.name}”` }) },
              ...(several ? [] : [{ label: "Export PGN…", onClick: () => chapter && void exportPgn(chapterPgnPath(chapter.id), `${book.name}-${chapter.name}`).then(setNote), disabled: none }]),
              // A game prints as on the Analysis page; several, as one document.
              ...(models && onPrint ? (several ? [
                { label: `Print ${multi.length} ${many}…`, onClick: () => onPrint(multiInOrder, "print"), disabled: busy },
                { label: `Export ${multi.length} ${many} as PDF…`, onClick: () => onPrint(multiInOrder, "save"), disabled: busy },
              ] : [
                { label: "Print…", onClick: () => chapter && onPrint([chapter.id], "print"), disabled: none },
                { label: "Export as PDF…", onClick: () => chapter && onPrint([chapter.id], "save"), disabled: none },
              ]) : []),
            ] : []),
            // The phone trainer's: the chapter on the board.
            ...(kind === "chapters" && chapter && !several ? [
              { label: "Phone", heading: true },
              ...(onSendToPhone ? [{ label: "Send to phone…", onClick: () => onSendToPhone(chapter.id, `${book.name}-${chapter.name}`), disabled: busy }] : []),
              { label: "Save for phone…", onClick: () => void saveForPhone(chapter.id, `${book.name}-${chapter.name}`).then(setNote), disabled: busy },
            ] : []),
            { label: `All ${many}`, heading: true },
            { label: `Rename ${many}…`, onClick: () => { setRenamingAll(book.chapters.map((c) => c.id)); setRenaming(null); }, disabled: busy || book.chapters.length === 0 },
            { label: `Rearrange ${many} (M)`, onClick: () => { setArranging(true); setRenaming(null); }, disabled: busy || book.chapters.length < 2 },
            ...(models && onOrder ? [{ label: "Reverse the order", onClick: () => onOrder(book.chapters.map((c) => c.id).reverse()), disabled: busy || book.chapters.length < 2 }] : []),
            ...(models ? [] : [
              { label: "Merge chapters…", onClick: () => { setSelecting(current != null && chapter ? [current] : []); anchor.current = chapter ? current : null; setRenaming(null); }, disabled: busy || book.chapters.length < 2 },
              { label: "Analyse all chapters", onClick: () => onAnalyse(book.chapters.map((c) => c.id)), disabled: busy || analysing || book.chapters.length === 0 },
            ]),
            { label: `Remove FENs in all ${many}…`, disabled: busy || book.chapters.length === 0,
              onClick: () => setFens({ ids: book.chapters.map((c) => c.id), what: `the book's ${many}` }) },
            ...(models && onPrint ? [
              { label: `Print all ${many}…`, onClick: () => onPrint(book.chapters.map((c) => c.id), "print"), disabled: busy || book.chapters.length === 0 },
              { label: `Export all ${many} as PDF…`, onClick: () => onPrint(book.chapters.map((c) => c.id), "save"), disabled: busy || book.chapters.length === 0 },
            ] : []),
            // Last, apart, in red.
            ...(several
              ? [{ label: `Delete ${multi.length} ${many}…`, separated: true, danger: true, onClick: () => setConfirmDeleteMany(true), disabled: busy }]
              : chapter ? [{ label: `Delete ${one}…`, separated: true, danger: true, onClick: () => setConfirmDelete(true), disabled: none }] : []),
          ]} />
        )}
      </div>
      {/* Several chapters selected: what can be done with them, at hand
          while the list scrolls. */}
      {several && !arranging && !selecting && (
        <div className="px-3 pb-1.5 flex items-center gap-1 flex-wrap">
          {confirmDeleteMany ? (
            <>
              <button onClick={() => { setConfirmDeleteMany(false); onDeleteChapters(multi); setPicked([]); }} disabled={busy}
                className="h-7 px-2 rounded-full text-label-md text-error hover:bg-error/8">Delete {multi.length} {many}</button>
              <button onClick={() => setConfirmDeleteMany(false)} className={plain}>Cancel</button>
            </>
          ) : (
            <>
              <span className="flex-1 min-w-0 truncate text-label-sm text-on-surface-variant" title="Shift-click: a range · Ctrl-click: one more or less · Esc: none">
                {multi.length} selected
              </span>
              {!models && <button onClick={() => { onMerge(multi); setPicked([]); setRenaming(null); }} disabled={busy} className={tonal}>Merge…</button>}
              <button onClick={() => { setRenamingAll(multi); setRenaming(null); }} disabled={busy} className={plain} title="F2">Rename…</button>
              <button onClick={() => setConfirmDeleteMany(true)} disabled={busy} className={plain}>Delete…</button>
              <button onClick={() => setPicked(current != null ? [current] : [])} className={plain} title="Select none (Esc)" aria-label="Select none">×</button>
            </>
          )}
        </div>
      )}
      </div>
      {/* What the last command did ("Removed 5 FEN codes…"), at the top where
          it is seen — not under the last chapter. */}
      {note && (
        <div className="mx-3 mb-1 px-2 py-1 flex items-start gap-2 rounded-sm bg-secondary-container text-on-secondary-container text-label-sm">
          <span className="flex-1 min-w-0">{note}</span>
          <button onClick={() => setNote(null)} className="shrink-0 leading-none px-1 hover:opacity-70" title="Dismiss" aria-label="Dismiss">×</button>
        </div>
      )}
      <input ref={fileRef} type="file" multiple accept=".pgn,text/plain" className="hidden" onChange={(e) => void pickFiles(e)} />
      {pasting && (
        <div className="px-3 pb-2 flex flex-col gap-1.5">
          <textarea autoFocus value={pasted} onChange={(e) => setPasted(e.target.value)} rows={6} placeholder={"[Event \"Najdorf: 6.Bg5\"]\n\n1. e4 c5 2. Nf3 d6 ..."} className="w-full font-mono text-body-sm p-2 rounded-sm bg-surface-container border border-outline/40 text-on-surface" />
          <span className="text-label-sm text-on-surface-variant">{pasting === "models"
            ? "Each game is kept with the book, with its headers, comments and result: with comments under Model games, without under Reference games."
            : "Several games become several chapters, named from their headers."}</span>
          <div className="flex items-center gap-1 justify-end">
            <button onClick={() => { setPasting(false); setPasted(""); }} className={plain}>Cancel</button>
            <button onClick={() => { (pasting === "models" ? onImportModels : onImport)([{ pgn: pasted }]); setPasted(""); setPasting(false); }} disabled={busy || !pasted.trim()} className={tonal}>
              {pasting === "models" ? "Add as model games" : "Add as chapters"}
            </button>
          </div>
        </div>
      )}
      {fens && (
        <RemoveFensDialog what={fens.what} busy={busy} count={() => onCountFens(fens.ids)}
          onRemove={() => onRemoveFens(fens.ids)} onClose={() => setFens(null)} />
      )}
      {renamingAll && (
        <RenameChaptersDialog bookName={book.name} chapters={book.chapters.filter((c) => renamingAll.includes(c.id))} busy={busy}
          onRename={(changes) => void onRenameMany(changes).then(() => setRenamingAll(null))}
          onCancel={() => setRenamingAll(null)} />
      )}
      {/* One's own games in the book and each chapter (the line counts are
          in the chapters' tooltips, and the Lines tab): the columns' names,
          then the whole book's row. */}
      {!models && !arranging && !selecting && games && (
        <div className="px-3 flex items-center gap-1.5 text-label-sm text-on-surface-variant whitespace-nowrap">
          <span className="flex-1" />
          <span className="flex items-center gap-1 shrink-0" title={gamesScope ?? undefined}>
            <span className="w-9 text-right">games</span>
            <span className="w-10 text-right">score</span>
            <span className="w-10 text-right" title="Your performance rating, with three rated opponents or more">perf</span>
          </span>
          <span className="shrink-0 w-2" />
        </div>
      )}
      {!models && !arranging && !selecting && (
        <BookGamesSummary games={games} note={gamesNote} picked={bookPicked} onPick={() => onPickBook(true)} />
      )}
      {arranging && <div className="px-3 pb-1 text-label-sm text-on-surface-variant">Drag a {one} to its place, or move it with ▲ ▼ — or ↑ ↓ for the one on the board; Enter when done.</div>}
      {selecting && <div className="px-3 pb-1 text-label-sm text-on-surface-variant">Tick the chapters to merge — Shift-click ticks all from the one clicked last. The topmost keeps its name, place and main line; the others' lines and comments go into it, and they are deleted.</div>}
      {confirmDelete && chapter && (
        <div className="px-3 pb-1 flex items-center gap-1 flex-wrap">
          <button onClick={() => { setConfirmDelete(false); onDeleteChapter(chapter.id); }} disabled={busy} className="h-7 px-2 rounded-full text-label-md text-error hover:bg-error/8 truncate max-w-full">Delete “{chapter.name}”</button>
          <button onClick={() => setConfirmDelete(false)} className={plain}>Cancel</button>
        </div>
      )}
      {!models && !book.active && <div className="px-3 pb-1 text-label-sm text-on-surface-variant">The book is off: these chapters are out of the repertoire whatever their switches say.</div>}
      {!(models && folded) && <div className={`flex flex-col py-1 ${book.active || models ? "" : "opacity-70"}`}>
        {book.chapters.map((c, i) => (
          <ChapterRow key={c.id} chapter={c} busy={busy} current={c.id === current && !bookPicked}
            renaming={renaming === c.id} arranging={arranging} first={i === 0} last={i === book.chapters.length - 1}
            dropTarget={!arranging || dragged == null || over !== c.id || over === dragged ? null
              : book.chapters.findIndex((x) => x.id === dragged) > i ? "above" : "below"}
            dragging={dragged === c.id}
            selected={selecting ? selecting.includes(c.id) : undefined}
            mine={games && !arranging && !selecting ? (gamesFor(c.id) ?? { games: 0, w: 0, d: 0, l: 0, perf: null }) : undefined}
            due={models || arranging || selecting ? undefined : drill?.today?.chapters.find((x) => x.chapter_id === c.id)?.due}
            onSelect={(on, range) => {
              // Shift-click: every chapter from the one clicked last to this
              // one, ticked (or unticked) alike.
              const from = range && anchor.current != null ? book.chapters.findIndex((x) => x.id === anchor.current) : -1;
              const ids = from >= 0
                ? book.chapters.slice(Math.min(from, i), Math.max(from, i) + 1).map((x) => x.id)
                : [c.id];
              anchor.current = c.id;
              setSelecting((s) => s && (on ? [...s, ...ids.filter((x) => !s.includes(x))] : s.filter((x) => !ids.includes(x))));
            }}
            onPick={(e) => clickChapter(c.id, i, e)}
            picked={several && multi.includes(c.id)}
            onActive={(active) => onChapter(c.id, { active })}
            onRename={(n) => { setRenaming(null); if (n && n !== c.name) onChapter(c.id, { name: n }); }}
            onMove={(delta) => moveBy(c.id, delta)}
            onResult={(result) => onChapter(c.id, { result })}
            drag={{
              // Not from ▲ ▼; no text selected while dragging.
              onMouseDown: (e) => {
                if (e.button !== 0 || busy || (e.target as HTMLElement).closest("[data-nodrag]")) return;
                e.preventDefault();
                setDragged(c.id); setOver(c.id);
              },
              onMouseEnter: () => { if (dragged != null) setOver(c.id); },
            }} />
        ))}
        {book.chapters.length === 0 && <div className="px-3 py-1 text-label-sm text-on-surface-variant">No chapters yet — the ⋯ above adds one: empty, pasted PGN, or PGN files.</div>}
      </div>}

    </div>
  );
}

/** Removing the FENs from chapters' comments: counted first, nothing
 *  changed — "25 FEN codes will be removed", per chapter — then removed on
 *  the user's word; "No FEN codes found" with an OK when there are none. */
function RemoveFensDialog({ what, busy, count, onRemove, onClose }: {
  what: string; busy: boolean;
  count: () => Promise<{ id: number; name: string; n: number }[]>;
  onRemove: () => Promise<number | null>;
  onClose: () => void;
}) {
  const [found, setFound] = useState<{ id: number; name: string; n: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    let gone = false;
    count().then((f) => { if (!gone) setFound(f); }).catch((e) => { if (!gone) setError(String(e)); });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const total = found?.reduce((n, c) => n + c.n, 0) ?? 0;
  const withFens = found?.filter((c) => c.n > 0) ?? [];
  const codes = (n: number) => `${n} FEN ${n === 1 ? "code" : "codes"}`;
  async function remove() {
    setRemoving(true);
    const n = await onRemove();
    setRemoving(false);
    if (n == null) setError("Removing them failed — see the message above the chapters.");
    else onClose();
  }
  const btn = "h-9 px-4 inline-flex items-center rounded-full text-label-lg transition-all duration-short3 ease-standard disabled:opacity-50";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40" onClick={removing ? undefined : onClose}>
      <div className="bg-surface-container-high rounded-xl shadow-2xl w-[30rem] max-w-[92vw] max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-4 pb-2 shrink-0">
          <h2 className="text-title-md text-on-surface">Remove FENs from comments</h2>
        </div>
        <div className="px-6 py-2 flex-1 min-h-0 overflow-y-auto text-body-md text-on-surface">
          {error ? <p className="text-error">{error}</p>
            : !found ? <p className="text-on-surface-variant">Looking through {what}…</p>
            : total === 0 ? <p>No FEN codes found in {what}.</p>
            : (
              <>
                <p>{codes(total)} will be removed from {what}{withFens.length > 1 ? `, in ${withFens.length} chapters` : ""}. The rest of each comment stays as it is.</p>
                {withFens.length > 1 && (
                  <ul className="mt-2 text-body-sm text-on-surface-variant">
                    {withFens.map((c) => (
                      <li key={c.id} className="flex gap-2"><span className="flex-1 min-w-0 truncate">{c.name}</span><span className="tabular-nums">{c.n}</span></li>
                    ))}
                  </ul>
                )}
              </>
            )}
        </div>
        <div className="px-6 py-4 shrink-0 flex items-center justify-end gap-2">
          {found && total > 0 && !error ? (
            <>
              <button onClick={onClose} disabled={removing} className={`${btn} text-primary hover:bg-primary/8`}>Cancel</button>
              <button onClick={() => void remove()} disabled={removing || busy} className={`${btn} bg-primary text-on-primary hover:brightness-110`}>
                {removing ? "Removing…" : `Remove ${total}`}
              </button>
            </>
          ) : (
            <button onClick={onClose} disabled={removing} className={`${btn} bg-primary text-on-primary hover:brightness-110`}>{found || error ? "OK" : "Cancel"}</button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The book's line in "Your games": which games count, and — a row like a
 *  chapter's, with the same columns — those that went into its chapters,
 *  each once. Picked, My games lists them all. */
function BookGamesSummary({ games, note, picked, onPick }: { games: BookGames | null; note: string | null; picked: boolean; onPick: () => void }) {
  if (note) return <div className="px-3 pb-1 text-label-sm text-on-surface-variant">{note}</div>;
  if (!games) return <div className="px-3 pb-1 text-label-sm text-on-surface-variant">Looking up your games…</div>;
  const colour = games.color === "white" ? "White" : "Black";
  const period = games.months ? `the last ${games.months} months` : "all your games";
  const b = games.in_book;
  return (
    <>
      <button onClick={onPick}
        className={`flex items-center gap-1.5 px-3 py-1 text-left border-t-2 border-transparent ${picked ? "bg-primary-container/40" : "hover:bg-on-surface/4"}`}
        title={`Your games as ${colour}, ${period}, that went into this book's chapters. Click: list them under My games.`}>
        <span className="flex-1 min-w-0 flex flex-col">
          <span className={`truncate text-body-sm ${picked ? "text-on-surface font-medium" : "text-on-surface"}`}>The whole book</span>
          {b.games > 0 && <span className="text-label-sm text-on-surface-variant tabular-nums">+{b.w} ={b.d} −{b.l}</span>}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          <span className="w-9 text-right text-label-sm text-on-surface-variant tabular-nums">{b.games || "–"}</span>
          <ScoreCell s={b} />
          <span className="w-10 text-right text-label-sm text-on-surface-variant tabular-nums">{b.perf ?? ""}</span>
        </span>
        <span className="shrink-0 w-2" />
      </button>
    </>
  );
}

/** One's score, coloured: better than even, worse, or about even. */
function ScoreCell({ s }: { s: Score }) {
  const pct = s.games ? (s.w + s.d / 2) / s.games : null;
  const tone = pct == null ? "text-on-surface-variant" : pct >= 0.55 ? "text-success" : pct <= 0.45 ? "text-error" : "text-on-surface";
  return <span className={`w-10 text-right text-label-sm tabular-nums shrink-0 ${tone}`}>{scorePct(s)}</span>;
}

function ChapterRow({ chapter: c, busy, current, renaming, arranging, first, last, dropTarget, dragging = false, selected, onSelect, mine, picked = false, onPick, onActive, onRename, onMove, onResult, drag, due }: {
  /** Its moves due today (the daily review). */
  due?: number;
  chapter: ChapterSummary; busy: boolean; current: boolean; renaming: boolean; arranging: boolean;
  first: boolean; last: boolean;
  /** Rearranging: the dragged chapter goes in above or below this one. */
  dropTarget: "above" | "below" | null; dragging?: boolean;
  /** In merge mode: ticked for merging (undefined outside it). */
  selected?: boolean; onSelect: (on: boolean, range: boolean) => void;
  /** "Your games": one's games in the chapter, shown instead of the lines. */
  mine?: Score;
  onPick: (e: React.MouseEvent) => void; onActive: (a: boolean) => void; onRename: (n: string) => void; onMove: (delta: -1 | 1) => void;
  /** One of several chapters selected (for Merge, Rename). */
  picked?: boolean;
  /** A model game's result, set. */
  onResult: (r: GameResult) => void;
  drag: Pick<React.HTMLAttributes<HTMLDivElement>, "onMouseDown" | "onMouseEnter">;
}) {
  const [name, setName] = useState(c.name);
  useEffect(() => setName(c.name), [c.name, renaming]);
  const counts = `${c.lines} ${c.lines === 1 ? "line" : "lines"}${c.lines_off ? `, ${c.lines_off} off` : ""}`;
  // Analysed for practice: as the chapter is now, or changed since.
  const analysedOn = c.analysed_at ? new Date(c.analysed_at.replace(" ", "T")).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
  const stale = !!c.analysed_at && c.analysis_stale === true;
  return (
    <div data-chapter-id={c.id}
      // In merge mode the whole row ticks the chapter (Shift: a range), not
      // only the checkbox; no text selected by a Shift-click.
      onClick={selected !== undefined ? (e) => { if ((e.target as HTMLElement).tagName !== "INPUT") onSelect(!selected, e.shiftKey); } : undefined}
      onMouseDown={selected !== undefined ? (e) => { if (e.shiftKey) e.preventDefault(); } : undefined}
      {...(arranging ? drag : {})}
      className={`flex items-center gap-1.5 px-3 py-1 ${current ? "bg-primary-container/40" : picked ? "bg-primary-container/20" : ""} ${c.active || c.model ? "" : "opacity-70"} ${arranging ? (dragging ? "cursor-grabbing opacity-50" : "cursor-grab") : ""} ${selected !== undefined ? "cursor-pointer select-none hover:bg-on-surface/4" : ""} border-y-2 ${dropTarget === "above" ? "border-t-primary border-b-transparent" : dropTarget === "below" ? "border-b-primary border-t-transparent" : "border-transparent"}`}
    >
      {arranging
        ? <span className="shrink-0 text-on-surface-variant text-body-sm select-none" aria-hidden>⠿</span>
        : selected !== undefined
        ? <input type="checkbox" checked={selected} disabled={busy} readOnly
            onClick={(e) => onSelect(!selected, e.shiftKey)}
            className="accent-tertiary shrink-0" title="Merge this chapter — Shift-click: all from the one clicked last" />
        : c.model
        // A model game is not part of the repertoire: no switch.
        ? null
        : <input type="checkbox" checked={c.active} disabled={busy} onChange={(e) => onActive(e.target.checked)} className="accent-primary shrink-0" title="Active: part of the repertoire you are playing now" />}
      {renaming ? (
        // The name all selected, as in a file manager: typing replaces it.
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => onRename(name.trim())}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setName(c.name); onRename(c.name); } }}
          className={`${field} flex-1 min-w-0 h-7`} />
      ) : (
        <button onClick={selected !== undefined ? undefined : onPick}
          onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
          className={`flex-1 min-w-0 text-left text-body-sm truncate ${c.overview ? "italic" : ""} ${current ? "text-on-surface font-medium" : "text-on-surface hover:text-primary"}`}
          title={c.model ? c.name : `${c.name} — ${counts}${c.overview ? " · an overview chapter: none of your games count for it" : ""}`}>
          {c.name}
        </button>
      )}
      {!!due && !renaming && (
        <span className="shrink-0 text-label-sm text-primary tabular-nums" title={`${due} ${due === 1 ? "move" : "moves"} due today`}>{due}</span>
      )}
      {arranging ? (
        <>
          <button data-nodrag onClick={() => onMove(-1)} disabled={busy || first} className={moveNav} title="Move up (↑)">▲</button>
          <button data-nodrag onClick={() => onMove(1)} disabled={busy || last} className={moveNav} title="Move down (↓)">▼</button>
        </>
      ) : (
        <>
          {c.model ? (
            // The game's result, set here: Chessable's exports leave it out.
            <select data-nodrag value={c.result} disabled={busy} onChange={(e) => onResult(e.target.value as GameResult)}
              onClick={(e) => e.stopPropagation()}
              className="shrink-0 h-6 w-10 px-1 appearance-none text-right rounded-sm bg-transparent text-label-sm text-on-surface-variant tabular-nums hover:bg-on-surface/8 cursor-pointer"
              title="The game's result">
              {GAME_RESULTS.map((r) => <option key={r} value={r}>{r === "1/2-1/2" ? "½–½" : r}</option>)}
            </select>
          ) : mine ? (
            <span className="flex items-center gap-1 shrink-0"
              title={mine.games ? `Your games in this chapter: ${mine.games} · +${mine.w} =${mine.d} −${mine.l}${mine.perf ? ` · performance ${mine.perf}` : ""}` : "None of your games went into this chapter"}>
              <span className="w-9 text-right text-label-sm text-on-surface-variant tabular-nums">{mine.games || "–"}</span>
              <ScoreCell s={mine} />
              <span className="w-10 text-right text-label-sm text-on-surface-variant tabular-nums">{mine.perf ?? ""}</span>
            </span>
          ) : (
            <span className="text-label-sm text-on-surface-variant tabular-nums shrink-0" title={counts}>{c.lines}{c.lines_off ? `−${c.lines_off}` : ""}</span>
          )}
          {/* Analysed for practice: a checkmark in a column of its own at the
              end — in another colour when the moves changed since — an empty
              slot when not, so neither the counts nor the marks move. */}
          {!c.model && <span className="shrink-0 w-3 flex justify-center text-label-md leading-none"
            title={analysedOn ? (stale ? `Changed since the analysis of ${analysedOn} — analysed again in the background, or analyse it` : `Analysed ${analysedOn}`) : "Not analysed yet"}>
            {analysedOn && (
              <span aria-label={stale ? "changed since analysed" : "analysed"} className={stale ? "text-tertiary" : "text-primary"}>✓</span>
            )}
          </span>}
        </>
      )}
    </div>
  );
}

/** A cover over the whole page while something runs: no clicks or keys get
 *  through to what is underneath. */
function PleaseWait({ text }: { text: string }) {
  useEffect(() => {
    const swallow = (e: KeyboardEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
    window.addEventListener("keydown", swallow, true);
    return () => window.removeEventListener("keydown", swallow, true);
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40 cursor-wait">
      <div className="bg-surface-container-high rounded-xl shadow-2xl px-6 py-4 flex items-center gap-3 text-body-md text-on-surface">
        <span className="inline-block w-4 h-4 rounded-full border-2 border-primary border-t-transparent animate-spin" />
        {text} Please wait.
      </div>
    </div>
  );
}
