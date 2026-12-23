import { useState } from "react";
import type { GameDetail } from "../../types";
import { addToStudy, setStudy, shortDate, stageMark } from "../../lib/study";

// A game's place on the Study board, in its Details: the steps it has been
// through (added, analysed, the training's date and trainer, done), or Add
// to study. The board itself moves it on; here only the plain steps.

export default function StudySection({ detail, onChanged }: { detail: GameDetail; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = detail.study;
  const stage = detail.study_stage;

  async function run(f: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await f();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const btn = "text-label-sm px-2 h-5 inline-flex items-center rounded-full border border-dashed border-outline text-on-surface-variant hover:bg-on-surface/8 disabled:opacity-50";
  if (detail.study === undefined) return null; // an older server
  if (!s || !stage) {
    return (
      <div className="flex items-center gap-2">
        <button onClick={() => void run(() => addToStudy([detail.id]))} disabled={busy} className={btn}
          title="Put it on the Analysis page, under To analyse">+ Add to analysis</button>
        {error && <span className="text-label-sm text-error">{error}</span>}
      </div>
    );
  }
  const steps = [
    `added ${shortDate(s.added_at)}`,
    s.analysed_at && `analysed myself ${shortDate(s.analysed_at)}`,
    s.training_date && `training ${shortDate(s.training_date)}${s.trainer ? ` with ${s.trainer}` : ""}`,
    s.done_at && `done ${shortDate(s.done_at)}`,
  ].filter(Boolean);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label-md text-on-surface-variant">Analysis</span>
        <span className={`text-label-sm px-2 h-5 inline-flex items-center rounded-full border ${stage === "done" ? "border-success/60 text-success" : "border-primary/60 text-primary"}`}>
          {stageMark(stage)}
        </span>
        {stage === "analyse" && (
          <button onClick={() => void run(() => setStudy(detail.id, { stage: "analysed" }))} disabled={busy} className={btn}>Analysed myself →</button>
        )}
        {stage === "comments" && (
          <button onClick={() => void run(() => setStudy(detail.id, { stage: "done" }))} disabled={busy} className={btn}
            title="The training's comments are in the game">Comments added ✓</button>
        )}
        {error && <span className="text-label-sm text-error">{error}</span>}
      </div>
      <div className="text-label-sm text-on-surface-variant">{steps.join(" · ")}</div>
    </div>
  );
}
