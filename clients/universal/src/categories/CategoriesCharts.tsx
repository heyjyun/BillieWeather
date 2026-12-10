// Hand-rolled inline SVG, no charting library — same convention as src/recurring/RecurringCharts.tsx /
// src/overview/charts.tsx. Donut and Bar both read the same, already-filtered, already-deduped
// transaction rows and the same spendingByCategory() aggregate (model.ts), so the two views and the
// "All categories" table below always agree with each other and with the filters above them.
import { useMemo, useState } from "react";
import type { TransactionRow } from "./model";
import { spendingByCategory } from "./model";
import type { PageMessages } from "./categoriesMessages";

// A brand-neutral, colorblind-reasonable categorical palette (dataviz skill convention); swap per brand.
const PALETTE = ["#2f6fed", "#f2b705", "#1f6f54", "#d9534f", "#7b5bd6", "#2aa7a0", "#c77a27", "#5a5a5a"];
const MAX_SLICES = PALETTE.length;

export interface Money { (amount: number, currency: string): string }

function buildSlices(rows: readonly TransactionRow[]) {
  const totals = spendingByCategory(rows);
  const top = totals.slice(0, MAX_SLICES - 1);
  const rest = totals.slice(MAX_SLICES - 1);
  const restAmount = rest.reduce((sum, item) => sum + item.amount, 0);
  const restCount = rest.reduce((sum, item) => sum + item.count, 0);
  const slices = top.map((item, i) => ({ ...item, color: PALETTE[i] }));
  if (rest.length) slices.push({ category: "__other", amount: restAmount, count: restCount, color: PALETTE[MAX_SLICES - 1] });
  return slices;
}

export function CategoriesDonut({ rows, c, money, currency, onSelect }: {
  rows: TransactionRow[]; c: PageMessages; money: Money; currency: string; onSelect: (category: string) => void;
}) {
  const slices = useMemo(() => buildSlices(rows), [rows]);
  const [hovered, setHovered] = useState<string | null>(null);
  const total = slices.reduce((sum, s) => sum + s.amount, 0) || 1;
  const radius = 72, cx = 90, cy = 90;
  const point = (a: number) => [cx + radius * Math.sin(a), cy - radius * Math.cos(a)] as const;
  let angle = 0;
  const arcs = slices.map((slice) => {
    const fraction = slice.amount / total;
    const start = angle;
    angle += fraction * Math.PI * 2;
    return { ...slice, start, end: angle, fraction };
  });
  if (!slices.length) return <p className="bw-empty-state">{c.detail.noTransactions}</p>;
  return (
    <div className="cat-donut-row">
      <svg viewBox="0 0 180 180" role="img" aria-label={c.views.donut}>
        {arcs.map((arc) => {
          const [x1, y1] = point(arc.start);
          const [x2, y2] = point(arc.end);
          const large = arc.end - arc.start > Math.PI ? 1 : 0;
          const d = arc.fraction >= 0.999
            ? `M ${cx - radius} ${cy} A ${radius} ${radius} 0 1 1 ${cx + radius} ${cy} A ${radius} ${radius} 0 1 1 ${cx - radius} ${cy}`
            : `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`;
          return (
            <path key={arc.category} d={d} fill={arc.color} opacity={hovered && hovered !== arc.category ? 0.35 : 1}
              onMouseEnter={() => setHovered(arc.category)} onMouseLeave={() => setHovered(null)}
              onClick={() => arc.category !== "__other" && onSelect(arc.category)} style={{ cursor: arc.category === "__other" ? "default" : "pointer" }}
              aria-label={`${arc.category === "__other" ? c.detail.eyebrow : arc.category}: ${money(arc.amount, currency)}`} />
          );
        })}
        <circle cx={cx} cy={cy} r={radius * 0.56} className="cat-donut-hole" />
      </svg>
      <ul className="cat-legend">
        {arcs.map((arc) => (
          <li key={arc.category}>
            <button type="button" className="cat-legend-item" disabled={arc.category === "__other"} onClick={() => onSelect(arc.category)}>
              <i style={{ background: arc.color }} aria-hidden="true" /> {arc.category === "__other" ? "—" : arc.category}
              <span className="cat-legend-amount">{money(arc.amount, currency)} ({Math.round((arc.amount / total) * 100)}%)</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CategoriesBar({ rows, c, money, currency, onSelect }: {
  rows: TransactionRow[]; c: PageMessages; money: Money; currency: string; onSelect: (category: string) => void;
}) {
  const slices = useMemo(() => buildSlices(rows), [rows]);
  const max = Math.max(1, ...slices.map((s) => s.amount));
  if (!slices.length) return <p className="bw-empty-state">{c.detail.noTransactions}</p>;
  return (
    <ul className="cat-bar-list" aria-label={c.views.bar}>
      {slices.map((slice, i) => (
        <li key={slice.category}>
          <button type="button" className="cat-bar-row" disabled={slice.category === "__other"} onClick={() => onSelect(slice.category)}>
            <span className="cat-bar-name">{slice.category === "__other" ? "—" : slice.category} <small>{c.suggestions.matches.replace("{count}", String(slice.count))}</small></span>
            <span className="cat-bar-track" aria-hidden="true"><span style={{ width: `${(slice.amount / max) * 100}%`, background: PALETTE[i % PALETTE.length] }} /></span>
            <strong>{money(slice.amount, currency)}</strong>
          </button>
        </li>
      ))}
    </ul>
  );
}
