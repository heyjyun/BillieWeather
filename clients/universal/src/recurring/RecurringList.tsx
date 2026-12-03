import { indicatorClass, indicatorGlyph, type RuleRow } from "./model";
import { frequencyText, type PageMessages } from "./recurringMessages";
import { LoanBadge } from "./LoanPaymentPanel";

export interface ListFormats { money: (amount: string | null, currency: string) => string; date: (iso: string | null) => string }

export function RecurringList({ rows, c, fmt, selectedId, onSelect, locale = "en" }: {
  rows: RuleRow[]; c: PageMessages; fmt: ListFormats; selectedId: string | null; onSelect: (id: string) => void; locale?: string;
}) {
  if (!rows.length) return <p className="bw-empty-state rb-list-empty">{c.list.noneMatch}</p>;
  return (
    <div className="bw-panel-flush rb-table-scroll">
      <table className="bw-table rb-table">
        <thead>
          <tr>
            <th>{c.list.name}</th>
            <th>{c.list.category}</th>
            <th>{c.list.frequency}</th>
            <th>{c.list.next}</th>
            <th className="bw-text-right">{c.list.amount}</th>
            <th>{c.list.schedule}</th>
            <th className="bw-text-right">{c.list.actions}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={row.id === selectedId ? "is-selected" : undefined} onClick={() => onSelect(row.id)} tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter") onSelect(row.id); }}>
              <td>
                <span className={"rb-kind-glyph " + indicatorClass(row.kind)} aria-hidden="true">{indicatorGlyph(row.kind)}</span>
                {row.name}
                {row.paused && <span className="rb-badge rb-badge-paused">{c.status.paused}</span>}
                <LoanBadge info={row.loanPayment} locale={locale} />
              </td>
              <td>{row.category ?? "—"}</td>
              <td>{frequencyText(c, row.frequency, row.interval)}</td>
              <td className="bw-nowrap">{fmt.date(row.nextOn)}</td>
              <td className={"bw-text-right bw-nowrap " + indicatorClass(row.kind)}>
                {row.amountKind === "unknown" || row.amount === null ? c.quickAdd.amountKinds.unknown : fmt.money(row.amount, row.currency)}
                {row.amountKind === "estimated" && <span className="rb-estimated-tag"> {c.summary.estimated}</span>}
              </td>
              <td>{c.status[row.scheduleStatus as "active" | "paused" | "ended"]}</td>
              <td className="bw-text-right">
                <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={(e) => { e.stopPropagation(); onSelect(row.id); }}>
                  {c.detail.title}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
