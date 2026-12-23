import React, { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from "react";
import type { EngineHistory } from "../api";
import { Chessboard } from "react-chessboard";
import { fitBoard } from "../lib/boardSize";
import BoardErrorBoundary from "./BoardErrorBoundary";
import { Chess } from "chess.js";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { GameDetail, GameSummary, PlayerInfo } from "../types";
import { createPortal } from "react-dom";
import { cursorAlong } from "../lib/repertoireLines";
import { parsePgnTree, AnnotatedGame, MoveNode } from "../lib/parsePgnTree";
import { ensureMoveNumbers, parseBlockTags } from "../lib/pgnEditor";
import { useJobProgress } from "../hooks/useJobProgress";
import EditDbHeadersModal from "./EditDbHeadersModal";
import CollectionPicker from "./CollectionPicker";
import StudySection from "./study/StudySection";
import { setStudy } from "../lib/study";
import {
  useMovesEditor,
  MovesEditorMoveList,
  MovesEditorToolbar,
  MovesEditorPromotionChooser,
  MovesEditorDivergenceChoice,
  MovesEditorAnnotation,
  saveMovetextViaServer,
} from "./MovesEditor";
import { serializeMovetext } from "../lib/serializeMovetext";
import { gameUrlFromPgn } from "../lib/useGamePgn";
import GameMoreMenu, { MenuEntry } from "./games/GameMoreMenu";
import PrintDialog, { gameFromPgn } from "./games/PrintDialog";
import { appendScratchMove, clearScratchMarks, dropLastScratchMove, replayAsScratch, sansToCursor, type ScratchMove } from "../lib/scratchLine";
import type { CalArrow, CslCircle } from "../lib/parseAnnotations";
import { nagsToString, nagToSymbol } from "../lib/parseAnnotations";
import AnnotatedMoveList from "./AnnotatedMoveList";
import { IconFirst, IconPrev, IconNext, IconLast, IconFlip } from "./navIcons";
import { useClickToMove, resolveSquareFromPointer, oneClickPointer } from "./useClickToMove";
import { HintArrowsOverlay, type HintArrow } from "./HintArrows";
import type { ChapterDocument } from "../lib/repertoire";
import {
  Breadcrumb,
  CursorPath,
  getMoveNum,
  fenAt,
  findPathToLine,
  pathSteps,
  resolvePathSafe,
  collectAllKeys,
  collectPathKeys,
  collectLineKeys,
  findLinePrefix,
} from "../lib/moveTreeNav";



// Legacy flat format for non-annotated games
interface MoveEntry {
  index: number;
  san: string;
  color: "w" | "b";
}

function buildGame(pgn: string): { fens: string[]; moves: MoveEntry[] } {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  const fens: string[] = [];
  const moves: MoveEntry[] = [];
  const replay = new Chess();
  fens.push(replay.fen());
  for (let i = 0; i < history.length; i++) {
    const m = history[i];
    replay.move(m.san);
    fens.push(replay.fen());
    moves.push({ index: i + 1, san: m.san, color: m.color });
  }
  return { fens, moves };
}

// ── Legacy Move List (for API-fetched games without tree) ───────────────────

interface MoveListProps {
  moves: MoveEntry[];
  currentIndex: number;
  onSelect: (index: number) => void;
}

function MoveList({ moves, currentIndex, onSelect }: MoveListProps) {
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [currentIndex]);

  const pairs: Array<[MoveEntry, MoveEntry | null]> = [];
  for (let i = 0; i < moves.length; i += 2) {
    pairs.push([moves[i], moves[i + 1] ?? null]);
  }

  return (
    <div className="flex-1 overflow-y-auto font-mono text-body-md">
      {pairs.map((pair, i) => (
        <div key={i} className="flex items-center hover:bg-on-surface/4 transition-colors duration-short3 ease-standard">
          <span className="w-8 shrink-0 text-right text-on-surface-variant pr-2 select-none text-body-sm">
            {i + 1}.
          </span>
          <button
            ref={currentIndex === pair[0].index ? activeRef : null}
            onClick={() => onSelect(pair[0].index)}
            className={`w-20 text-left px-1.5 py-1 rounded-sm transition-colors duration-short3 ease-standard ${
              currentIndex === pair[0].index
                ? "bg-secondary-container text-on-secondary-container"
                : "text-on-surface hover:bg-on-surface/8"
            }`}
          >
            {pair[0].san}
          </button>
          {pair[1] && (
            <button
              ref={currentIndex === pair[1]!.index ? activeRef : null}
              onClick={() => onSelect(pair[1]!.index)}
              className={`w-20 text-left px-1.5 py-1 rounded-sm transition-colors duration-short3 ease-standard ${
                currentIndex === pair[1]!.index
                  ? "bg-secondary-container text-on-secondary-container"
                  : "text-on-surface-variant hover:bg-on-surface/8"
              }`}
            >
              {pair[1]!.san}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ── Custom Annotation Overlay (arrows + circles) ────────────────────────────

const ANNOTATION_OPACITY = 0.7;
const ANNOTATION_STROKE_PCT = 3; // stroke width as % of square size

function AnnotationOverlay({ arrows, circles, flipped, size }: {
  arrows: CalArrow[];
  circles: CslCircle[];
  flipped: boolean;
  size: number;
}) {
  const sqSize = size / 8;

  function squareCenter(sq: string): { x: number; y: number } {
    const col = sq.charCodeAt(0) - 97; // a=0, h=7
    const row = parseInt(sq[1], 10) - 1; // 1=0, 8=7
    const x = flipped ? (7 - col + 0.5) * sqSize : (col + 0.5) * sqSize;
    const y = flipped ? (row + 0.5) * sqSize : (7 - row + 0.5) * sqSize;
    return { x, y };
  }

  const strokeW = sqSize * ANNOTATION_STROKE_PCT / 100 * 3; // ~9% of square
  const arrowHeadSize = strokeW * 3;

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 20 }}
    >
      <defs>
        {arrows.map((a, i) => (
          <marker
            key={`ah-${i}`}
            id={`arrow-head-${i}`}
            markerWidth={arrowHeadSize}
            markerHeight={arrowHeadSize}
            refX={arrowHeadSize * 0.8}
            refY={arrowHeadSize / 2}
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <polygon
              points={`0,0 ${arrowHeadSize},${arrowHeadSize / 2} 0,${arrowHeadSize}`}
              fill={a.color}
              opacity={ANNOTATION_OPACITY}
            />
          </marker>
        ))}
      </defs>

      {/* Circles */}
      {circles.map((c, i) => {
        const center = squareCenter(c.square);
        const r = sqSize / 2 - strokeW / 2;
        return (
          <circle
            key={`circle-${i}`}
            cx={center.x}
            cy={center.y}
            r={r}
            fill="none"
            stroke={c.color}
            strokeWidth={strokeW}
            opacity={ANNOTATION_OPACITY}
          />
        );
      })}

      {/* Arrows — always straight lines */}
      {arrows.map((a, i) => {
        const from = squareCenter(a.from);
        const to = squareCenter(a.to);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dist = Math.hypot(dx, dy);
        // Shorten: start offset by 20% of square, end offset for arrowhead
        const startOff = sqSize * 0.15;
        const endOff = arrowHeadSize * 0.7;
        const sx = from.x + (dx / dist) * startOff;
        const sy = from.y + (dy / dist) * startOff;
        const ex = to.x - (dx / dist) * endOff;
        const ey = to.y - (dy / dist) * endOff;
        return (
          <line
            key={`arrow-${i}`}
            x1={sx}
            y1={sy}
            x2={ex}
            y2={ey}
            stroke={a.color}
            strokeWidth={strokeW}
            opacity={ANNOTATION_OPACITY}
            markerEnd={`url(#arrow-head-${i})`}
          />
        );
      })}
    </svg>
  );
}

// ── Move-quality NAG badge (chess.com-style) ───────────────────────────────
//
// Move-classification NAGs ($1..$6) are shown as a small coloured bubble at the
// top-right corner of the move's destination square. Position-evaluation NAGs
// (±, =, ∞, …) are deliberately excluded — they describe the position, not the
// move, so they stay in the move list / annotation panel only.
const NAG_BADGE_COLOR: Record<number, string> = {
  3: "#26c2a3", // !!  brilliant — teal
  1: "#81b64c", // !   good       — green
  5: "#7a6ad8", // !?  interesting — purple
  6: "#e6912c", // ?!  dubious    — amber
  2: "#e0703a", // ?   mistake    — orange
  4: "#ca3431", // ??  blunder    — red
};

function MoveNagBadge({ square, nag, flipped, size }: {
  square: string;
  nag: number;
  flipped: boolean;
  size: number;
}) {
  const sqSize = size / 8;
  const col = square.charCodeAt(0) - 97; // a=0..h=7
  const row = parseInt(square[1], 10) - 1; // 1=0..8=7
  // Square centre (mirror of AnnotationOverlay.squareCenter).
  const cx = flipped ? (7 - col + 0.5) * sqSize : (col + 0.5) * sqSize;
  const cy = flipped ? (row + 0.5) * sqSize : (7 - row + 0.5) * sqSize;
  // Sit in the square's upper-right area (pulled in from the corner toward the
  // centre), clamped so the badge stays fully on the board at edge squares.
  const d = sqSize * 0.5; // diameter — always a circle
  const inset = sqSize * 0.1;
  const half = d / 2;
  const x = Math.min(Math.max(cx + sqSize / 2 - inset, half), size - half);
  const y = Math.min(Math.max(cy - sqSize / 2 + inset, half), size - half);
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        transform: "translate(-50%, -50%)",
        width: d,
        height: d,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: NAG_BADGE_COLOR[nag] ?? "#7a6ad8",
        color: "#fff",
        fontWeight: 700,
        fontSize: sqSize * 0.24,
        lineHeight: 1,
        borderRadius: "50%",
        boxShadow: "0 1px 3px rgba(0,0,0,0.45)",
        whiteSpace: "nowrap",
        pointerEvents: "none",
        zIndex: 25,
      }}
    >
      {nagToSymbol(nag)}
    </div>
  );
}

function formatMoveSequence(moves: string[]): string {
  return moves
    .map((mv, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}.${mv}` : mv))
    .join(" ");
}

interface Props {
  game: GameSummary;
  pgn?: string;
  moveSequence?: string[];
  onBackToPosition?: () => void;
  /** Fires when the user mutates the game from the DetailsPanel (soft-delete,
   * restore, future edits) so parents can re-fetch lists, counts, etc. */
  onGameMutated?: () => void;
  /** Open a player's profile (as on the Players page) from the names above
   *  the board. Without it the names carry no Profile button. */
  onOpenProfile?: (player: PlayerInfo) => void;
  /** A chapter: drill it (#327) — a Drill button beside Edit lines. */
  onDrill?: () => void;
  /** Reports when the moves editor enters/leaves edit mode, so the host can
   * suspend list-level arrow-key navigation while editing. */
  onEditingChange?: (editing: boolean) => void;
  /** Reports the current board FEN as the cursor moves — lets the Analysis board
   * drive its reference-moves / related-games panels off this game's position,
   * and its rail preview off the position actually being analysed. Tagged with
   * the game the FEN belongs to: this component is reused across Analysis tabs,
   * so a bare FEN would be ambiguous while the next game's PGN is still loading.
   * The cursor travels with it so the host can hand it back as `initialCursor`. */
  onPositionChange?: (fen: string, gameId: number, cursor: CursorPath, history?: EngineHistory) => void;
  /** Where to place the cursor once this game's PGN has loaded — a cursor
   * previously reported through `onPositionChange`. Read only at load time, so
   * it can be fed straight back from state the board itself drives. Ignored if
   * it no longer resolves against the tree (the moves were edited since). */
  initialCursor?: CursorPath | null;
  /** Moves the host asks to play on the board without touching the game — a
   * move clicked in the Reference list or a line clicked in the Engine panel.
   * `seq` is bumped per request so the same moves can be sent twice. */
  playRequest?: { sans: string[]; seq: number } | null;
  /** Reports whether a scratch line is on the board, so the host can label its
   * own controls (Analysis shows "Keep"/"Discard" beside the board). */
  onScratchChange?: (active: boolean) => void;
  /** Entries added to the More menu — the Analysis board's commands over
   * every open game. */
  menuExtras?: MenuEntry[];
  /** Render the move list into this element instead of inline beside the board.
   * The Analysis view owns it as a panel of its own, so the board and the move
   * text are siblings under one divider rule rather than a compound panel with a
   * sub-divider inside it. State stays here; only the DOM moves. */
  moveListHost?: HTMLElement | null;
  /** Controlled board orientation. Left undefined the board keeps its own flip
   * state; the Analysis board passes it so orientation survives tab switches,
   * page switches and restarts (remembered per open game). */
  flipped?: boolean;
  onFlippedChange?: (flipped: boolean) => void;
  /** Database and engine arrows over the board (the
   *  Analysis page's, see HintArrows), and their checkboxes, shown above it. */
  hintArrows?: HintArrow[];
  arrowControls?: React.ReactNode;
  /** A repertoire chapter (#327) instead of a game: its names in place of
   *  the players', no headers/collections/delete, the moves saved to the
   *  chapter, the off-switch on moves. */
  chapter?: ChapterDocument & { save: (movetext: string) => Promise<{ ok: true } | { ok: false; error: string }> };
  /** Bumped when the moves were changed elsewhere (a chapter's FENs removed,
   *  other chapters merged into it): read them again. */
  reloadKey?: number;
  /** Put the cursor here (a line picked in the Lines panel). */
  /** A place the host asks for: a cursor, or — `along` — the position after
   *  the first `ply` moves of a line (SAN, from the start), found in the tree
   *  as it is on the board, a trial line's moves included. */
  cursorRequest?: { cursor?: CursorPath; along?: { sans: string[]; ply: number }; seq: number } | null;
  /** ↑ / ↓ while viewing: the previous / next line of a repertoire chapter
   *  (#327); true when the host took it. */
  onLineStep?: (delta: -1 | 1) => boolean;
}

// Tags shown in the compact view always; rest only appear when expanded.
const PROMINENT_TAGS = new Set([
  "Event", "Site", "Date", "EventDate", "Round",
  "White", "Black", "Result",
  "WhiteElo", "BlackElo", "WhiteFideId", "BlackFideId",
  "ECO", "Opening", "Variation", "TimeControl", "Termination", "Annotator",
]);

function VisibilityChip({ visibility, disabled, onToggle }: {
  visibility: string | null;
  disabled: boolean;
  onToggle: () => void;
}) {
  if (!visibility) return null;
  // M3 chip — public=success, private=warning. Clickable to flip.
  const cls = visibility === "public"
    ? "bg-success-container text-on-success-container hover:brightness-110 active:brightness-95"
    : "bg-warning-container text-on-warning-container hover:brightness-110 active:brightness-95";
  const next = visibility === "public" ? "private" : "public";
  return (
    <button
      onClick={onToggle}
      disabled={disabled}
      title={`Click to make ${next}`}
      className={`text-label-sm px-2 h-5 inline-flex items-center rounded-full disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-short3 ease-standard ${cls}`}
    >
      {visibility}
    </button>
  );
}

function CollectionChip({ name, disabled, onRemove }: {
  name: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <span className="text-label-sm pl-2 pr-1 h-5 inline-flex items-center gap-1 rounded-full bg-tertiary-container text-on-tertiary-container">
      {name}
      <button
        onClick={onRemove}
        disabled={disabled}
        title={`Remove from "${name}"`}
        aria-label={`Remove from ${name}`}
        className="w-4 h-4 inline-flex items-center justify-center rounded-full text-on-tertiary-container/70 hover:text-on-tertiary-container hover:bg-on-tertiary-container/15 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-short3 ease-standard"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M2 2 L8 8 M8 2 L2 8" />
        </svg>
      </button>
    </span>
  );
}

// A player's Profile button beside their name, as on the Players page. A
// player the server didn't name by id (an older server) still has a FIDE
// profile, opened without the games-in-DB part.
function ProfileButton({ id, name, fideId, onOpen }: {
  id: number | undefined;
  name: string;
  fideId: number | null;
  onOpen?: (player: PlayerInfo) => void;
}) {
  if (!onOpen || (id == null && fideId == null)) return null;
  return (
    <button
      onClick={() => onOpen({ id: id ?? 0, name, fide_id: fideId, game_count: 0 })}
      className="shrink-0 inline-flex items-center h-7 px-3 rounded-full text-label-md border border-outline text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12 transition-colors duration-short3 ease-standard"
      title={`${name}: FIDE profile, rating history and activity`}
    >
      Profile
    </button>
  );
}

export function DetailsToggleButton({ detail, open, onToggle }: {
  detail: GameDetail;
  open: boolean;
  onToggle: () => void;
}) {
  const isDeleted = detail.deleted_at != null;
  return (
    <button
      onClick={onToggle}
      className={`h-8 px-3 inline-flex items-center rounded-full text-label-md transition-colors duration-short3 ease-standard ${
        isDeleted
          ? "text-error hover:bg-error/10 active:bg-error/15"
          : "text-on-surface-variant hover:bg-on-surface/8 active:bg-on-surface/12"
      }`}
      title={open ? "Hide details" : "Show full headers, source, and collections"}
    >
      {isDeleted && <span className="mr-1">●</span>}
      {open ? "▾ Details" : "▸ Details"}
    </button>
  );
}

// ── PGN export helpers ───────────────────────────────────────────────────────
//
// Filename convention: YYYYMMDD-WhiteAbbr-BlackAbbr.pgn
//   "Svrcek, Jozef" → "SvrcekJ"   (lastname + first-name initials)
//   "2026.04.11"    → "20260411"  (digits only, padded to 8)
// Last directory the user picked is remembered in localStorage so the next
// export defaults to the same folder.

const PGN_EXPORT_DIR_KEY = "pgnExportDir";
/** Counts mounted GameBoards, so each gets a DOM id of its own. */
let boardInstances = 0;

function abbreviatePlayerName(name: string): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "Unknown";
  const sanitize = (s: string) => s.replace(/[^A-Za-z0-9]/g, "");
  if (trimmed.includes(",")) {
    const [last = "", first = ""] = trimmed.split(",").map((s) => s.trim());
    const initials = first
      .split(/\s+/)
      .filter(Boolean)
      .map((s) => s.charAt(0).toUpperCase())
      .join("");
    return sanitize(last) + initials || "Unknown";
  }
  return sanitize(trimmed) || "Unknown";
}

function formatDateForFilename(dateStr: string | null): string {
  if (!dateStr) return "00000000";
  const digits = dateStr.replace(/[^0-9]/g, "");
  return (digits + "00000000").slice(0, 8);
}

function composePgnFilename(detail: GameDetail): string {
  return `${formatDateForFilename(detail.date)}-${abbreviatePlayerName(detail.white)}-${abbreviatePlayerName(detail.black)}.pgn`;
}

async function exportGameToPgn(detail: GameDetail): Promise<void> {
  if (!detail.pgn) return;

  const filename = composePgnFilename(detail);
  const lastDir = localStorage.getItem(PGN_EXPORT_DIR_KEY) ?? "";
  // Tauri's save dialog accepts an OS path or just a filename. When we have
  // a remembered directory, prefix it so the dialog opens there.
  const defaultPath = lastDir ? `${lastDir}/${filename}` : filename;

  const path = await save({
    defaultPath,
    filters: [{ name: "PGN", extensions: ["pgn"] }],
  });
  if (!path) return; // user cancelled

  // Re-emit the body with proper move numbers (DB games are often stored with
  // a bare-moves body that strict PGN parsers reject) before writing.
  const pgnContent = ensureMoveNumbers(detail.pgn) + "\n";
  await invoke("write_pgn_file", { path, content: pgnContent });

  // Persist the directory portion for next time. Handles both / and \ so the
  // logic works on Windows too.
  const lastSlash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (lastSlash > 0) {
    localStorage.setItem(PGN_EXPORT_DIR_KEY, path.substring(0, lastSlash));
  }
}

// ── Action toolbar ───────────────────────────────────────────────────────────
//
// Always visible above the (collapsible) Details panel so the user doesn't have
// to expand Details to access game-level actions. Owns the state for the Edit
// headers modal, delete-confirmation flow, export error, and the job
// progress used by soft-delete / restore.
function GameActionsBar({
  detail, onDetailChanged, onStartEditMoves, detailsOpen, onToggleDetails, unsavedEdits = false,
  fen, lineSans, ply, startFen, onExportPdf, onPrint, menuExtras, chapter, modelGame, onDrill,
}: {
  detail: GameDetail;
  onDrill?: () => void;
  menuExtras?: MenuEntry[];
  /** A repertoire chapter (#327): only editing the moves, and the position
   *  on Lichess or the clipboard — no headers, collections, delete, print. */
  chapter?: boolean;
  /** The chapter is a model game — a whole game, with its own headers: it
   *  prints, and its PGN copies, as a game's does. */
  modelGame?: boolean;
  /** Board position, the moves of the line being viewed and the position they
   *  start from — what the Share menu offers to Lichess and the clipboard. */
  fen: string;
  lineSans: string[];
  ply: number;
  startFen: string;
  /** Open the Print dialog with Save as PDF, or with Print, leading — the
   *  board has the whole game in hand. */
  onExportPdf: () => void;
  onPrint: () => void;
  onDetailChanged: () => void;
  /** Fires when the user clicks "Edit game…" — host enters inline edit mode. */
  onStartEditMoves: () => void;
  /** Details panel state — the toggle lives in this toolbar so it sits
   *  directly above the panel it controls. */
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /** True when the moves editor has unsaved changes — export writes the last
   *  saved version, so we warn before exporting. */
  unsavedEdits?: boolean;
}) {
  const isDeleted = detail.deleted_at != null;
  const progress = useJobProgress();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  async function handleExport() {
    setExportError(null);
    // Export writes the saved game; unsaved edit-mode changes won't be included.
    if (unsavedEdits && !window.confirm("You have unsaved changes that won't be included. Click \"Done\" first to save them, or export the last saved version anyway?")) {
      return;
    }
    try {
      await exportGameToPgn(detail);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : String(e));
    }
  }

  // Refresh parent detail when the subprocess finishes successfully.
  useEffect(() => {
    if (progress.done) {
      onDetailChanged();
      progress.reset();
      setConfirmingDelete(false);
    }
  }, [progress.done]);

  function softDelete() {
    setConfirmingDelete(false);
    void progress.run(["games", "soft-delete", String(detail.id)]);
  }
  function restore() {
    void progress.run(["games", "restore", String(detail.id)]);
  }

  const tonalBtn = "h-8 px-3 inline-flex items-center rounded-full bg-secondary-container text-on-secondary-container text-label-md hover:brightness-110 active:brightness-95 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:brightness-100 transition-all duration-short3 ease-standard";

  return (
    <div className={chapter ? "shrink-0" : "shrink-0 bg-surface-container rounded-lg p-3 space-y-3"}>
      {confirmingDelete && (
        <div className="bg-error-container text-on-error-container rounded-md p-3 text-body-sm space-y-2">
          <div>
            Soft-delete this game? It will disappear from search results and player stats but stays
            in the database — restore brings it back. Re-imports of the same source will not recreate it.
          </div>
          <div className="flex gap-2">
            <button
              onClick={softDelete}
              className="h-8 px-3 inline-flex items-center rounded-full bg-error text-on-error text-label-md hover:brightness-110 active:brightness-95 transition-all duration-short3 ease-standard"
            >
              Yes, soft-delete
            </button>
            <button
              onClick={() => setConfirmingDelete(false)}
              className="h-8 px-3 inline-flex items-center rounded-full text-on-error-container text-label-md hover:bg-on-error-container/10 transition-colors duration-short3 ease-standard"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {exportError && (
        <div className="bg-error-container text-on-error-container rounded-md p-2 text-body-sm">
          Export failed: {exportError}
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        {!chapter && (
          <button
            onClick={() => setEditing(true)}
            disabled={progress.running || !detail.pgn}
            className={tonalBtn}
            title="Edit PGN headers"
          >
            Edit headers…
          </button>
        )}
        <button
          onClick={onStartEditMoves}
          disabled={progress.running || !detail.pgn}
          className={tonalBtn}
          title="Edit moves, variations and annotations"
        >
          {chapter ? "Edit lines…" : "Edit game…"}
        </button>
        {chapter && onDrill && (
          <button onClick={onDrill} disabled={!detail.pgn} className={tonalBtn}
            title="Practise the chapter: the opponent's moves are played, you enter yours">
            Drill
          </button>
        )}
        {/* Exports, Lichess, the clipboard, and the game's own address when
            its PGN names one — together, so the bar keeps to one row. */}
        <GameMoreMenu
          pgn={chapter && !modelGame ? undefined : detail.pgn}
          fen={fen}
          lineSans={lineSans}
          ply={ply}
          startFen={startFen}
          gameUrl={chapter ? null : gameUrlFromPgn(detail.pgn)}
          onExportPgn={chapter ? undefined : () => void handleExport()}
          onExportPdf={chapter && !modelGame ? undefined : onExportPdf}
          onPrint={chapter && !modelGame ? undefined : onPrint}
          extras={menuExtras}
        />
        {/* Restore stays inline with the other actions — it's a recovery action,
            not destructive. Delete is broken out as a separate icon button on
            the right, in error colour, so it can't be confused with edit/export. */}
        {isDeleted && (
          <button
            onClick={restore}
            disabled={progress.running}
            className="h-8 px-3 inline-flex items-center rounded-full bg-success-container text-on-success-container text-label-md hover:brightness-110 disabled:opacity-50 transition-all duration-short3 ease-standard"
          >
            {progress.running ? "Restoring…" : "Restore"}
          </button>
        )}
        {!chapter && (
          <div className="ml-auto flex items-center gap-2">
            <DetailsToggleButton detail={detail} open={detailsOpen} onToggle={onToggleDetails} />
            <span className="text-label-sm text-on-surface-variant font-mono">id {detail.id}</span>
          </div>
        )}
        {!isDeleted && !chapter && (
          <button
            onClick={() => setConfirmingDelete(true)}
            disabled={progress.running || confirmingDelete}
            className="w-8 h-8 inline-flex items-center justify-center rounded-full text-error hover:bg-error/10 active:bg-error/15 disabled:opacity-50 disabled:hover:bg-transparent transition-colors duration-short3 ease-standard"
            title={progress.running ? "Deleting…" : "Delete game…"}
            aria-label="Delete game"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <line x1="10" y1="11" x2="10" y2="17" />
              <line x1="14" y1="11" x2="14" y2="17" />
            </svg>
          </button>
        )}
      </div>

      {progress.log.length > 0 && (
        <div className="text-label-sm font-mono text-on-surface-variant bg-surface-container-lowest p-2 rounded-sm max-h-20 overflow-y-auto">
          {progress.log.slice(-5).map((l, i) => <div key={i}>{l}</div>)}
        </div>
      )}

      {editing && detail.pgn && (
        <EditDbHeadersModal
          gameId={detail.id}
          pgn={detail.pgn}
          whiteFideId={detail.white_fide_id}
          blackFideId={detail.black_fide_id}
          onClose={() => setEditing(false)}
          onSaved={onDetailChanged}
        />
      )}
    </div>
  );
}

// Details panel — collapsible. Owns the visibility/collection mutation flow:
// chips here are interactive (click visibility to flip; × to remove a
// collection; "+ Add to collection" opens a picker). Each mutation is a
// daemon job/mutation; the parent refetches on completion.
export function DetailsPanel({
  detail, onClose, onDetailChanged, maxHeight = "max-h-[40vh]",
}: {
  detail: GameDetail;
  onClose: () => void;
  /** Refetch the GameDetail after a successful membership mutation. */
  onDetailChanged: () => void;
  /** How tall it may grow before it scrolls — a smaller board's preview
   *  keeps room for the board. */
  maxHeight?: string;
}) {
  const isDeleted = detail.deleted_at != null;
  const progress = useJobProgress();
  const [pickerOpen, setPickerOpen] = useState(false);

  // When a mutation job completes, refetch the detail and clear the
  // hook so the next click starts fresh. Mirrors the pattern in GameActionsBar.
  useEffect(() => {
    if (progress.done) {
      onDetailChanged();
      progress.reset();
    }
  }, [progress.done]);

  const tags = useMemo(() => {
    if (!detail.pgn) return [] as { name: string; value: string }[];
    try { return parseBlockTags(detail.pgn).tags; } catch { return []; }
  }, [detail.pgn]);

  // Order tags: prominent first, then everything else alphabetical.
  const sorted = [...tags].sort((a, b) => {
    const ap = PROMINENT_TAGS.has(a.name) ? 0 : 1;
    const bp = PROMINENT_TAGS.has(b.name) ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return a.name.localeCompare(b.name);
  });

  const id = String(detail.id);
  function flipVisibility() {
    const next = detail.visibility === "public" ? "private" : "public";
    progress.run(["games", "set-visibility", id, next]);
  }
  function removeFromCollection(name: string) {
    progress.run(["games", "remove-collection", id, name]);
  }
  function addToCollection(name: string) {
    progress.run(["games", "add-collection", id, name]);
  }

  const busy = progress.running;

  return (
    <div className={`bg-surface-container-high rounded-lg ${maxHeight} overflow-y-auto p-4 space-y-3 shrink-0`}>
      {isDeleted && (
        <div className="bg-error-container text-on-error-container text-label-md px-3 py-2 rounded-md flex items-center justify-between gap-3">
          <span>● Soft-deleted on {detail.deleted_at?.slice(0, 19).replace("T", " ")}</span>
          <span className="opacity-70">Hidden from search and stats. Restore to bring it back.</span>
        </div>
      )}

      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap gap-1.5 items-center">
          <VisibilityChip visibility={detail.visibility} disabled={busy} onToggle={flipVisibility} />
          {detail.collections.map((c) => (
            <CollectionChip key={c} name={c} disabled={busy} onRemove={() => removeFromCollection(c)} />
          ))}
          {/* Add-to-collection trigger + anchored picker. The wrapping div is
              `relative` so CollectionPicker's absolute positioning anchors here. */}
          <div className="relative">
            <button
              onClick={() => setPickerOpen((o) => !o)}
              disabled={busy}
              className="text-label-sm px-2 h-5 inline-flex items-center rounded-full border border-dashed border-outline text-on-surface-variant hover:bg-on-surface/8 active:bg-on-surface/12 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-short3 ease-standard"
            >
              + Add to collection
            </button>
            {pickerOpen && (
              <CollectionPicker
                excluded={detail.collections}
                onPick={addToCollection}
                onClose={() => setPickerOpen(false)}
              />
            )}
          </div>
        </div>
        <button
          onClick={onClose}
          className="w-8 h-8 inline-flex items-center justify-center rounded-full text-on-surface-variant hover:bg-on-surface/8 active:bg-on-surface/12 transition-colors duration-short3 ease-standard text-base leading-none shrink-0"
          title="Close"
        >
          ×
        </button>
      </div>

      <StudySection detail={detail} onChanged={onDetailChanged} />

      {sorted.length === 0 ? (
        <div className="text-body-sm text-on-surface-variant">No PGN headers available.</div>
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-label-md">
          {sorted.map((t) => (
            <div key={t.name} className="flex gap-2">
              <span className="text-on-surface-variant font-mono shrink-0 w-24 truncate" title={t.name}>{t.name}</span>
              <span className="text-on-surface break-all">{t.value || "—"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function GameBoard({ game, pgn: directPgn, moveSequence, onBackToPosition, onGameMutated, onEditingChange, onPositionChange, flipped: flippedProp, onFlippedChange, initialCursor, moveListHost, playRequest, onScratchChange, menuExtras, hintArrows = [], arrowControls, chapter, cursorRequest, onLineStep, reloadKey, onOpenProfile, onDrill }: Props) {
  // Where the moves go: the chapter's route, or the game's.
  const saveMoves = useCallback(
    (id: number, movetext: string) => (chapter ? chapter.save(movetext) : saveMovetextViaServer(id, movetext)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chapter?.id],
  );
  const saveMovesRef = useRef(saveMoves);
  saveMovesRef.current = saveMoves;
  const [detail, setDetail] = useState<GameDetail | null>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);
  // The board's DOM id, unique per mounted GameBoard. react-chessboard finds a
  // square by `#<id>-square-<sq>` with document.querySelector when it animates
  // a move, so two boards with one id fight over it — and the PGNs view keeps
  // its GameBoard mounted (hidden) while Analysis shows another. The hidden
  // board came first in the DOM, its squares measured 0 wide, and every move
  // on the Analysis board threw "Square width not found" (#283).
  const boardId = useRef(`game-board-${++boardInstances}`).current;
  const [pdfOpen, setPdfOpen] = useState<"print" | "save" | null>(null);
  const [detailsOpen, setDetailsOpen] = useState<boolean>(
    () => localStorage.getItem("gameDetailsOpen") === "1"
  );
  useEffect(() => {
    localStorage.setItem("gameDetailsOpen", detailsOpen ? "1" : "0");
  }, [detailsOpen]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Legacy flat state (for API-fetched games)
  const [fens, setFens] = useState<string[]>([]);
  const [moves, setMoves] = useState<MoveEntry[]>([]);

  // Annotated tree state
  const [annotatedGame, setAnnotatedGame] = useState<AnnotatedGame | null>(null);
  const [activeLine, setActiveLine] = useState<MoveNode[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([]);
  // Scratch line: the game's own tree, kept aside while a scratch line is on
  // screen, plus where that line branched off. null = no scratch line.
  const [scratch, setScratch] = useState<{ saved: AnnotatedGame; anchor: CursorPath } | null>(null);
  const [scratchPromotion, setScratchPromotion] = useState<{ from: string; to: string } | null>(null);
  const [keepingScratch, setKeepingScratch] = useState(false);
  // A cursor to restore after the next reload (set when a scratch line is kept).
  const pendingCursorRef = useRef<CursorPath | null>(null);

  const [currentIndex, setCurrentIndex] = useState(0);
  // Orientation is controlled when the host passes `flipped` (Analysis), local
  // otherwise (Games / Players / PGNs).
  const [localFlipped, setLocalFlipped] = useState(false);
  const flipped = flippedProp ?? localFlipped;
  function toggleFlipped() {
    const next = !flipped;
    if (onFlippedChange) onFlippedChange(next);
    else setLocalFlipped(next);
  }
  // The game whose PGN the board is currently showing. Stays null while a new
  // game loads, so we never attribute the outgoing game's position to it.
  const [loadedGameId, setLoadedGameId] = useState<number | null>(null);
  // Tracks whether the one-click pointer button is currently held. We need
  // this explicitly because `gestureActive` stays true between release and
  // the DB fetch landing (silent wait), and pointermove after that release
  // would otherwise overwrite the just-committed flag.
  const oneClickPressedRef = useRef(false);
  // Graphical-annotation drawing gesture (Ctrl+click/drag while editing).
  const drawingRef = useRef<{ from: string } | null>(null);
  const [drawPreview, setDrawPreview] = useState<{ from: string; to: string; color: string } | null>(null);
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [moveListWidth, setMoveListWidth] = useState(() => {
    const saved = localStorage.getItem("moveListWidth");
    return saved ? Number(saved) : 208;
  });
  useEffect(() => { localStorage.setItem("moveListWidth", String(moveListWidth)); }, [moveListWidth]);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(new Set());
  const [partialNodes, setPartialNodes] = useState<Set<string>>(new Set());
  // null = auto-fit the annotation content (default); a number (em) is an
  // explicit height set by dragging the divider.
  // The comment panel under the board (the editor's, and the current move's
  // comment while viewing): its height in em, kept — in view mode a fixed
  // height, so the board does not resize from move to move.
  const [annotationPanelHeight, setAnnotationPanelHeight] = useState<number | null>(() => {
    const v = Number(localStorage.getItem("boardCommentHeightEm"));
    return Number.isFinite(v) && v >= 6 ? v : null;
  });
  useEffect(() => {
    if (annotationPanelHeight != null) localStorage.setItem("boardCommentHeightEm", String(annotationPanelHeight));
  }, [annotationPanelHeight]);
  const annotationPanelRef = useRef<HTMLDivElement>(null);
  const panelDragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  // Variation choice modal
  const [varChoice, setVarChoice] = useState<{
    choices: { label: string; line: MoveNode[]; index: number }[];
    selected: number;
  } | null>(null);

  // Inline moves editor (state + handlers + overlay UI live in MovesEditor.tsx)
  const pendingFocusIndexRef = useRef<number | null>(null);
  // A game on the Study board, its moves or comments saved: moved on, if one
  // says so — To analyse → Analysed myself; Add comments (its training has
  // been) → Done. Asked once a game, while the app is open.
  const studyDetailRef = useRef(detail);
  studyDetailRef.current = detail;
  const studyAskedRef = useRef<Set<number>>(new Set());
  const offerStudyStep = () => {
    const d = studyDetailRef.current;
    if (chapter || !d || d.id !== game.id || studyAskedRef.current.has(d.id)) return;
    const ask = d.study_stage === "analyse"
      ? { q: "Mark this game as analysed by yourself on the Analysis page?", stage: "analysed" as const }
      : d.study_stage === "comments"
      ? { q: `Are the training's comments${d.study?.trainer ? ` (${d.study.trainer})` : ""} all in? The game then goes to Done on the Analysis page.`, stage: "done" as const }
      : null;
    if (!ask) return;
    studyAskedRef.current.add(d.id);
    if (!window.confirm(ask.q)) return;
    void setStudy(d.id, { stage: ask.stage })
      .then(() => setDetailReloadKey((k) => k + 1))
      .catch((e) => setError(`Not moved on the Analysis page: ${e instanceof Error ? e.message : String(e)}`));
  };
  const movesEditor = useMovesEditor({
    gameId: game.id,
    save: chapter ? chapter.save : undefined,
    onSaved: (focusIndex) => {
      pendingFocusIndexRef.current = focusIndex;
      setDetailReloadKey((k) => k + 1);
      onGameMutated?.();
      offerStudyStep();
    },
  });

  // Auto-save on game switch: if the user navigates away while editing, fire
  // the same set-moves call against the *previous* game and exit edit mode.
  // Fire-and-forget so the new game can load without UI block. The editor's
  // ref keeps its latest state available even after the parent rerenders
  // with a new game.id.
  const editorRef = useRef(movesEditor);
  editorRef.current = movesEditor;

  // Tell the host when we're editing so it can suspend list arrow-key nav.
  useEffect(() => {
    onEditingChange?.(movesEditor.active);
    return () => onEditingChange?.(false);
  }, [movesEditor.active, onEditingChange]);

  const prevGameIdRef = useRef<number | null>(null);
  // The previous document's save, for the autosave when it is switched away.
  const prevSaveRef = useRef(saveMoves);
  useEffect(() => {
    const prevId = prevGameIdRef.current;
    const prevSave = prevSaveRef.current;
    prevGameIdRef.current = game.id;
    prevSaveRef.current = saveMovesRef.current;
    if (prevId === null || prevId === game.id) return;
    const ed = editorRef.current;
    if (ed.active && ed.dirty && ed.game) {
      const movetext = serializeMovetext(ed.game);
      ed.cancel();
      prevSave(prevId, movetext).then((res) => {
        if (!res.ok) {
          // Surface enough to debug, without blocking the new game's UI.
          // eslint-disable-next-line no-console
          console.error(`Autosave on game switch (game ${prevId}) failed: ${res.error}`);
        } else {
          onGameMutated?.();
        }
      });
    }
  }, [game.id, onGameMutated]);

  // Also flush on unmount: switching to another page (PGNs / Home / Maintenance)
  // unmounts this GameBoard entirely rather than just changing game.id, so the
  // effect above never runs. Without this, in-progress edits would be lost.
  // It's an in-app view switch (not a window reload), so the async save still
  // completes after unmount.
  const onGameMutatedRef = useRef(onGameMutated);
  onGameMutatedRef.current = onGameMutated;
  useEffect(() => {
    return () => {
      const ed = editorRef.current;
      const id = prevGameIdRef.current;
      if (id != null && ed.active && ed.dirty && ed.game) {
        const movetext = serializeMovetext(ed.game);
        prevSaveRef.current(id, movetext).then((res) => {
          if (!res.ok) {
            // eslint-disable-next-line no-console
            console.error(`Autosave on unmount (game ${id}) failed: ${res.error}`);
          } else {
            onGameMutatedRef.current?.();
          }
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const boardContainerRef = useRef<HTMLDivElement>(null);
  const [squareSize, setSquareSize] = useState(480);
  const moveSequenceRef = useRef(moveSequence);
  moveSequenceRef.current = moveSequence;
  // Read through a ref: the host feeds this from state the board itself drives,
  // so reacting to it would fight the user's navigation. Only the load applies it.
  const initialCursorRef = useRef(initialCursor);
  initialCursorRef.current = initialCursor;

  const useAnnotated = annotatedGame !== null;

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: moveListWidth };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - ev.clientX;
      setMoveListWidth(Math.max(208, dragRef.current.startWidth + delta));
    };
    const onUp = () => {
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, [moveListWidth]);

  const handlePanelDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const emSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
    // Start the drag from the currently-rendered height (the auto-fit height
    // when no explicit height has been set yet).
    const measured = annotationPanelRef.current
      ? annotationPanelRef.current.getBoundingClientRect().height / emSize
      : 9;
    const startHeight = annotationPanelHeight ?? measured;
    panelDragRef.current = { startY: e.clientY, startHeight };
    const onMove = (ev: MouseEvent) => {
      if (!panelDragRef.current) return;
      const deltaEm = (panelDragRef.current.startY - ev.clientY) / emSize;
      setAnnotationPanelHeight(Math.max(6, panelDragRef.current.startHeight + deltaEm));
    };
    const onUp = () => {
      panelDragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  }, [annotationPanelHeight]);

  useLayoutEffect(() => {
    const el = boardContainerRef.current;
    if (!el) return;
    function measure() {
      const rect = el!.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0)
        setSquareSize(fitBoard(rect, 16));
    }
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [detail]);

  // Fetch game detail (or use direct PGN)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFens([]);
    setMoves([]);
    setCurrentIndex(0);
    setAnnotatedGame(null);
    setActiveLine([]);
    setActiveIndex(0);
    setBreadcrumbs([]);
    setScratch(null);
    setScratchPromotion(null);
    setLoadedGameId(null);

    function applyDetail(data: GameDetail) {
      if (cancelled) return;
      setDetail(data);
      setLoadedGameId(game.id);
      if (data.pgn) {
        try {
          const tree = parsePgnTree(data.pgn);
          setAnnotatedGame(tree);
          setActiveLine(tree.mainLine);
          setActiveIndex(0);

          // Post-save focus takes precedence: keep the user on the last move
          // they just entered rather than snapping to the starting position.
          const pendingFocus = pendingFocusIndexRef.current;
          pendingFocusIndexRef.current = null;
          // A kept scratch line asks for its own last move, by path.
          const pendingCursor = pendingCursorRef.current;
          pendingCursorRef.current = null;
          const kept = pendingCursor ? resolvePathSafe(tree.mainLine, pendingCursor.steps) : null;
          if (kept) {
            setActiveLine(kept.line);
            setBreadcrumbs(kept.breadcrumbs);
            setActiveIndex(Math.max(0, Math.min(pendingCursor!.index, kept.line.length)));
            setLoading(false);
            return;
          }
          // Then a cursor the host wants restored (the Analysis tab we're
          // returning to), which outranks move_number — that only says where
          // the game was *opened* from.
          const restored = pendingFocus == null ? resolveInitialCursor(tree) : null;
          if (pendingFocus != null) {
            setActiveIndex(Math.max(0, Math.min(pendingFocus, tree.mainLine.length)));
          } else if (restored) {
            setActiveLine(restored.line);
            setBreadcrumbs(restored.breadcrumbs);
            setActiveIndex(restored.index);
          } else if (game.move_number != null) {
            setActiveIndex(Math.min(game.move_number, tree.mainLine.length));
          } else {
            const seq = moveSequenceRef.current;
            if (seq && seq.length > 0) {
              let target = 0;
              for (let i = 0; i < Math.min(seq.length, tree.mainLine.length); i++) {
                if (tree.mainLine[i].san === seq[i]) target = i + 1;
                else break;
              }
              setActiveIndex(target);
            }
          }
        } catch {
          // Fallback to legacy parser for malformed PGNs
          const { fens, moves } = buildGame(data.pgn);
          setFens(fens);
          setMoves(moves);
          applyLegacyIndex(fens, moves);
        }
      }
      setLoading(false);
    }

    /** The host's cursor resolved against the freshly parsed tree, or null when
     *  there is none or the moves have changed under it (a variation it named
     *  is gone). A cursor at the start of the main line is still a cursor: the
     *  user rewound there deliberately, and it must not be overridden. */
    function resolveInitialCursor(tree: AnnotatedGame) {
      const want = initialCursorRef.current;
      if (!want) return null;
      const resolved = resolvePathSafe(tree.mainLine, want.steps);
      if (!resolved) return null;
      return { ...resolved, index: Math.max(0, Math.min(want.index, resolved.line.length)) };
    }

    function applyLegacyIndex(fens: string[], moves: MoveEntry[]) {
      const want = initialCursorRef.current;
      if (want && want.steps.length === 0) {
        setCurrentIndex(Math.max(0, Math.min(want.index, fens.length - 1)));
      } else if (game.move_number != null) {
        setCurrentIndex(Math.min(game.move_number, fens.length - 1));
      } else {
        const seq = moveSequenceRef.current;
        if (seq && seq.length > 0) {
          let target = 0;
          for (let i = 0; i < Math.min(seq.length, moves.length); i++) {
            if (moves[i].san === seq[i]) target = i + 1;
            else break;
          }
          setCurrentIndex(target);
        }
      }
    }

    if (directPgn) {
      applyDetail({
        id: game.id,
        white: game.white,
        black: game.black,
        white_fide_id: null,
        black_fide_id: null,
        white_elo: game.white_elo,
        black_elo: game.black_elo,
        event: game.event,
        date: game.date,
        result: game.result,
        eco: game.eco,
        move_count: game.move_count,
        pgn: directPgn,
        visibility: null,
        collections: [],
        deleted_at: null,
      });
    } else {
      // Cache-bust on detailReloadKey so the webview always hits a freshly
       // respawned chess-db serve after a writer (set-moves / set-headers /
      // soft-delete) — otherwise a stale 200 would mask the new pgn.
      // A repertoire chapter (#327) comes from its own route, as a detail
      // with the chapter's names in place of the players'.
      const url = chapter ? `/api/repertoire/chapters/${chapter.id}?_=${detailReloadKey}` : `/api/games/${game.id}?_=${detailReloadKey}`;
      fetch(url, { cache: "no-store" })
        .then((r) => {
          if (!r.ok) throw new Error(`Server error ${r.status}`);
          return r.json() as Promise<GameDetail | { name: string; pgn: string; book: { name: string } }>;
        })
        .then((d) => applyDetail("book" in d ? {
          id: game.id, white: d.name, black: d.book.name, white_fide_id: null, black_fide_id: null, white_elo: null, black_elo: null,
          event: d.book.name, date: null, result: null, eco: null, move_count: null, pgn: d.pgn, visibility: null, collections: [], deleted_at: null,
        } : d))
        .catch((e) => {
          if (!cancelled) {
            setError(e.message);
            setLoading(false);
          }
        });
    }

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.id, directPgn, detailReloadKey, chapter?.id, reloadKey]);

  // ── Navigation helpers ──────────────────────────────────────────────────

  const currentFen = useMemo(() => {
    if (movesEditor.active) return movesEditor.fen;
    if (useAnnotated) {
      if (activeIndex === 0) return annotatedGame!.startFen;
      return activeLine[activeIndex - 1]?.fen ?? annotatedGame!.startFen;
    }
    return fens[currentIndex] ?? "start";
  }, [movesEditor.active, movesEditor.fen, useAnnotated, annotatedGame, activeLine, activeIndex, fens, currentIndex]);

  // Serializable form of the cursor (line descent + index), so the host can put
  // the board back on this exact node — variations included — after a reload.
  const cursor = useMemo<CursorPath>(() => {
    if (!useAnnotated || !annotatedGame) return { steps: [], index: currentIndex };
    return { steps: pathSteps(annotatedGame.mainLine, activeLine) ?? [], index: activeIndex };
  }, [useAnnotated, annotatedGame, activeLine, activeIndex, currentIndex]);

  // What the host remembers for this tab. A scratch line is gone by the time
  // the tab comes back, so its cursor would not resolve — report where the
  // line branched off instead. The FEN still follows the scratch position, so
  // the Reference / Games / Engine panels track what is on the board.
  const reportedCursor = scratch ? scratch.anchor : cursor;

  // How the position on the board arose — the game's start and the moves to
  // it, scratch moves included — so an engine can see repetitions. Not while
  // the moves editor is open: its tree is the one being changed.
  const history = useMemo<EngineHistory | undefined>(() => {
    if (movesEditor.active) return undefined;
    if (useAnnotated && annotatedGame) {
      return { startFen: annotatedGame.startFen, sans: sansToCursor(breadcrumbs, activeLine, activeIndex), line: sansToCursor(breadcrumbs, activeLine, activeLine.length) };
    }
    return { startFen: fens[0] ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", sans: moves.slice(0, currentIndex).map((m) => m.san), line: moves.map((m) => m.san) };
  }, [movesEditor.active, useAnnotated, annotatedGame, breadcrumbs, activeLine, activeIndex, fens, moves, currentIndex]);

  useEffect(() => {
    if (loadedGameId !== game.id) return;   // still loading — the FEN is the previous game's
    onPositionChange?.(currentFen, game.id, reportedCursor, history);
  }, [currentFen, reportedCursor, loadedGameId, game.id, onPositionChange, history]);

  // ── Scratch line ────────────────────────────────────────────────────────
  // Moves played on the board (or clicked in the Reference / Engine panels)
  // outside edit mode. The tree on screen becomes a clone carrying them as
  // `scratch` nodes, while the game's own tree waits in `scratch.saved` and
  // comes back the moment the line is left — like pushing the pieces around on
  // a physical board and then setting the position back up.
  const scratchActive = scratch !== null;
  useEffect(() => { onScratchChange?.(scratchActive); }, [scratchActive, onScratchChange]);

  /** Play one move as a scratch move. Returns false when it is illegal (the
   *  board then snaps the piece back) or when the tree can't take it. */
  const playScratch = useCallback((move: ScratchMove): boolean => {
    if (!useAnnotated || !annotatedGame || movesEditor.active) return false;
    const next = appendScratchMove(annotatedGame, cursor, move);
    if (!next) return false;
    const at = resolvePathSafe(next.game.mainLine, next.cursor.steps);
    if (!at) return false;
    // A move the game already has: only go on to it.
    if (!next.followed) {
      setScratch((prev) => prev ?? { saved: annotatedGame, anchor: cursor });
      setAnnotatedGame(next.game);
    }
    setActiveLine(at.line);
    setBreadcrumbs(at.breadcrumbs);
    setActiveIndex(next.cursor.index);
    return true;
  }, [useAnnotated, annotatedGame, movesEditor.active, cursor]);

  /** Forget the scratch line and put the game's own tree back, landing on
   *  `target` when that still resolves without the scratch moves, or else
   *  where the line branched off. */
  const discardScratch = useCallback((target?: CursorPath) => {
    if (!scratch) return;
    const { saved, anchor } = scratch;
    const wanted = target ? resolvePathSafe(saved.mainLine, target.steps) : null;
    const at = wanted && target!.index <= wanted.line.length
      ? { ...wanted, index: target!.index }
      : (() => {
          const back = resolvePathSafe(saved.mainLine, anchor.steps);
          return back ? { ...back, index: Math.min(anchor.index, back.line.length) } : null;
        })();
    setScratch(null);
    setScratchPromotion(null);
    setAnnotatedGame(saved);
    if (at) {
      setActiveLine(at.line);
      setBreadcrumbs(at.breadcrumbs);
      setActiveIndex(at.index);
    }
  }, [scratch]);

  /** Write the scratch line into the game as an ordinary variation. */
  const keepScratch = useCallback(async () => {
    if (!scratch || !annotatedGame) return;
    setKeepingScratch(true);
    const result = await saveMoves(game.id, serializeMovetext(clearScratchMarks(annotatedGame)));
    setKeepingScratch(false);
    if (!result.ok) { setError(`Couldn't keep the line: ${result.error}`); return; }
    // Reload from the server, landing on the move the line ended on — it is a
    // move of the game now, so the same path resolves against the fresh tree.
    pendingCursorRef.current = cursor;
    setScratch(null);
    setDetailReloadKey((k) => k + 1);
    onGameMutated?.();
  }, [scratch, annotatedGame, game.id, cursor, onGameMutated, saveMoves]);

  // A cursor the host asks for (a line picked in the Lines panel; where the
  // line left a chapter, from the Repertoire tab).
  useEffect(() => {
    if (!cursorRequest || !annotatedGame || movesEditor.active) return;
    const want = cursorRequest.along
      ? cursorAlong(annotatedGame, cursorRequest.along.sans, cursorRequest.along.ply)
      : cursorRequest.cursor;
    if (!want) return;
    const r = resolvePathSafe(annotatedGame.mainLine, want.steps);
    if (!r) return;
    const index = Math.max(0, Math.min(want.index, r.line.length));
    // Within a trial line's own moves it stays: only the board moves.
    const inScratch = !!r.line[index - 1]?.scratch;
    if (scratch && !inScratch) { discardScratch({ steps: want.steps, index }); return; }
    setActiveLine(r.line);
    setBreadcrumbs(r.breadcrumbs);
    setActiveIndex(index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorRequest?.seq]);

  /** A piece dropped outside edit mode: play it as a scratch move, asking
   *  which piece first when it is a promotion. */
  const tryScratchDrop = useCallback((from: string, to: string): boolean => {
    if (!useAnnotated || movesEditor.active) return false;
    if (playScratch({ from, to })) return true;
    // Illegal as it stands, but legal as a promotion → ask which piece.
    const asQueen = new Chess(currentFen).moves({ verbose: true })
      .some((m) => m.from === from && m.to === to && m.promotion);
    if (asQueen) { setScratchPromotion({ from, to }); return true; }
    return false;
  }, [useAnnotated, movesEditor.active, playScratch, currentFen]);

  /** Click-to-move outside edit mode — the editor's own (useClickToMove):
   *  click a piece then its square, or only the square. The moves go into a
   *  scratch line. */
  const scratchCtm = useClickToMove({
    active: useAnnotated && !movesEditor.active,
    fen: currentFen,
    blocked: !!scratchPromotion,
    tryMove: tryScratchDrop,
    resetKey: [currentFen, scratchPromotion, movesEditor.active],
  });
  /** The board's click-to-move: the editor's while editing, else the scratch one. */
  const ctm = movesEditor.active ? movesEditor : scratchCtm;
  const oneClick = oneClickPointer(ctm, flipped, oneClickPressedRef);

  /** Leave the editor without saving, but stay on the position being looked
   *  at: the moves of the current line that the game doesn't hold come back as
   *  a scratch line. Discarding an edit should not move the board somewhere
   *  else — only take back what was about to be written. */
  const cancelEditing = useCallback(() => {
    const base = scratch ? scratch.saved : annotatedGame;
    const sans = movesEditor.game
      ? sansToCursor(movesEditor.breadcrumbs, movesEditor.activeLine, movesEditor.activeIndex)
      : [];
    movesEditor.cancel();
    if (!base) return;
    const replayed = replayAsScratch(base, sans);
    const at = replayed ? resolvePathSafe(replayed.game.mainLine, replayed.cursor.steps) : null;
    if (!replayed || !at) { discardScratch(); return; }
    setScratch(replayed.scratched ? { saved: base, anchor: replayed.anchor } : null);
    setScratchPromotion(null);
    setAnnotatedGame(replayed.game);
    setActiveLine(at.line);
    setBreadcrumbs(at.breadcrumbs);
    setActiveIndex(Math.min(replayed.cursor.index, at.line.length));
  }, [scratch, annotatedGame, movesEditor, discardScratch]);

  // Moves pushed down by the host (Reference row, Engine line). Played one by
  // one from the current position; a move that doesn't fit stops the line.
  const playRequestSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (!playRequest || playRequest.seq === playRequestSeqRef.current) return;
    playRequestSeqRef.current = playRequest.seq;
    if (!useAnnotated || !annotatedGame || movesEditor.active) return;
    let tree = annotatedGame;
    let at = cursor;
    let base: AnnotatedGame | null = null;
    for (const san of playRequest.sans) {
      const next = appendScratchMove(tree, at, { san });
      if (!next) break;
      if (base === null) base = tree;
      tree = next.game;
      at = next.cursor;
    }
    if (base === null) return;   // nothing playable
    const landed = resolvePathSafe(tree.mainLine, at.steps);
    if (!landed) return;
    setScratch((prev) => prev ?? { saved: base!, anchor: cursor });
    setAnnotatedGame(tree);
    setActiveLine(landed.line);
    setBreadcrumbs(landed.breadcrumbs);
    setActiveIndex(at.index);
  }, [playRequest, useAnnotated, annotatedGame, movesEditor.active, cursor]);

  // Pre-warm the position-moves cache as the user browses, so entering edit
  // mode and clicking on an empty square shows the right arrow without a
  // network round-trip. Skipped for "start" / empty placeholders.
  useEffect(() => {
    if (!currentFen || currentFen === "start") return;
    movesEditor.prefetchPositionMoves(currentFen);
  }, [currentFen, movesEditor.prefetchPositionMoves]);

  const currentMoveNode = useMemo(() => {
    if (useAnnotated && activeIndex > 0) return activeLine[activeIndex - 1];
    return null;
  }, [useAnnotated, activeLine, activeIndex]);

  // Whether the game has any comment at all: then the current move's comment
  // shows under the board while viewing.
  const hasComments = useMemo(() => {
    if (!annotatedGame) return false;
    if (annotatedGame.startComment) return true;
    const any = (line: MoveNode[]): boolean => line.some((n) => !!n.annotations.comment || !!n.preComment || n.variations.some(any));
    return any(annotatedGame.mainLine);
  }, [annotatedGame]);

  const maxIndex = useAnnotated ? activeLine.length : fens.length - 1;

  const goTo = useCallback((index: number) => {
    const clamped = Math.max(0, Math.min(index, maxIndex));
    // One step back in a scratch line takes back its last move, like on a
    // physical board; stepping anywhere else abandons the line — the moves
    // were never written down, so going away forgets them.
    if (scratch) {
      if (useAnnotated && annotatedGame && clamped === activeIndex - 1) {
        const back = dropLastScratchMove(annotatedGame, cursor);
        const at = back && resolvePathSafe(back.game.mainLine, back.cursor.steps);
        if (back && at) {
          setAnnotatedGame(back.game);
          setActiveLine(at.line);
          setBreadcrumbs(at.breadcrumbs);
          setActiveIndex(back.cursor.index);
          return;
        }
      }
      // Arrow-right at the end of the line clamps to where we already are —
      // that is not a step, so it must not throw the line away.
      if (clamped !== (useAnnotated ? activeIndex : currentIndex)) discardScratch({ steps: cursor.steps, index: clamped });
      return;
    }
    if (useAnnotated) setActiveIndex(clamped);
    else setCurrentIndex(clamped);
  }, [maxIndex, useAnnotated, scratch, discardScratch, cursor, activeIndex, currentIndex, annotatedGame]);

  const effectiveIndex = useAnnotated ? activeIndex : currentIndex;

  function handleNavigateToVariation(line: MoveNode[], index: number) {
    if (scratch && annotatedGame) {
      // The clicked move belongs to the tree currently on screen; address it by
      // path so it can be found again in the game's own tree.
      const steps = pathSteps(annotatedGame.mainLine, line);
      discardScratch(steps ? { steps, index } : undefined);
      return;
    }
    if (line !== activeLine) {
      if (annotatedGame) {
        // Build full breadcrumb path from main line to the target line
        const path = findPathToLine(annotatedGame.mainLine, line);
        if (path) {
          setBreadcrumbs(path);
        }
      }
      setActiveLine(line);
    }
    setActiveIndex(index);
  }

  function handleBackToMainLine() {
    if (scratch) { discardScratch(); return; }
    if (breadcrumbs.length > 0) {
      const bc = breadcrumbs[breadcrumbs.length - 1];
      setBreadcrumbs((prev) => prev.slice(0, -1));
      setActiveLine(bc.line);
      setActiveIndex(bc.index);
    }
  }

  // ── Variation collapse helpers ───────────────────────────────────────────

  function handleToggleCollapse(key: string) {
    if (collapsedNodes.has(key)) {
      // Collapsed → Expanded (also clear partial)
      setCollapsedNodes((prev) => { const next = new Set(prev); next.delete(key); return next; });
      setPartialNodes((prev) => { const next = new Set(prev); next.delete(key); return next; });
    } else if (partialNodes.has(key)) {
      // Partial → Expanded (show all siblings)
      setPartialNodes((prev) => { const next = new Set(prev); next.delete(key); return next; });
    } else {
      // Expanded → Collapsed
      setCollapsedNodes((prev) => { const next = new Set(prev); next.add(key); return next; });
      setPartialNodes((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  }

  function handleExpandAll() {
    setCollapsedNodes(new Set());
    setPartialNodes(new Set());
  }

  function handleCollapseAll() {
    if (!annotatedGame) return;
    const allKeys = collectAllKeys(annotatedGame.mainLine, "m");
    const pathKeys = new Set(collectPathKeys(activeLine, annotatedGame.mainLine, "m") ?? []);
    // Path nodes become partial (showing only on-path variation), rest become collapsed
    setCollapsedNodes(new Set(allKeys.filter(k => !pathKeys.has(k))));
    setPartialNodes(new Set(pathKeys));
  }

  function handleExpandSubVariations() {
    if (!annotatedGame) return;
    const prefix = findLinePrefix(activeLine, annotatedGame.mainLine, "m");
    if (!prefix) return;
    const keys = collectLineKeys(activeLine, prefix);
    setCollapsedNodes((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.delete(k);
      return next;
    });
  }

  function handleCollapseSubVariations() {
    if (!annotatedGame) return;
    const prefix = findLinePrefix(activeLine, annotatedGame.mainLine, "m");
    if (!prefix) return;
    const keys = collectLineKeys(activeLine, prefix);
    setCollapsedNodes((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
  }

  // Current navigation context — the variation-choice menu and arrow keys work
  // in both view mode (the viewer's cursor) and edit mode (the editor's cursor).
  function currentNav(): { line: MoveNode[]; index: number; goTo: (line: MoveNode[], index: number) => void } {
    if (movesEditor.active) {
      return {
        line: movesEditor.activeLine,
        index: movesEditor.activeIndex,
        goTo: (line, index) => {
          if (line !== movesEditor.activeLine) movesEditor.navigate(line, index);
          else movesEditor.setCursor(index);
        },
      };
    }
    return {
      line: activeLine,
      index: effectiveIndex,
      goTo: (line, index) => {
        if (line !== activeLine) handleNavigateToVariation(line, index);
        else setActiveIndex(index);
      },
    };
  }

  // Open the variation-choice menu for the move about to be played (the move at
  // the cursor that owns one or more variations).
  function openVarChoiceForNext() {
    const { line, index } = currentNav();
    const node = line[index];
    if (!node) return;

    function moveLabel(n: MoveNode): string {
      const num = getMoveNum(n);
      const prefix = n.color === "w" ? `${num}.` : `${num}...`;
      return prefix + n.san + nagsToString(n.annotations.nags);
    }

    const choices: { label: string; line: MoveNode[]; index: number }[] = [
      { label: moveLabel(node), line, index: index + 1 },
    ];
    for (const variation of node.variations) {
      if (variation.length > 0) {
        choices.push({ label: moveLabel(variation[0]), line: variation, index: 1 });
      }
    }
    setVarChoice({ choices, selected: 0 });
  }

  function confirmVarChoice() {
    if (!varChoice) return;
    const choice = varChoice.choices[varChoice.selected];
    currentNav().goTo(choice.line, choice.index);
    setVarChoice(null);
  }

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Never hijack keys while the user is typing in a text field (e.g. the
      // annotation comment box) — let arrows/Home/End/undo work natively there.
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      // Variation choice menu is open — handle it first so it works in both
      // view and edit mode.
      if (varChoice) {
        e.preventDefault();
        if (e.key === "ArrowUp") {
          setVarChoice({ ...varChoice, selected: Math.max(0, varChoice.selected - 1) });
        } else if (e.key === "ArrowDown") {
          setVarChoice({ ...varChoice, selected: Math.min(varChoice.choices.length - 1, varChoice.selected + 1) });
        } else if (e.key === "ArrowRight" || e.key === "Enter") {
          confirmVarChoice();
        } else if (e.key === "Escape" || e.key === "ArrowLeft") {
          setVarChoice(null);
        }
        return;
      }

      // Edit mode steals arrow keys for cursor navigation. Skip when an
      // overlay (divergence / promotion) is open so it can handle them.
      if (movesEditor.active && !movesEditor.pendingDivergence && !movesEditor.pendingPromotion) {
        // Ctrl/Cmd+Z = undo; Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y = redo.
        if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z") && !e.shiftKey) {
          if (movesEditor.canUndo) { e.preventDefault(); movesEditor.undo(); }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && ((e.key === "z" || e.key === "Z") && e.shiftKey || e.key === "y" || e.key === "Y")) {
          if (movesEditor.canRedo) { e.preventDefault(); movesEditor.redo(); }
          return;
        }
        // Ctrl/Cmd+Shift+Up/Down = promote / demote variation.
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "ArrowUp") {
          e.preventDefault(); if (movesEditor.canPromote) movesEditor.promoteVariation(); return;
        }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "ArrowDown") {
          e.preventDefault(); if (movesEditor.canDemote) movesEditor.demoteLine(); return;
        }
        if (e.key === "ArrowLeft")  {
          e.preventDefault();
          // At (or just inside) the start of a variation, step straight out to
          // the parent line — same as view mode.
          if (movesEditor.activeIndex <= 1 && movesEditor.breadcrumbs.length > 0) movesEditor.goBackToParent();
          else movesEditor.setCursor(Math.max(0, movesEditor.activeIndex - 1));
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          // If the next move has variations, offer the choice menu (like view mode).
          if (movesEditor.activeIndex < movesEditor.activeLine.length) {
            const nextNode = movesEditor.activeLine[movesEditor.activeIndex];
            if (nextNode.variations.length > 0) { openVarChoiceForNext(); return; }
          }
          movesEditor.setCursor(Math.min(movesEditor.activeLine.length, movesEditor.activeIndex + 1));
          return;
        }
        if (e.key === "ArrowUp")    { e.preventDefault(); movesEditor.setCursor(0); return; }
        if (e.key === "ArrowDown")  { e.preventDefault(); movesEditor.setCursor(movesEditor.activeLine.length); return; }
        if (e.key === "Escape")     { e.preventDefault(); cancelEditing(); return; }
        return;
      }

      if (e.key === "Escape" && scratch) { e.preventDefault(); discardScratch(); return; }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (useAnnotated && effectiveIndex <= 1 && breadcrumbs.length > 0) {
          handleBackToMainLine();
        } else {
          goTo(effectiveIndex - 1);
        }
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        // Check if the next move has variations — if so, show choice modal before advancing
        if (useAnnotated && effectiveIndex < activeLine.length) {
          const nextNode = activeLine[effectiveIndex]; // the move about to be played
          if (nextNode.variations.length > 0) {
            openVarChoiceForNext();
            return;
          }
        }
        // At the end of a line it stays there: ↓ goes on to the next line.
        goTo(effectiveIndex + 1);
      }
      // End: the end of the line the cursor is on — the variation, not the
      // game's main line.
      if (e.key === "End" && useAnnotated && !scratch) {
        e.preventDefault();
        goTo(activeLine.length);
      }
      // ↑ / ↓: a repertoire chapter's previous / next line.
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && useAnnotated && !scratch && onLineStep) {
        if (onLineStep(e.key === "ArrowUp" ? -1 : 1)) e.preventDefault();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [effectiveIndex, goTo, scratch, discardScratch, cancelEditing, varChoice, useAnnotated, activeLine, onLineStep, movesEditor.active, movesEditor.pendingDivergence, movesEditor.pendingPromotion, movesEditor.activeIndex, movesEditor.activeLine, movesEditor.breadcrumbs, movesEditor.canUndo, movesEditor.canRedo]);

  // ── Board annotations ──────────────────────────────────────────────────

  const lastMoveSquares: Record<string, React.CSSProperties> = {};
  const prevNode = useAnnotated
    ? (activeIndex > 0 ? activeLine[activeIndex - 1] : null)
    : null;

  if (useAnnotated && prevNode) {
    // Get the FEN before this move
    const prevFen = activeIndex >= 2 ? activeLine[activeIndex - 2].fen : annotatedGame!.startFen;
    try {
      const chess = new Chess();
      chess.load(prevFen);
      const verbose = chess.moves({ verbose: true });
      const played = verbose.find((m) => m.san === prevNode.san);
      if (played) {
        const highlight: React.CSSProperties = { background: "rgba(100, 160, 255, 0.35)" };
        lastMoveSquares[played.from] = highlight;
        lastMoveSquares[played.to] = highlight;
      }
    } catch { /* ignore */ }
  } else if (!useAnnotated && currentIndex > 0 && moves[currentIndex - 1]) {
    const chess = new Chess();
    const prevFen = fens[currentIndex - 1];
    chess.load(prevFen);
    const verbose = chess.moves({ verbose: true });
    const played = verbose.find((m) => m.san === moves[currentIndex - 1].san);
    if (played) {
      const highlight: React.CSSProperties = { background: "rgba(100, 160, 255, 0.35)" };
      lastMoveSquares[played.from] = highlight;
      lastMoveSquares[played.to] = highlight;
    }
  }

  // Editor highlight: selected square + legal-destination dots. Using a
  // radial-gradient on empty squares mirrors the standard "legal-move" hint
  // (small dot in the centre); on occupied squares we use an inset ring so
  // capturable pieces stay visible.
  const clickSquareStyles: Record<string, React.CSSProperties> = useMemo(() => {
    if (!ctm.active || !ctm.selectedSquare) return {};
    const styles: Record<string, React.CSSProperties> = {
      [ctm.selectedSquare]: { background: "rgba(255, 215, 0, 0.45)" },
    };
    let board: Chess | null = null;
    try { board = new Chess(movesEditor.active ? movesEditor.fen : currentFen); } catch { board = null; }
    for (const sq of ctm.legalDestinations) {
      const occupied = board ? !!board.get(sq as never) : false;
      styles[sq] = occupied
        ? { boxShadow: "inset 0 0 0 4px rgba(0,0,0,0.45)" }
        : { background: "radial-gradient(circle, rgba(0,0,0,0.35) 18%, transparent 22%)" };
    }
    return styles;
  }, [ctm.active, ctm.selectedSquare, ctm.legalDestinations, movesEditor.active, movesEditor.fen, currentFen]);

  // Last-move highlight while editing — same shading as view mode, computed
  // from the editor's own cursor (the viewer's is frozen during edit).
  const editorLastMoveSquares: Record<string, React.CSSProperties> = useMemo(() => {
    if (!movesEditor.active || !movesEditor.game || movesEditor.activeIndex < 1) return {};
    const line = movesEditor.activeLine;
    const node = line[movesEditor.activeIndex - 1];
    if (!node) return {};
    const prevFen = fenAt(movesEditor.game, movesEditor.breadcrumbs, line, movesEditor.activeIndex - 1);
    try {
      const chess = new Chess(prevFen);
      const played = chess.moves({ verbose: true }).find((m) => m.san === node.san);
      if (played) {
        const hl: React.CSSProperties = { background: "rgba(100, 160, 255, 0.35)" };
        return { [played.from]: hl, [played.to]: hl };
      }
    } catch { /* ignore */ }
    return {};
  }, [movesEditor.active, movesEditor.game, movesEditor.activeLine, movesEditor.activeIndex, movesEditor.breadcrumbs]);


  const annotationArrows: CalArrow[] = useMemo(() => {
    const source = useAnnotated && activeIndex === 0
      ? annotatedGame?.startAnnotations?.arrows
      : currentMoveNode?.annotations.arrows;
    return source ?? [];
  }, [useAnnotated, activeIndex, currentMoveNode, annotatedGame]);

  const annotationCircles: CslCircle[] = useMemo(() => {
    const source = useAnnotated && activeIndex === 0
      ? annotatedGame?.startAnnotations?.circles
      : currentMoveNode?.annotations.circles;
    return source ?? [];
  }, [useAnnotated, activeIndex, currentMoveNode, annotatedGame]);

  // Move-quality NAG badge for the current move (destination square + NAG),
  // for both view and edit mode. Uses the move just reached at the cursor.
  const moveNagBadge = useMemo<{ square: string; nag: number } | null>(() => {
    let node: MoveNode | null = null;
    let prevFen: string | null = null;
    if (movesEditor.active) {
      if (movesEditor.game && movesEditor.activeIndex >= 1) {
        const line = movesEditor.activeLine;
        node = line[movesEditor.activeIndex - 1] ?? null;
        if (node) prevFen = fenAt(movesEditor.game, movesEditor.breadcrumbs, line, movesEditor.activeIndex - 1);
      }
    } else if (useAnnotated && activeIndex >= 1) {
      node = activeLine[activeIndex - 1] ?? null;
      prevFen = activeIndex >= 2 ? activeLine[activeIndex - 2].fen : (annotatedGame?.startFen ?? null);
    }
    if (!node || !prevFen) return null;
    const nag = (node.annotations.nags ?? []).find((n) => n in NAG_BADGE_COLOR);
    if (nag === undefined) return null;
    try {
      const chess = new Chess(prevFen);
      const played = chess.moves({ verbose: true }).find((m) => m.san === node!.san);
      return played ? { square: played.to, nag } : null;
    } catch {
      return null;
    }
  }, [
    movesEditor.active, movesEditor.game, movesEditor.activeLine, movesEditor.activeIndex, movesEditor.breadcrumbs,
    useAnnotated, activeLine, activeIndex, annotatedGame,
  ]);

  // ── Render ─────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center text-on-surface-variant text-body-md bg-surface">
        Loading…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex-1 flex items-center justify-center text-error text-body-md bg-surface">
        {error}
      </div>
    );
  }

  if (!detail) return null;

  return (
    <div className="flex flex-1 overflow-hidden bg-surface">
      {/* Board area */}
      <div className="flex flex-col flex-1 overflow-hidden p-3 gap-3">
        {/* Game header */}
        <div className="shrink-0">
          {onBackToPosition && (
            <button
              onClick={onBackToPosition}
              className="text-body-sm text-on-surface-variant hover:text-on-surface transition-colors duration-short3 ease-standard mb-1.5 flex items-center gap-1"
            >
              ←{" "}
              <span className="font-mono">
                {moveSequence && moveSequence.length > 0
                  ? formatMoveSequence(moveSequence)
                  : "Starting position"}
              </span>
              <span className="ml-1 text-outline font-sans">[Tab]</span>
            </button>
          )}
          {chapter ? null /* in the banner below */ : (
            <>
              <div className="text-title-md text-on-surface flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{detail.white}{detail.white_elo ? ` (${detail.white_elo})` : ""}</span>
                <ProfileButton id={detail.white_id} name={detail.white} fideId={detail.white_fide_id} onOpen={onOpenProfile} />
                <span className="text-on-surface-variant">vs</span>
                <span>{detail.black}{detail.black_elo ? ` (${detail.black_elo})` : ""}</span>
                <ProfileButton id={detail.black_id} name={detail.black} fideId={detail.black_fide_id} onOpen={onOpenProfile} />
              </div>
              <div className="text-body-sm text-on-surface-variant mt-0.5 flex gap-2 items-center">
                {detail.event && <span>{detail.event}</span>}
                {detail.date && <span>{detail.date.slice(0, 10)}</span>}
                {detail.result && <span className="text-on-surface">{detail.result === "1/2-1/2" ? "½-½" : detail.result}</span>}
              </div>
            </>
          )}
        </div>

        {/* Action toolbar — always visible (when not in moves-editor mode), so
            the user doesn't need to expand Details to access game actions. */}
        {(() => {
          const bar = movesEditor.active ? null : (
          <GameActionsBar
            detail={detail}
            chapter={!!chapter}
            modelGame={!!chapter?.model}
            onExportPdf={() => setPdfOpen("save")}
            onPrint={() => setPdfOpen("print")}
            menuExtras={menuExtras}
            fen={currentFen}
            startFen={useAnnotated ? annotatedGame!.startFen : (fens[0] ?? "")}
            lineSans={useAnnotated ? sansToCursor(breadcrumbs, activeLine, activeLine.length) : moves.map((m) => m.san)}
            ply={useAnnotated ? sansToCursor(breadcrumbs, activeLine, activeIndex).length : currentIndex}
            onDetailChanged={() => { setDetailReloadKey((k) => k + 1); onGameMutated?.(); }}
            onDrill={onDrill}
            onStartEditMoves={() => {
              if (!annotatedGame) return;
              // A scratch line comes along into the edit: its moves become
              // ordinary moves of the session, to be saved with Done or thrown
              // away with Discard like anything else typed in there.
              if (scratch) {
                // The editor works on its own clone, so the viewer keeps the
                // scratch line as it was: if the edit is discarded, the line
                // goes with it (see the exit effect below).
                const carried = clearScratchMarks(annotatedGame);
                const at = resolvePathSafe(carried.mainLine, cursor.steps);
                if (at) movesEditor.start(carried, at.line, Math.min(cursor.index, at.line.length), at.breadcrumbs, true);
                            setScratchPromotion(null);
                return;
              }
              movesEditor.start(annotatedGame, activeLine, activeIndex, breadcrumbs);
            }}
            detailsOpen={detailsOpen}
            onToggleDetails={() => setDetailsOpen((o) => !o)}
            unsavedEdits={movesEditor.active && movesEditor.dirty}
          />
          );
          if (!chapter) return bar;
          // A repertoire chapter: one banner of at most two lines — its name
          // and book, the actions and the arrows' switches — leaving the
          // board and the comment under it the room.
          return (
            <div className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1 bg-surface-container rounded-lg px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="text-title-sm text-on-surface truncate" title={chapter.chapterName}>{chapter.chapterName}</div>
                <div className="text-label-sm text-on-surface-variant truncate">
                  {chapter.bookName} · repertoire as {chapter.color === "white" ? "White" : "Black"}
                </div>
              </div>
              {bar}
              {arrowControls}
            </div>
          );
        })()}

        {/* Details panel — purely informational, collapsible. Renders the
            soft-deleted banner, badges, and the full tag grid. A game's only:
            "open" is remembered for every board, and a repertoire chapter's
            headers are its own (no toggle there either). */}
        {detailsOpen && !movesEditor.active && !chapter && (
          <DetailsPanel
            detail={detail}
            onClose={() => setDetailsOpen(false)}
            onDetailChanged={() => { setDetailReloadKey((k) => k + 1); onGameMutated?.(); }}
          />
        )}

        {/* Edit-mode banner — M3 prominent banner using primary-container */}
        {movesEditor.active && (
          <div className="shrink-0 flex items-center gap-3 px-4 py-1.5 rounded-md bg-primary-container text-on-primary-container text-body-sm">
            <span className="flex-1 min-w-0">
              <span className="font-medium">Editing moves…</span>
            </span>
            {/* Text button on the container */}
            <button
              onClick={cancelEditing}
              disabled={movesEditor.saving}
              className="h-7 px-3 inline-flex items-center rounded-full text-on-primary-container text-label-md hover:bg-on-primary-container/10 active:bg-on-primary-container/15 disabled:opacity-50 transition-colors duration-short3 ease-standard"
              title="Exit without saving"
            >
              Discard
            </button>
            {/* Filled button — primary on container */}
            <button
              onClick={movesEditor.save}
              disabled={movesEditor.saving}
              className="h-7 px-4 inline-flex items-center rounded-full bg-primary text-on-primary text-label-md hover:brightness-110 active:brightness-95 disabled:opacity-50 transition-all duration-short3 ease-standard"
              title="Save and switch back to read-only"
            >
              {movesEditor.saving ? "Saving…" : "Done"}
            </button>
          </div>
        )}

        {/* The arrows' checkboxes in a row above the board, as on the Games
            page; the board scales to fit what is left. */}
        {arrowControls && !chapter && <div className="shrink-0 px-2 pb-1">{arrowControls}</div>}

        {/* Board */}
        <div ref={boardContainerRef} className="flex-1 min-h-0 min-w-0 overflow-hidden flex items-center justify-center relative">
          <div
            style={{ width: squareSize, height: squareSize, flexShrink: 0, position: "relative" }}
            onPointerDownCapture={(e) => {
              // Ctrl/Cmd + pointer starts a graphical-annotation gesture. Run in
              // the capture phase and stop propagation so react-chessboard never
              // begins a piece drag (works even when starting on an own piece).
              if (!movesEditor.active || !movesEditor.canDraw) return;
              if (!(e.ctrlKey || e.metaKey)) return;
              if (movesEditor.pendingDivergence || movesEditor.pendingPromotion) return;
              const sq = resolveSquareFromPointer(e, flipped);
              if (!sq) return;
              drawingRef.current = { from: sq };
              setDrawPreview({ from: sq, to: sq, color: movesEditor.drawColor });
              try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* no-op */ }
              e.stopPropagation();
              e.preventDefault();
            }}
            onPointerDown={(e) => oneClick.onPointerDown(e)}
            onPointerMove={(e) => {
              // Drawing gesture: track the hovered square for the live preview.
              if (drawingRef.current) {
                const sq = resolveSquareFromPointer(e, flipped);
                setDrawPreview({ from: drawingRef.current.from, to: sq ?? drawingRef.current.from, color: movesEditor.drawColor });
                return;
              }
              oneClick.onPointerMove(e);
            }}
            onPointerUp={(e) => {
              // Drawing gesture: same square → circle, different → arrow.
              if (drawingRef.current) {
                const from = drawingRef.current.from;
                drawingRef.current = null;
                setDrawPreview(null);
                const sq = resolveSquareFromPointer(e, flipped);
                if (sq) {
                  if (sq === from) movesEditor.toggleCircle(from);
                  else movesEditor.toggleArrow(from, sq);
                }
                return;
              }
              oneClick.onPointerUp(e);
            }}
            onPointerCancel={() => {
              drawingRef.current = null;
              setDrawPreview(null);
              oneClick.onPointerCancel();
            }}
          >
            <BoardErrorBoundary>
            <Chessboard
              options={{
                id: boardId, // unique per instance — see `boardId`
                position: currentFen,
                boardOrientation: flipped ? "black" : "white",
                // Outside edit mode the pieces still move — into a scratch
                // line that the game never sees (see the scratch block above).
                allowDragging: movesEditor.active
                  ? !movesEditor.pendingDivergence && !movesEditor.pendingPromotion
                  : useAnnotated && !scratchPromotion,
                squareStyles: movesEditor.active
                  ? { ...editorLastMoveSquares, ...clickSquareStyles }
                  : { ...lastMoveSquares, ...clickSquareStyles },
                allowDrawingArrows: false,
                darkSquareStyle: { backgroundColor: "var(--color-board-game-dark)" },
                lightSquareStyle: { backgroundColor: "var(--color-board-game-light)" },
                boardStyle: { alignContent: "start" },
                onPieceDrop: ({ sourceSquare, targetSquare }) => {
                  if (!sourceSquare || !targetSquare) return false;
                  if (movesEditor.active) return movesEditor.tryMove(sourceSquare, targetSquare);
                  return tryScratchDrop(sourceSquare, targetSquare);
                },
                onSquareClick: ({ square }) => ctm.clickSquare(square),
              }}
            />
            </BoardErrorBoundary>
            {/* Database / engine arrows — fainter while the
                game's own arrows are on the board, which keep the stage. */}
            <HintArrowsOverlay
              arrows={hintArrows}
              flipped={flipped}
              size={squareSize}
              faint={movesEditor.active ? movesEditor.currentArrows.length > 0 : annotationArrows.length > 0}
            />
            {/* Custom annotation overlay (arrows + circles) in view mode */}
            {!movesEditor.active && (annotationArrows.length > 0 || annotationCircles.length > 0) && (
              <AnnotationOverlay
                arrows={annotationArrows}
                circles={annotationCircles}
                flipped={flipped}
                size={squareSize}
              />
            )}
            {/* Saved graphics on the current position while editing */}
            {movesEditor.active && (movesEditor.currentArrows.length > 0 || movesEditor.currentCircles.length > 0) && (
              <AnnotationOverlay
                arrows={movesEditor.currentArrows}
                circles={movesEditor.currentCircles}
                flipped={flipped}
                size={squareSize}
              />
            )}
            {/* Live preview of the arrow/circle being drawn */}
            {movesEditor.active && drawPreview && (
              <AnnotationOverlay
                arrows={drawPreview.from !== drawPreview.to ? [{ from: drawPreview.from, to: drawPreview.to, color: drawPreview.color }] : []}
                circles={drawPreview.from === drawPreview.to ? [{ square: drawPreview.from, color: drawPreview.color }] : []}
                flipped={flipped}
                size={squareSize}
              />
            )}
            {/* Move-quality NAG badge on the destination square */}
            {moveNagBadge && (
              <MoveNagBadge square={moveNagBadge.square} nag={moveNagBadge.nag} flipped={flipped} size={squareSize} />
            )}
            {/* One-click destination preview — shown while the pointer is held */}
            {ctm.active && ctm.previewMove && (
              <AnnotationOverlay
                arrows={[{
                  from: ctm.previewMove.from,
                  to: ctm.previewMove.to,
                  color: "rgba(56, 142, 60, 0.85)",
                }]}
                circles={[]}
                flipped={flipped}
                size={squareSize}
              />
            )}

            {/* A scratch pawn reaching the last rank asks the same way */}
            {!movesEditor.active && scratchPromotion && (
              <MovesEditorPromotionChooser
                side={currentFen.split(" ")[1] === "b" ? "b" : "w"}
                onPick={(piece) => {
                  const { from, to } = scratchPromotion;
                  setScratchPromotion(null);
                  playScratch({ from, to, promotion: piece });
                }}
                onCancel={() => setScratchPromotion(null)}
              />
            )}

            {/* Editor overlays */}
            {movesEditor.active && movesEditor.pendingPromotion && (
              <MovesEditorPromotionChooser
                side={movesEditor.sideToMove}
                onPick={movesEditor.commitPromotion}
                onCancel={movesEditor.cancelPromotion}
              />
            )}
            {movesEditor.active && movesEditor.pendingDivergence && (
              <MovesEditorDivergenceChoice
                san={movesEditor.pendingDivergence.san}
                droppedCount={movesEditor.activeLine.length - movesEditor.activeIndex}
                onNewVariation={movesEditor.commitNewVariation}
                onNewMainLine={movesEditor.commitNewMainLine}
                onOverwrite={movesEditor.commitOverwrite}
                onCancel={movesEditor.cancelDivergence}
              />
            )}
          </div>

          {pdfOpen && detail && (
        // A model game's players are in its PGN: the detail carries the
        // chapter's name and the book's in their place.
        <PrintDialog detail={chapter?.model && detail.pgn ? gameFromPgn(detail.pgn) : detail} flipped={flipped} primary={pdfOpen} onClose={() => setPdfOpen(null)} />
      )}
      {/* Variation choice menu — M3 menu surface (works in view & edit mode) */}
          {varChoice && (
            <div className="absolute inset-0 flex items-center justify-center z-20">
              <div className="bg-surface-container-high rounded-md shadow-xl py-2 min-w-40">
                {varChoice.choices.map((choice, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      const choice = varChoice.choices[i];
                      currentNav().goTo(choice.line, choice.index);
                      setVarChoice(null);
                    }}
                    className={`w-full text-left px-4 py-2 text-body-md font-mono whitespace-nowrap transition-colors duration-short3 ease-standard ${
                      i === varChoice.selected
                        ? "bg-secondary-container text-on-secondary-container"
                        : "text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12"
                    }`}
                  >
                    {choice.label}
                    {i === 0 && <span className="text-label-sm text-on-surface-variant ml-2 font-sans">(main)</span>}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Controls — swapped for editor toolbar when editing */}
        {/* A scratch line is on the board: keep it or let it go. It also goes
            by itself on any step back, so this bar is the only way to keep it. */}
        {!movesEditor.active && scratch && (
          <div className="shrink-0 flex items-center justify-center gap-2 px-2 py-1 text-label-md text-on-surface-variant">
            <span className="truncate">Trying moves — not saved</span>
            <button
              onClick={keepScratch}
              disabled={keepingScratch}
              className="h-7 px-3 rounded-full text-label-md text-primary hover:bg-primary/8 active:bg-primary/12 disabled:opacity-40 transition-colors duration-short3 ease-standard"
              title="Add these moves to the game as a variation"
            >
              {keepingScratch ? "Keeping…" : "Keep as variation"}
            </button>
            <button
              onClick={() => discardScratch()}
              className="h-7 px-3 rounded-full text-label-md text-on-surface-variant hover:bg-on-surface/8 active:bg-on-surface/12 transition-colors duration-short3 ease-standard"
              title="Forget these moves and go back to where the line started"
            >
              Discard
            </button>
          </div>
        )}
        {movesEditor.active ? (
          <MovesEditorToolbar editor={movesEditor} />
        ) : (
          <div className="shrink-0 flex items-center justify-center gap-1">
            {/* M3 icon buttons — circular with state-layer */}
            {(() => {
              const navBtn = "w-10 h-10 inline-flex items-center justify-center rounded-full text-on-surface hover:bg-on-surface/8 active:bg-on-surface/12 disabled:opacity-25 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors duration-short3 ease-standard";
              return (
                <>
                  <button onClick={() => goTo(0)} disabled={effectiveIndex === 0} className={navBtn} title="First move (↑)"><IconFirst /></button>
                  <button onClick={() => goTo(effectiveIndex - 1)} disabled={effectiveIndex === 0} className={navBtn} title="Previous move (←)"><IconPrev /></button>
                  <span className="text-label-md text-on-surface-variant font-mono w-24 text-center select-none">
                    {effectiveIndex === 0 || !currentMoveNode
                      ? "Start"
                      : `${getMoveNum(currentMoveNode)}${currentMoveNode.color === "w" ? "." : "..."}${currentMoveNode.san}${nagsToString(currentMoveNode.annotations.nags)}`}
                  </span>
                  <button onClick={() => goTo(effectiveIndex + 1)} disabled={effectiveIndex === maxIndex} className={navBtn} title="Next move (→)"><IconNext /></button>
                  <button onClick={() => goTo(maxIndex)} disabled={effectiveIndex === maxIndex} className={navBtn} title="Last move (↓)"><IconLast /></button>
                  <div className="w-px h-5 bg-outline-variant mx-2" />
                  <button onClick={toggleFlipped} className={navBtn} title="Flip board"><IconFlip /></button>
                </>
              );
            })()}
          </div>
        )}

        {/* The current move's comment while viewing — larger than in the move
            list, for replaying a line on the board: a variation's intro, then
            the move's comment; at the start, the game's own. Only for a game
            with comments; a fixed height (dragged as the editor's). */}
        {!movesEditor.active && useAnnotated && hasComments && (() => {
          const intro = activeIndex === 0 ? annotatedGame?.startComment : currentMoveNode?.preComment;
          const comment = activeIndex === 0 ? undefined : currentMoveNode?.annotations.comment;
          return (
            <div
              ref={annotationPanelRef}
              className="shrink-0 flex flex-col bg-surface-container-low rounded-md relative"
              style={{ height: `${annotationPanelHeight ?? 7}em` }}
            >
              <div
                onMouseDown={handlePanelDragStart}
                className="absolute left-0 right-0 top-0 h-1 cursor-row-resize hover:bg-primary/40 z-10 transition-colors duration-short3 ease-standard"
                title="Drag to resize"
              />
              <div className="flex-1 overflow-y-auto px-3 pb-2 pt-2 text-body-md leading-relaxed text-on-surface">
                {/* Nothing without a comment — the panel keeps its height,
                    so the board does not move. */}
                {intro && <p className="text-on-surface-variant">{intro}</p>}
                {comment && <p className={intro ? "mt-1" : ""}>{comment}</p>}
              </div>
            </div>
          );
        })()}

        {/* Annotation editor — only while editing. */}
        {movesEditor.active && (
          <div
            ref={annotationPanelRef}
            className="shrink-0 flex flex-col bg-surface-container-low rounded-md relative max-h-[45vh]"
            style={annotationPanelHeight != null ? { height: `${annotationPanelHeight}em` } : undefined}
          >
            {/* Drag handle */}
            <div
              onMouseDown={handlePanelDragStart}
              className="absolute left-0 right-0 top-0 h-1 cursor-row-resize hover:bg-primary/40 z-10 transition-colors duration-short3 ease-standard"
            />
            <div className="flex-1 overflow-y-auto px-3 pb-2 pt-2 text-body-md text-on-surface">
              <MovesEditorAnnotation editor={movesEditor} />
            </div>
          </div>
        )}
      </div>

      {/* Move list. Hosted in its own panel when the view provides one (Analysis),
          otherwise the inline sidebar with its own width and drag handle. */}
      {moveListHost
        ? createPortal(
            <div className="h-full flex flex-col bg-surface-container-low overflow-hidden py-2">
              {renderMoveListBody()}
            </div>,
            moveListHost,
          )
        : (
          <div
            className="shrink-0 flex flex-col bg-surface-container-low overflow-hidden py-2 relative"
            style={{ width: moveListWidth }}
          >
            {/* Drag handle — only meaningful for the inline sidebar; in a hosted
                panel the group's own divider does this job. */}
            <div
              onMouseDown={handleDragStart}
              className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/40 z-10 transition-colors duration-short3 ease-standard"
            />
            {renderMoveListBody()}
          </div>
        )}
    </div>
  );

  function renderMoveListBody() {
    return (
      <>
        {movesEditor.active ? (
          <MovesEditorMoveList editor={movesEditor} />
        ) : useAnnotated ? (
          <AnnotatedMoveList
            game={annotatedGame!}
            activeLine={activeLine}
            activeIndex={activeIndex}
            showAnnotations={showAnnotations}
            collapsedNodes={collapsedNodes}
            partialNodes={partialNodes}
            inSubVariation={breadcrumbs.length > 0}
            breadcrumbs={breadcrumbs}
            onNavigate={handleNavigateToVariation}
            onToggleCollapse={handleToggleCollapse}
            onExpandAll={handleExpandAll}
            onCollapseAll={handleCollapseAll}
            onExpandSubVariations={handleExpandSubVariations}
            onCollapseSubVariations={handleCollapseSubVariations}
            onToggleAnnotations={() => setShowAnnotations((v) => !v)}
                      offAware={!!chapter}
            result={chapter ? null : detail?.result}
          />
        ) : fens.length > 0 ? (
          <MoveList moves={moves} currentIndex={currentIndex} onSelect={goTo} />
        ) : (
          <div className="flex-1 flex items-center justify-center text-on-surface-variant text-body-md px-4 text-center">
            No PGN available
          </div>
        )}
      </>
    );
  }
}
