// The study log (studyLog.ts), shown: the last 30 days at a glance — a bar
// a day, the moves reviewed and the new ones — this week's figures and the
// days running; then the days, the newest first, each opened by book (a
// book's Study) and chapter (a drill). The day list is the chart's table.

import { useMemo, useState } from "react";
import { LOG_DAYS, localDay, logEntries, type LogEntry } from "./studyLog";

const DAY = 24 * 60 * 60 * 1000;

/** The figures of some sessions, summed. */
interface Sum { difficult: number; cleared: number; reviewed: number; fresh: number; right: number; wrong: number; active: number; rounds: number }
const sum = (es: LogEntry[]): Sum => es.reduce((s, e) => ({
  difficult: s.difficult + (e.difficult ?? 0), cleared: s.cleared + (e.cleared ?? 0),
  reviewed: s.reviewed + e.reviewed, fresh: s.fresh + e.fresh, right: s.right + e.right, wrong: s.wrong + e.wrong,
  active: s.active + e.active, rounds: s.rounds + e.rounds,
}), { difficult: 0, cleared: 0, reviewed: 0, fresh: 0, right: 0, wrong: 0, active: 0, rounds: 0 });

const minutes = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
};

/** "2 rounds · 8 difficult (6 cleared) · 90 reviewed · 30 new · 92% right · 38 min". */
function figures(s: Sum): string {
  const answered = s.right + s.wrong;
  return [
    s.rounds ? `${s.rounds} ${s.rounds === 1 ? "round" : "rounds"}` : null,
    s.difficult ? `${s.difficult} difficult (${s.cleared} cleared)` : null,
    `${s.reviewed} reviewed`,
    `${s.fresh} new`,
    answered ? `${Math.round((s.right / answered) * 100)}% right` : null,
    minutes(s.active),
  ].filter(Boolean).join(" · ");
}

