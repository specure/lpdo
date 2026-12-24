import { useState } from "react";
import { localToday, shortDate } from "../../lib/study";

// Scheduling a game for a training: the training's date and the trainer —
// the last trainer named filled in, the earlier ones offered as one types.

interface Props {
  /** What the game is, for the title ("Novák – Me"). */
  what: string;
  trainers: string[];
  /** The trainings ahead that games are scheduled for already: one tap
   *  puts this game there too. */
  upcoming?: { date: string; trainer: string }[];
  /** The date and trainer already set, when changing them. */
  date?: string | null;
  trainer?: string | null;
  onSave: (date: string, trainer: string) => Promise<void>;
  onClose: () => void;
}

export default function ScheduleDialog({ what, trainers, upcoming = [], date, trainer, onSave, onClose }: Props) {
  // A new one: the next training already planned, or today and the last trainer.
  const [day, setDay] = useState(date ?? upcoming[0]?.date ?? localToday());
  const [name, setName] = useState(trainer ?? upcoming[0]?.trainer ?? trainers[0] ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(day) && name.trim().length > 0;

  async function save() {
    if (!ok || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(day, name.trim());
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  const input = "w-full h-10 px-3 rounded-sm bg-surface-container text-body-md text-on-surface border border-outline/60 focus:border-primary focus:outline-none";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40" onClick={onClose}>
      <div className="bg-surface-container-high rounded-xl shadow-2xl w-[26rem] max-w-[92vw] p-6 space-y-4" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); if (e.key === "Enter") void save(); }}>
        <div>
          <h2 className="text-title-lg text-on-surface">Schedule for a training</h2>
          <div className="text-body-sm text-on-surface-variant truncate">{what}</div>
        </div>
        {upcoming.length > 0 && (
          <div>
            <div className="text-label-md text-on-surface-variant mb-1">Trainings ahead</div>
            <div className="flex flex-wrap gap-1.5">
              {upcoming.map((u) => {
                const on = u.date === day && u.trainer === name.trim();
                return (
                  <button key={`${u.date} ${u.trainer}`} onClick={() => { setDay(u.date); setName(u.trainer); }}
                    className={`h-7 px-3 rounded-full text-label-md border ${on ? "bg-secondary-container text-on-secondary-container border-transparent" : "border-outline/60 text-on-surface-variant hover:bg-on-surface/8"}`}>
                    {shortDate(u.date)} · {u.trainer}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <label className="block">
          <span className="block text-label-md text-on-surface-variant mb-1">Training date</span>
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className={input} autoFocus />
        </label>
        <label className="block">
          <span className="block text-label-md text-on-surface-variant mb-1">Trainer</span>
          <input type="text" list="lpdo-trainers" value={name} onChange={(e) => setName(e.target.value)} placeholder="IM …" className={input} />
          <datalist id="lpdo-trainers">
            {trainers.map((t) => <option key={t} value={t} />)}
          </datalist>
        </label>
        {error && <div className="text-body-sm text-error">{error}</div>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="h-10 px-4 rounded-full text-label-lg text-primary hover:bg-primary/8">Cancel</button>
          <button onClick={() => void save()} disabled={!ok || saving}
            className="h-10 px-5 rounded-full bg-primary text-on-primary text-label-lg disabled:opacity-50">{saving ? "Saving…" : "Schedule"}</button>
        </div>
      </div>
    </div>
  );
}
