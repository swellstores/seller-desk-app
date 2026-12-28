"use client";

import { useState } from "react";
import { money } from "./lib";

// A month of sales, a column a day, from zero. One series in the dashboard's accent: its name is the panel's title. The
// day under the pointer (or the one reached with the arrow keys) is read out above the plot.
const dayName = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const dayShort = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const at = (date: string) => new Date(`${date}T00:00:00Z`);

// A round number just above the highest day, with the lines between
function scale(max: number): number[] {
  if (max <= 0) return [0];
  const step = [1, 2, 2.5, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(max / 2))).find((s) => s * 3 >= max) ?? max;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

export function DailySales({ days, currency }: { days: { date: string; amount: number }[]; currency: string }) {
  const [on, setOn] = useState<number | null>(null);
  const ticks = scale(Math.max(...days.map((d) => d.amount), 0));
  const top = ticks.at(-1) || 1;
  const compact = new Intl.NumberFormat(undefined, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1, minimumFractionDigits: 0 });
  const move = (by: number) => setOn((i) => Math.min(days.length - 1, Math.max(0, (i ?? (by > 0 ? -1 : days.length)) + by)));
  const shown = on === null ? null : days[on]!;
  return (
    <div className="chart">
      <div
        className="chart-plot"
        role="img"
        tabIndex={0}
        aria-label={`Sales a day over the last 30 days. ${shown ? `${dayName.format(at(shown.date))}: ${money(shown.amount, currency)}` : "Use the arrow keys to read a day."}`}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          move(e.key === "ArrowRight" ? 1 : -1);
        }}
        onBlur={() => setOn(null)}
        onPointerLeave={() => setOn(null)}
      >
        {ticks.map((t) => (
          <span key={t} className="chart-line" style={{ bottom: `${(t / top) * 100}%` }}>
            <span>{compact.format(t)}</span>
          </span>
        ))}
        <div className="chart-columns">
          {days.map((d, i) => (
            <div key={d.date} className={i === on ? "on" : undefined} onPointerEnter={() => setOn(i)}>
              {d.amount > 0 && <span style={{ height: `${(d.amount / top) * 100}%` }} />}
            </div>
          ))}
        </div>
        {shown && (
          <div className="chart-tip" style={{ left: `${((on! + 0.5) / days.length) * 100}%`, transform: `translateX(${on! < 4 ? "-12%" : on! > days.length - 5 ? "-88%" : "-50%"})` }}>
            <strong>{money(shown.amount, currency)}</strong>
            <span>{dayName.format(at(shown.date))}</span>
          </div>
        )}
      </div>
      <div className="chart-days" aria-hidden="true">
        {[0, 7, 14, 21, days.length - 1].map((i) => (
          <span key={i} style={{ left: `${((i + 0.5) / days.length) * 100}%` }}>
            {dayShort.format(at(days[i]!.date))}
          </span>
        ))}
      </div>
    </div>
  );
}