/** "Today", "Yesterday", "Sat 19 Dec". */
function dayName(day: string): string {
  if (day === localDay()) return "Today";
  if (day === localDay(Date.now() - DAY)) return "Yesterday";
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

export default function StudyLogView({ onClose, difficult }: { onClose: () => void; /** Difficult moves left now (the backlog), across the books. */ difficult?: number }) {
  const entries = useMemo(() => logEntries(), []);
  const byDay = useMemo(() => {
    const m = new Map<string, LogEntry[]>();
    for (const e of entries) m.set(e.day, [...(m.get(e.day) ?? []), e]);
    return m;
  }, [entries]);
  // The last 30 days, the oldest first, for the bars.
  const days = useMemo(() => Array.from({ length: LOG_DAYS }, (_, i) => localDay(Date.now() - (LOG_DAYS - 1 - i) * DAY)), []);
  const sums = days.map((d) => sum(byDay.get(d) ?? []));
  const most = Math.max(1, ...sums.map((s) => s.reviewed + s.fresh));
  const week = sum(days.slice(-7).flatMap((d) => byDay.get(d) ?? []));
  const weekDays = days.slice(-7).filter((d) => byDay.has(d)).length;
  // The days running: back from today (or yesterday, today not begun yet).
  let running = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (byDay.has(days[i])) running++;
    else if (i === days.length - 1) continue;
    else break;
  }
  const [open, setOpen] = useState<string | null>(localDay());
  const [picked, setPicked] = useState<number | null>(null);

  return (
    <div className="h-full flex flex-col bg-surface text-on-surface">
      <div className="shrink-0 flex items-center gap-3 px-4 py-3 border-b border-outline/40">
        <h1 className="flex-1 text-title-md">Study log</h1>
        <button onClick={onClose} className="h-8 px-3 rounded-full text-label-md text-primary active:bg-primary/8">Close</button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {entries.length === 0 ? (
          <p className="p-4 text-body-md text-on-surface-variant">Nothing studied yet: each Study and drill on this phone is kept here, for {LOG_DAYS} days — and on your server for good, when linked.</p>
        ) : (<>
          {/* The last 30 days: a bar a day, reviewed below, new on top. */}
          <div className="px-4 pt-3">
            <div className="flex items-center gap-3 text-label-sm text-on-surface-variant">
              <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-chart-1" />Reviewed</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-chart-2" />New</span>
              <span className="flex-1 text-right tabular-nums">
                {picked != null ? `${dayName(days[picked])}: ${sums[picked].reviewed} reviewed · ${sums[picked].fresh} new` : `Most in a day: ${most}`}
              </span>
            </div>
            <div className="mt-2 h-28 flex items-end gap-[2px] border-b border-outline/40" role="img"
              aria-label={`Moves studied each day, the last ${LOG_DAYS} days; the days are listed below`}>
              {sums.map((s, i) => {
                const h = (n: number) => `${(n / most) * 100}%`;
                return (
                  <button key={days[i]} onClick={() => { setPicked(i === picked ? null : i); if (byDay.has(days[i])) setOpen(days[i]); }}
                    className={`flex-1 h-full flex flex-col justify-end gap-[2px] ${picked === i ? "bg-on-surface/8" : ""}`}
                    aria-label={`${dayName(days[i])}: ${s.reviewed} reviewed, ${s.fresh} new`}>
                    {s.fresh > 0 && <span className="block w-full rounded-t-[4px] bg-chart-2" style={{ height: h(s.fresh) }} />}
                    {s.reviewed > 0 && <span className={`block w-full bg-chart-1 ${s.fresh > 0 ? "" : "rounded-t-[4px]"}`} style={{ height: h(s.reviewed) }} />}
                  </button>
                );
              })}
            </div>
            <div className="mt-1 flex justify-between text-label-sm text-on-surface-variant">
              <span>{dayName(days[0])}</span><span>Today</span>
            </div>
          </div>
          <div className="px-4 py-3 space-y-0.5 text-body-sm text-on-surface-variant">
            <div>This week: {weekDays} {weekDays === 1 ? "day" : "days"} · {week.reviewed + week.fresh} moves{week.difficult ? ` · ${week.difficult} difficult (${week.cleared} cleared)` : ""} · {minutes(week.active)}</div>
            {running > 0 && <div>{running} {running === 1 ? "day" : "days"} running</div>}
            {difficult != null && difficult > 0 && <div>Difficult moves left now: {difficult} — missed three times after learning, looked at and tested first in the Study</div>}
          </div>
          {/* The days, the newest first: by book and chapter when opened. */}
          <ul className="divide-y divide-outline/30 border-t border-outline/40">
            {[...byDay.keys()].sort().reverse().map((day) => {
              const es = byDay.get(day)!;
              const shown = open === day;
              const studies = new Map<string, LogEntry[]>();
              for (const e of es) {
                const k = e.kind === "study" ? `Study\u0000${e.book}\u0000${e.color}` : `Drill\u0000${e.chapterId ?? e.chapter}\u0000${e.book}`;
                studies.set(k, [...(studies.get(k) ?? []), e]);
              }
              return (
                <li key={day}>
                  <button onClick={() => setOpen(shown ? null : day)} className="w-full text-left px-4 py-2.5 active:bg-on-surface/8" aria-expanded={shown}>
                    <div className="text-body-lg">{dayName(day)}</div>
                    <div className="text-label-md text-on-surface-variant">{figures(sum(es))}</div>
                  </button>
                  {shown && (
                    <ul className="pb-2">
                      {[...studies.values()].map((group) => {
                        const e = group[0];
                        return (
                          <li key={e.id} className="px-6 py-1">
                            <div className="text-body-md truncate">
                              {e.kind === "study"
                                ? <>{e.book} <span className="text-on-surface-variant">{e.color === "both" ? "" : `· as ${e.color === "white" ? "White" : "Black"} `}· Study</span></>
                                : <>{e.chapter} <span className="text-on-surface-variant">· {e.book} · drill</span></>}
                            </div>
                            <div className="text-label-md text-on-surface-variant">{figures(sum(group))}</div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>)}
      </div>
    </div>
  );
}
