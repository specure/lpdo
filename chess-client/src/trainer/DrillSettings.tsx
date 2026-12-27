// The drill's settings — Lines, Cut rare ends, New per round — where the books
// and chapters are listed: their figures (moves, due, new) follow them, so
// they are set there too, not only in a drill's Session tab. One set for
// every book (and, with a server, every device).

import { COVERAGE_CHOICES, NEW_PER_DAY_CHOICES, drillCoverage, drillCut, newPerDay, saveCoverage, saveCut, saveNewPerDay } from "./drill";

/** The settings as now kept; `onChange` once one is changed (kept already). */
export default function DrillSettings({ onChange, className = "" }: { onChange: () => void; className?: string }) {
  const coverage = drillCoverage(), cut = drillCut(), perDay = newPerDay();
  const select = "h-7 px-1 rounded-sm bg-surface-container border border-outline/40 text-on-surface text-label-md";
  return (
    <div className={`flex items-center gap-x-4 gap-y-1 flex-wrap text-label-md text-on-surface-variant ${className}`}>
      <label className="flex items-center gap-1.5" title="The lines drilled: the most played first, until they take in this share of the games that stay in the chapter">
        Lines
        <select value={coverage} onChange={(e) => { saveCoverage(Number(e.target.value)); onChange(); }} className={select}>
          {COVERAGE_CHOICES.map((c) => <option key={c} value={c}>{Math.round(c * 100)}%</option>)}
        </select>
      </label>
      <label className="flex items-center gap-1.5" title="Below 100%: the lines' ends cut where they get rare">
        <input type="checkbox" checked={cut} onChange={(e) => { saveCut(e.target.checked); onChange(); }} className="accent-primary" />
        Cut rare ends
      </label>
      <label className="flex items-center gap-1.5" title="New moves in each round of a Study, with three times as many moves due; in a chapter's drill, its new moves a day">
        New per round
        <select value={perDay} onChange={(e) => { saveNewPerDay(Number(e.target.value)); onChange(); }} className={select}>
          {NEW_PER_DAY_CHOICES.map((n) => <option key={n} value={n}>{n === 0 ? "all" : n}</option>)}
        </select>
      </label>
    </div>
  );
}
