import { useMemo, useState } from "react";
import { indicatorClass, indicatorGlyph, scheduledDates, type RuleRow } from "./model";
import type { ListFormats } from "./RecurringList";
import type { PageMessages } from "./recurringMessages";

interface Occurrence { date: string; rule: RuleRow }

function monthGrid(year: number, month: number): Array<{ iso: string; inMonth: boolean }> {
  const first = new Date(Date.UTC(year, month, 1));
  const startWeekday = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells: Array<{ iso: string; inMonth: boolean }> = [];
  for (let i = 0; i < startWeekday; i++) {
    const d = new Date(Date.UTC(year, month, 1 - (startWeekday - i)));
    cells.push({ iso: d.toISOString().slice(0, 10), inMonth: false });
  }
  for (let day = 1; day <= daysInMonth; day++) cells.push({ iso: new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10), inMonth: true });
  while (cells.length % 7 !== 0) {
    const last = cells[cells.length - 1].iso;
    const d = new Date(last);
    d.setUTCDate(d.getUTCDate() + 1);
    cells.push({ iso: d.toISOString().slice(0, 10), inMonth: false });
  }
  return cells;
}

export function RecurringCalendar({ rows, c, fmt, locale, today }: { rows: RuleRow[]; c: PageMessages; fmt: ListFormats; locale: string; today: string }) {
  const initial = new Date(today + "T00:00:00Z");
  const [year, setYear] = useState(initial.getUTCFullYear());
  const [month, setMonth] = useState(initial.getUTCMonth());
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const cells = useMemo(() => monthGrid(year, month), [year, month]);
  const byDate = useMemo(() => {
    const map = new Map<string, Occurrence[]>();
    for (const rule of rows) {
      for (const date of scheduledDates(rule, cells[0].iso, cells[cells.length - 1].iso)) {
        if (!map.has(date)) map.set(date, []);
        map.get(date)!.push({ date, rule });
      }
    }
    return map;
  }, [rows, cells]);

  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month, 1)));
  const weekdayLabels = useMemo(() => {
    const fmtWd = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    return Array.from({ length: 7 }, (_, i) => fmtWd.format(new Date(Date.UTC(2024, 0, i + 7))));
  }, [locale]);

  const prevMonth = () => { if (month === 0) { setMonth(11); setYear(year - 1); } else setMonth(month - 1); };
  const nextMonth = () => { if (month === 11) { setMonth(0); setYear(year + 1); } else setMonth(month + 1); };

  const selected = selectedDate ? (byDate.get(selectedDate) ?? []) : [];

  return (
    <div className="rb-calendar">
      <div className="rb-calendar-nav">
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={prevMonth} aria-label={c.a11y.previousMonth}>‹</button>
        <strong>{monthLabel}</strong>
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={nextMonth} aria-label={c.a11y.nextMonth}>›</button>
      </div>
      <div className="rb-calendar-grid rb-calendar-weekdays">
        {weekdayLabels.map((w) => <div key={w} className="rb-calendar-weekday">{w}</div>)}
      </div>
      <div className="rb-calendar-grid">
        {cells.map(({ iso, inMonth }) => {
          const occ = byDate.get(iso) ?? [];
          return (
            <button type="button" key={iso} className={"rb-calendar-cell" + (inMonth ? "" : " is-outside") + (iso === selectedDate ? " is-selected" : "")}
              onClick={() => setSelectedDate(iso)}>
              <span className="rb-calendar-date">{Number(iso.slice(8, 10))}</span>
              {occ.slice(0, 3).map((o) => (
                <span key={o.rule.id} className={"rb-calendar-dot " + indicatorClass(o.rule.kind)} aria-hidden="true">{indicatorGlyph(o.rule.kind)}</span>
              ))}
              {occ.length > 3 && <span className="rb-calendar-more">+{occ.length - 3}</span>}
            </button>
          );
        })}
      </div>
      {selectedDate && (
        <div className="bw-panel rb-calendar-detail">
          <h3>{fmt.date(selectedDate)}</h3>
          {selected.length === 0 ? <p>{c.list.noneMatch}</p> : (
            <ul className="rb-calendar-detail-list">
              {selected.map((o) => (
                <li key={o.rule.id}>
                  <span className={indicatorClass(o.rule.kind)}>{indicatorGlyph(o.rule.kind)}</span> {o.rule.name} — {fmt.money(o.rule.amount, o.rule.currency)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
