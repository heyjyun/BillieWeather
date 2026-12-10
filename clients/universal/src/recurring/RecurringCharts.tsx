// Hand-rolled inline SVG, no charting library — follows clients/universal/src/overview/charts.tsx's
// convention (compute scales yourself, build polylines/rects/arcs by hand).
import { useMemo, useState } from "react";
import { scheduledDates, type RuleRow } from "./model";
import type { ListFormats } from "./RecurringList";
import type { PageMessages } from "./recurringMessages";

const PALETTE = ["#f2b705", "#1f6f54", "#2f6fed", "#d9534f", "#7b5bd6", "#2aa7a0", "#c77a27", "#5a5a5a"];

function monthKey(iso: string) { return iso.slice(0, 7); }
function amountOf(row: RuleRow): number { return row.amount === null ? 0 : Number(row.amount); }

interface ChartProps {
  rows: RuleRow[]; c: PageMessages; fmt: ListFormats; today: string; onSelectCategory: (category: string | null) => void;
}

export function RecurringCharts(props: ChartProps) {
  const currencies = [...new Set(props.rows.map(row => row.currency))];
  if (!currencies.length) return <p className="bw-empty-state">{props.c.list.noneMatch}</p>;
  return <>{currencies.map(currency => <section key={currency} aria-label={currency}>
    <h3>{currency}</h3>
    <CurrencyCharts {...props} rows={props.rows.filter(row => row.currency === currency)} />
  </section>)}</>;
}

function CurrencyCharts({ rows, c, fmt, today, onSelectCategory }: ChartProps) {
  const end = new Date(today + "T00:00:00Z");
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + 6, 0);
  const through = end.toISOString().slice(0, 10);
  const amounts = useMemo(() => rows.filter(row => row.kind !== "transfer" && row.amount !== null && row.amountKind !== "unknown")
    .map(row => ({ row, dates: scheduledDates(row, today, through) })), [rows, today, through]);
  // Income vs expenses per month over the next 6 months of scheduled occurrences.
  const monthly = useMemo(() => {
    const map = new Map<string, { income: number; expenses: number }>();
    for (const { row, dates } of amounts) {
      for (const date of dates) {
        const key = monthKey(date);
        const bucket = map.get(key) ?? { income: 0, expenses: 0 };
        if (row.kind === "income") bucket.income += amountOf(row); else bucket.expenses += amountOf(row);
        map.set(key, bucket);
      }
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, 6);
  }, [amounts]);

  const expenseByCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const { row, dates } of amounts) {
      if (row.kind !== "expense") continue;
      const key = row.category ?? "—";
      map.set(key, (map.get(key) ?? 0) + amountOf(row) * dates.length);
    }
    return [...map.entries()].filter(([, v]) => v > 0).sort(([, a], [, b]) => b - a);
  }, [amounts]);

  const subscriptionTrend = useMemo(
    () => monthly.map(([key, v]) => ({ key, value: v.expenses })),
    [monthly],
  );

  const maxMonthly = Math.max(1, ...monthly.map(([, v]) => Math.max(v.income, v.expenses)));
  const barWidth = 28, gap = 18, chartHeight = 140, left = 40;

  const [hovered, setHovered] = useState<string | null>(null);
  const total = expenseByCategory.reduce((n, [, v]) => n + v, 0) || 1;
  let angle = 0;
  const arcs = expenseByCategory.map(([category, value], i) => {
    const fraction = value / total;
    const start = angle;
    angle += fraction * Math.PI * 2;
    return { category, value, fraction, start, end: angle, color: PALETTE[i % PALETTE.length] };
  });
  const radius = 64, cx = 80, cy = 80;
  const point = (a: number) => [cx + radius * Math.sin(a), cy - radius * Math.cos(a)] as const;



  return (
    <div className="rb-charts">
      <section className="bw-panel rb-chart-panel">
        <h3>{c.summary.income} / {c.summary.expenses}</h3>
        <svg viewBox={`0 0 ${left + monthly.length * (barWidth * 2 + gap)} ${chartHeight + 24}`} role="img" aria-label="Income vs expenses by month">
          {monthly.map(([key, v], i) => {
            const x = left + i * (barWidth * 2 + gap);
            const incomeH = (v.income / maxMonthly) * chartHeight;
            const expenseH = (v.expenses / maxMonthly) * chartHeight;
            return (
              <g key={key}>
                <rect x={x} y={chartHeight - incomeH} width={barWidth} height={incomeH} className="rb-bar rb-amount-income" />
                <rect x={x + barWidth + 2} y={chartHeight - expenseH} width={barWidth} height={expenseH} className="rb-bar rb-amount-expense" />
                <text x={x + barWidth} y={chartHeight + 16} textAnchor="middle" className="rb-chart-label">{key.slice(5)}</text>
              </g>
            );
          })}
        </svg>
      </section>

      <section className="bw-panel rb-chart-panel">
        <h3>{c.list.category}</h3>
        <div className="rb-donut-row">
          <svg viewBox="0 0 160 160" role="img" aria-label="Expense breakdown by category">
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
                  onClick={() => onSelectCategory(arc.category === "—" ? null : arc.category)} style={{ cursor: "pointer" }} />
              );
            })}
            <circle cx={cx} cy={cy} r={radius * 0.55} className="rb-donut-hole" />
          </svg>
          <ul className="rb-donut-legend">
            {arcs.map((arc) => (
              <li key={arc.category}>
                <button type="button" className="rb-donut-legend-item" onClick={() => onSelectCategory(arc.category === "—" ? null : arc.category)}>
                  <i style={{ background: arc.color }} aria-hidden="true" /> {arc.category} — {fmt.money(String(arc.value), rows[0]?.currency ?? "USD")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="bw-panel rb-chart-panel">
        <h3>{c.summary.expenses} trend</h3>
        <svg viewBox={`0 0 ${left + subscriptionTrend.length * 40} 100`} role="img" aria-label="Expense trend">
          <polyline className="rb-trend-line" fill="none"
            points={subscriptionTrend.map((p, i) => `${left + i * 40},${80 - (p.value / maxMonthly) * 70}`).join(" ")} />
          {subscriptionTrend.map((p, i) => (
            <text key={p.key} x={left + i * 40} y={96} textAnchor="middle" className="rb-chart-label">{p.key.slice(5)}</text>
          ))}
        </svg>
      </section>
    </div>
  );
}
