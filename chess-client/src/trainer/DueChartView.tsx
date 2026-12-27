// The moves due, ahead: for the books shown (Study all's moves, each once),
// how many are due now and how many more come due — hour by hour over the
// next 48 hours, or day by day over the next 30 — if nothing is studied
// meantime. A bar is the total due by its end: the part due before below,
// the part come due in its hour or day on top. Difficult moves wait in the
// backlog apart; new moves have no schedule yet and are not counted.

import { useMemo, useState } from "react";
import type { Card } from "./drill";

const HOUR = 60 * 60 * 1000;
type Range = "hours" | "days";

interface Bucket { end: number; label: string; added: number; total: number }

/** "14:00"; "Today", "Tomorrow", "Tue 29". */
const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
function dayLabel(end: number, i: number): string {
  if (i === 0) return "Today";
  if (i === 1) return "Tomorrow";
  return new Date(end - 1).toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
}
const ahead = (ms: number) => {
  const h = Math.round(ms / HOUR);
  return h < 48 ? `in ${h} h` : `in ${Math.round(h / 24)} days`;
};

/** The bars: the first "Now" (due already), then each hour (on the clock's
 *  hours) or each day (to midnight). */
function buckets(dues: number[], now: number, range: Range): Bucket[] {
  const ends: { end: number; label: string }[] = [];
  if (range === "hours") {
    const first = new Date(now); first.setMinutes(0, 0, 0);
    for (let i = 1; i <= 48; i++) { const end = first.getTime() + i * HOUR; ends.push({ end, label: clock(end) }); }
  } else {
    const d = new Date(now); d.setHours(0, 0, 0, 0);
    for (let i = 0; i < 30; i++) { d.setDate(d.getDate() + 1); const end = d.getTime(); ends.push({ end, label: dayLabel(end, i) }); }
  }
  const sorted = [...dues].sort((a, b) => a - b);
  let j = 0;
  const count = (upTo: number) => { while (j < sorted.length && sorted[j] <= upTo) j++; return j; };
  const out: Bucket[] = [{ end: now, label: "Now", added: 0, total: count(now) }];
  for (const e of ends) { const before = out[out.length - 1].total; const total = count(e.end); out.push({ ...e, added: total - before, total }); }
  return out;
}

export default function DueChartView({ onClose, keys, cards, books }: {
  onClose: () => void;
  /** The cards on the lines of the books shown, each once. */
  keys: Set<string>;
  cards: Record<string, Card>;
  books: number;
}) {
  const [range, setRange] = useState<Range>("hours");
  const [picked, setPicked] = useState<number | null>(null);
  const now = useMemo(() => Date.now(), []);
  const { dues, hard } = useMemo(() => {
    const dues: number[] = [];
    let hard = 0;
    for (const k of keys) {
      const c = cards[k];
      if (!c) continue;
      if (c.hard) hard++;
      else if (Number.isFinite(c.due)) dues.push(c.due);
    }
    return { dues, hard };
  }, [keys, cards]);
  const bars = useMemo(() => buckets(dues, now, range), [dues, now, range]);
  const most = Math.max(1, bars[bars.length - 1].total);
  const dueNow = bars[0].total;
  const within = (ms: number) => dues.filter((d) => d > now && d <= now + ms).length;
  const p = picked != null ? bars[picked] : null;

  return (
    <div className="h-full flex flex-col bg-surface text-on-surface">
      <div className="shrink-0 flex items-center gap-3 px-4 py-3 border-b border-outline/40">
        <h1 className="flex-1 text-title-md">Moves due</h1>
        <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary active:bg-primary/8">Close</button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="px-4 pt-3">
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-full border border-outline/40 overflow-hidden text-label-md" role="group" aria-label="Range">
              {([["hours", "48 hours"], ["days", "30 days"]] as const).map(([r, label]) => (
                <button key={r} onClick={() => { setRange(r); setPicked(null); }} aria-pressed={range === r}
                  className={`h-7 px-3 ${range === r ? "bg-secondary-container text-on-secondary-container" : "text-on-surface-variant"}`}>{label}</button>
              ))}
            </div>
            <span className="flex-1" />
            <span className="text-title-sm tabular-nums">{dueNow} due now</span>
          </div>
          <div className="mt-3 flex items-center gap-3 text-label-sm text-on-surface-variant">
            <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-chart-1" />Due before</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-chart-2" />Come due {range === "hours" ? "that hour" : "that day"}</span>
          </div>
          <div className="mt-1 text-label-md tabular-nums min-h-5">
            {p ? (picked === 0 ? `Now: ${p.total} due`
              : `${range === "hours" ? `By ${p.label}` : `${p.label}, by midnight`} (${ahead(p.end - now)}): ${p.total} due · +${p.added} ${range === "hours" ? "that hour" : "that day"}`)
              : <span className="text-on-surface-variant">Tap a bar for its figures</span>}
          </div>
          <div className="mt-2 h-40 flex items-end gap-[2px] border-b border-outline/40" role="img"
            aria-label={`Moves due, now and ${range === "hours" ? "hour by hour over the next 48 hours" : "day by day over the next 30 days"}; the figures are listed below`}>
            {bars.map((b, i) => {
              const h = (n: number) => `${(n / most) * 100}%`;
              const before = b.total - b.added;
              return (
                <button key={b.end} onClick={() => setPicked(i === picked ? null : i)}
                  className={`flex-1 h-full flex flex-col justify-end gap-[2px] ${picked === i ? "bg-on-surface/8" : ""}`}
                  aria-label={`${b.label}: ${b.total} due, ${b.added} more`}>
                  {b.added > 0 && <span className="block w-full rounded-t-[4px] bg-chart-2" style={{ height: h(b.added) }} />}
                  {before > 0 && <span className={`block w-full bg-chart-1 ${b.added > 0 ? "" : "rounded-t-[4px]"}`} style={{ height: h(before) }} />}
                </button>
              );
            })}
          </div>
          <div className="mt-1 flex justify-between text-label-sm text-on-surface-variant">
            <span>Now</span>
            <span>{range === "hours" ? "in 24 h" : bars[15].label}</span>
            <span>{range === "hours" ? "in 48 h" : bars[bars.length - 1].label}</span>
          </div>
        </div>
        <div className="px-4 py-3 space-y-0.5 text-body-sm">
          <div className="tabular-nums">Due now: {dueNow}</div>
          {([[3 * HOUR, "In 3 hours"], [12 * HOUR, "In 12 hours"], [24 * HOUR, "In 24 hours"], [7 * 24 * HOUR, "In 7 days"], [30 * 24 * HOUR, "In 30 days"]] as const).map(([ms, label]) => (
            <div key={label} className="tabular-nums">{label}: +{within(ms)} <span className="text-on-surface-variant">({dueNow + within(ms)} in all)</span></div>
          ))}
          <p className="pt-2 text-on-surface-variant">
            The {books} books shown, each move once, as Study all takes them — if nothing is studied meantime.
            {hard > 0 && <> Besides: {hard} difficult {hard === 1 ? "move" : "moves"} in the backlog.</>} New moves are not counted.
          </p>
        </div>
      </div>
    </div>
  );
}
