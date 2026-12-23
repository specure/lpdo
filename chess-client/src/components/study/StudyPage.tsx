// The Study board: one's games taken through an analysis, a card each —
// To analyse → Analysed myself → Scheduled (a training's date and trainer)
// → Add comments (the training has been) → Done (the last 30 days).
//
// Games come onto the board from the game lists (My games, Recent): Add to
// study. A card moves by dragging it to another column, or with its own
// buttons; a click opens the game on the Analysis board. Into Scheduled, the
// training's date and trainer are asked for; a card goes on to Add comments
// by itself when its training's day comes.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameSummary } from "../../types";
import { myColorIn } from "../MyStatsWidget";
import ScheduleDialog from "./ScheduleDialog";
import {
  COLUMNS, STUDY_CHANGED, getStudyBoard, removeFromStudy, setStudy, shortDate,
  type Stage, type StudyBoard, type StudyCard, type StudyMove,
} from "../../lib/study";

interface Props {
  /** Open games on the Analysis board. */
  onOpenGame: (games: GameSummary[]) => Promise<number>;
  /** To My games — where games are added from. */
  onMyGames?: () => void;
}

const summary = (c: StudyCard): GameSummary => ({
  id: c.id, white: c.white, black: c.black, white_elo: c.white_elo, black_elo: c.black_elo,
  event: c.event, date: c.date, result: c.result, eco: c.eco, move_count: null, opening_line: c.opening_line,
  my_color: myColorIn(c) ?? undefined,
});

/** "Novák – Me" or, with one's side known, "vs Novák" and the side. */
function players(c: StudyCard): { side: "white" | "black" | null; title: string } {
  const side = myColorIn(c);
  if (side === "white") return { side, title: `vs ${c.black}${c.black_elo ? ` (${c.black_elo})` : ""}` };
  if (side === "black") return { side, title: `vs ${c.white}${c.white_elo ? ` (${c.white_elo})` : ""}` };
  return { side, title: `${c.white} – ${c.black}` };
}

const resultText = (r: string | null) => (r === "1/2-1/2" ? "½-½" : r ?? "");

/** One's result: won, lost or drawn, when one's side is known. */
function outcome(c: StudyCard, side: "white" | "black" | null): "won" | "lost" | "drawn" | null {
  if (!side || !c.result) return null;
  if (c.result === "1/2-1/2") return "drawn";
  if (c.result === "1-0") return side === "white" ? "won" : "lost";
  if (c.result === "0-1") return side === "black" ? "won" : "lost";
  return null;
}

/** The column's own order: the oldest step first, Done's newest first. */
function ordered(stage: Stage, cards: StudyCard[]): StudyCard[] {
  const key = (c: StudyCard) =>
    stage === "analyse" ? c.added_at
      : stage === "analysed" ? c.analysed_at ?? c.added_at
      : stage === "scheduled" || stage === "comments" ? `${c.training_date ?? ""} ${c.trainer ?? ""}`
      : c.done_at ?? "";
  const sorted = [...cards].sort((a, b) => key(a).localeCompare(key(b)) || a.id - b.id);
  return stage === "done" ? sorted.reverse() : sorted;
}

export default function StudyPage({ onOpenGame, onMyGames }: Props) {
  const [board, setBoard] = useState<StudyBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A card being scheduled (or its training changed).
  const [scheduling, setScheduling] = useState<StudyCard | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<Stage | null>(null);

  const load = useCallback(async () => {
    try {
      setBoard(await getStudyBoard(allDone));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [allDone]);
  useEffect(() => { void load(); }, [load]);
  // Changed elsewhere (a game's Details, the lists): read again.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const on = () => void loadRef.current();
    window.addEventListener(STUDY_CHANGED, on);
    return () => window.removeEventListener(STUDY_CHANGED, on);
  }, []);
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 5000);
    return () => window.clearTimeout(t);
  }, [note]);

  const columns = useMemo(() => {
    const by = new Map<Stage, StudyCard[]>(COLUMNS.map((c) => [c.stage, []]));
    for (const c of board?.cards ?? []) by.get(c.stage)?.push(c);
    return COLUMNS.map((col) => ({ ...col, cards: ordered(col.stage, by.get(col.stage) ?? []) }));
  }, [board]);

  async function move(card: StudyCard, m: StudyMove) {
    try {
      await setStudy(card.id, m);
    } catch (e) {
      setNote(`Not moved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  async function takeOff(card: StudyCard) {
    if (!window.confirm(`Take “${card.white} – ${card.black}” off the Study board? Its dates and trainer are forgotten; the game itself stays.`)) return;
    try {
      await removeFromStudy(card.id);
    } catch (e) {
      setNote(`Not taken off: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  async function open(card: StudyCard) {
    const left = await onOpenGame([summary(card)]);
    if (left > 0) setNote("The Analysis board is full: close a game there first.");
  }

  /** A card dropped on a column, or sent there by a button. */
  function sendTo(card: StudyCard, stage: Stage) {
    if (stage === card.stage) return;
    if (stage === "scheduled") {
      setScheduling(card);
      return;
    }
    if (stage === "comments") {
      // Its training's day come: back from Done, the training kept. A card
      // without one is scheduled first.
      if (card.training_date && board && card.training_date <= board.today) void move(card, { stage: "scheduled" });
      else setScheduling(card);
      return;
    }
    void move(card, { stage });
  }

  /** The step a card's button takes it to. */
  const next = (c: StudyCard): { label: string; stage: Stage; title: string } | null => {
    switch (c.stage) {
      case "analyse": return { label: "Analysed →", stage: "analysed", title: "Analysed it yourself: on to Analysed myself" };
      case "analysed": return { label: "Schedule →", stage: "scheduled", title: "Submitted for a training: its date and trainer" };
      case "comments": return { label: "Comments added ✓", stage: "done", title: "The training's comments are in the game: Done" };
      default: return null;
    }
  };
  const back = (c: StudyCard): Stage | null =>
    c.stage === "analysed" ? "analyse"
      : c.stage === "scheduled" ? "analysed"
      : c.stage === "comments" ? "analysed"
      : c.stage === "done" ? (c.training_date ? "comments" : c.analysed_at ? "analysed" : "analyse")
      : null;

  const total = board?.cards.filter((c) => c.stage !== "done").length ?? 0;
  // The trainings ahead, soonest first: each date and trainer once.
  const upcoming = useMemo(() => {
    const seen = new Map<string, { date: string; trainer: string }>();
    for (const c of board?.cards ?? []) {
      if (c.stage === "scheduled" && c.training_date && c.trainer) seen.set(`${c.training_date} ${c.trainer}`, { date: c.training_date, trainer: c.trainer });
    }
    return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date) || a.trainer.localeCompare(b.trainer));
  }, [board]);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-surface-dim">
      <div className="shrink-0 px-4 py-3 flex items-center gap-3 border-b border-outline/40 bg-surface">
        <h1 className="text-title-lg text-on-surface">Study</h1>
        <span className="text-body-sm text-on-surface-variant">
          {board ? `${total} game${total === 1 ? "" : "s"} in progress` : ""}
        </span>
        {note && <span className="text-body-sm text-error truncate">{note}</span>}
        <span className="flex-1" />
        <label className="flex items-center gap-2 text-body-sm text-on-surface-variant cursor-pointer"
          title={`Done shows the last ${board?.done_days ?? 30} days; every finished game with this on`}>
          <input type="checkbox" checked={allDone} onChange={(e) => setAllDone(e.target.checked)} className="accent-primary" />
          All done games
        </label>
      </div>

      {error ? (
        <div className="p-6 text-body-md text-error">{error}</div>
      ) : !board ? (
        <div className="p-6 text-body-md text-on-surface-variant">Loading…</div>
      ) : (
        <div className="flex-1 min-h-0 overflow-x-auto">
          <div className="h-full grid gap-3 p-3" style={{ gridTemplateColumns: `repeat(${COLUMNS.length}, minmax(14rem, 1fr))` }}>
            {columns.map((col) => (
              <section key={col.stage}
                onDragOver={(e) => { if (dragging != null) { e.preventDefault(); setOver(col.stage); } }}
                onDragLeave={() => setOver((o) => (o === col.stage ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const card = board.cards.find((c) => c.id === dragging);
                  setDragging(null);
                  if (card) sendTo(card, col.stage);
                }}
                className={`min-h-0 flex flex-col rounded-lg bg-surface-container-low border transition-colors ${over === col.stage ? "border-primary" : "border-outline/30"}`}>
                <header className="shrink-0 px-3 py-2 border-b border-outline/30" title={col.hint}>
                  <div className="flex items-baseline gap-2">
                    <h2 className="text-title-sm text-on-surface">{col.title}</h2>
                    <span className="text-label-md text-on-surface-variant">{col.cards.length || ""}</span>
                  </div>
                  <div className="text-label-sm text-on-surface-variant truncate">
                    {col.stage === "done" && !allDone ? `The last ${board.done_days} days` : col.hint}
                  </div>
                </header>
                <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
                  {col.cards.length === 0 && (
                    <div className="px-1 py-2 text-body-sm text-on-surface-variant">
                      {col.stage === "analyse" ? (
                        <>None. Pick games in {onMyGames ? <button onClick={onMyGames} className="text-primary hover:underline">My games</button> : "My games"} and choose <b>Add to study</b> in the game's ⋯ menu or its Details.</>
                      ) : "—"}
                    </div>
                  )}
                  {col.cards.map((c, i) => {
                    // Scheduled and Add comments: the cards under their training.
                    const training = (col.stage === "scheduled" || col.stage === "comments") && c.training_date
                      ? `${shortDate(c.training_date, board.today)} · ${c.trainer ?? ""}` : null;
                    const prev = col.cards[i - 1];
                    const head = training && (!prev || prev.training_date !== c.training_date || prev.trainer !== c.trainer);
                    return (
                      <div key={c.id}>
                        {head && <div className="px-1 pt-1 pb-1 text-label-md text-on-surface-variant">{training}</div>}
                        <Card card={c} today={board.today} stage={col.stage}
                          next={next(c)} back={back(c)}
                          onOpen={() => void open(c)}
                          onSend={(s) => sendTo(c, s)}
                          onReschedule={() => setScheduling(c)}
                          onDone={() => void move(c, { stage: "done" })}
                          onRemove={() => void takeOff(c)}
                          onDragStart={() => setDragging(c.id)}
                          onDragEnd={() => { setDragging(null); setOver(null); }} />
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}

      {scheduling && board && (
        <ScheduleDialog
          what={`${scheduling.white} – ${scheduling.black}`}
          trainers={board.trainers}
          upcoming={upcoming}
          date={scheduling.training_date}
          trainer={scheduling.trainer}
          onSave={async (date, trainer) => { await setStudy(scheduling.id, { stage: "scheduled", training_date: date, trainer }); }}
          onClose={() => setScheduling(null)}
        />
      )}
    </div>
  );
}

function Card({ card: c, today, stage, next, back, onOpen, onSend, onReschedule, onDone, onRemove, onDragStart, onDragEnd }: {
  card: StudyCard;
  today: string;
  stage: Stage;
  next: { label: string; stage: Stage; title: string } | null;
  back: Stage | null;
  onOpen: () => void;
  onSend: (s: Stage) => void;
  onReschedule: () => void;
  onDone: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const { side, title } = players(c);
  const won = outcome(c, side);
  const when =
    stage === "analyse" ? `added ${shortDate(c.added_at, today)}`
      : stage === "analysed" ? `analysed ${shortDate(c.analysed_at, today)}`
      : stage === "done" ? `done ${shortDate(c.done_at, today)}${c.trainer ? ` · ${c.trainer}` : ""}`
      : null;
  const item = "w-full text-left px-3 py-1.5 text-body-sm text-on-surface hover:bg-on-surface/8";
  const backTitle: Partial<Record<Stage, string>> = { analyse: "Back to To analyse", analysed: "Back to Analysed myself", comments: "Back to Add comments" };
  return (
    <div draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(c.id)); onDragStart(); }} onDragEnd={onDragEnd}
      className="relative rounded-md bg-surface-container-high border border-outline/30 hover:border-outline/70 cursor-grab active:cursor-grabbing">
      <button onClick={onOpen} title="Open the game on the Analysis board" className="w-full text-left px-3 pt-2 pb-1.5">
        <div className="flex items-center gap-1.5 text-body-md text-on-surface">
          {side && <span aria-label={`You had ${side}`} title={`You had ${side}`}>{side === "white" ? "♔" : "♚"}</span>}
          <span className="truncate">{title}</span>
        </div>
        <div className="text-label-md text-on-surface-variant truncate">
          <span className={won === "won" ? "text-success" : won === "lost" ? "text-error" : ""}>{resultText(c.result)}</span>
          {c.eco ? ` · ${c.eco}` : ""}
          {c.date ? ` · ${shortDate(c.date.replace(/\?\?/g, "01"), today)}` : ""}
        </div>
        {c.event && <div className="text-label-sm text-on-surface-variant truncate">{c.event}</div>}
        {when && <div className="text-label-sm text-on-surface-variant mt-0.5">{when}</div>}
      </button>
      <div className="flex items-center gap-1 px-2 pb-2">
        {next && (
          <button onClick={() => onSend(next.stage)} title={next.title}
            className="h-7 px-2.5 rounded-full text-label-md bg-secondary-container text-on-secondary-container hover:brightness-110">{next.label}</button>
        )}
        <span className="flex-1" />
        <button onClick={() => setMenu((m) => !m)} aria-label="More" title="More"
          className="w-7 h-7 rounded-full text-on-surface-variant hover:bg-on-surface/8">⋯</button>
      </div>
      {menu && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
          <div className="absolute right-2 top-full -mt-1 z-20 min-w-48 py-1 rounded-md bg-surface-container-highest shadow-lg border border-outline/30"
            onClick={() => setMenu(false)}>
            <button className={item} onClick={onOpen}>Open in Analysis</button>
            {(stage === "scheduled" || stage === "comments") && <button className={item} onClick={onReschedule}>Change the date or trainer…</button>}
            {stage !== "done" && stage !== "comments" && <button className={item} onClick={onDone}>Done</button>}
            {stage === "analyse" && <button className={item} onClick={() => onSend("scheduled")}>Schedule without analysing…</button>}
            {back && <button className={item} onClick={() => onSend(back)}>{backTitle[back] ?? "Back"}</button>}
            <button className={`${item} text-error`} onClick={onRemove}>Take off the board…</button>
          </div>
        </>
      )}
    </div>
  );
}
