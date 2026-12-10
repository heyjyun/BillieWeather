import { useCallback, useEffect, useState } from "react";
import { useFinance } from "../hooks/useFinance";
import { interpolate, useI18n } from "../i18n";
import { syncNoticesCopy, type SyncNoticesCopy } from "../i18n/syncNotices";
import { dismissEvents, readReport, type WebSyncIssueCode, type WebSyncReport } from "../services/webSyncApply";

const EVENT_KINDS: ReadonlyArray<{ code: WebSyncIssueCode; key: "refund" | "unpaired" | "trash" | "kept" | "clash" }> = [
  { code: "refund_link_removed", key: "refund" },
  { code: "transfer_unpaired", key: "unpaired" },
  { code: "kept_in_trash", key: "trash" },
  { code: "dimension_kept", key: "kept" },
  { code: "dimension_name_conflict", key: "clash" },
];
const DETAIL_LIMIT = 10;

/** What the latest website download could not apply, and what it changed in work done on this device. */
export function SyncNotices() {
  const { locale } = useI18n();
  const { store, sync } = useFinance();
  const [report, setReport] = useState<WebSyncReport | null>(null);
  const copy: SyncNoticesCopy = syncNoticesCopy[locale];

  useEffect(() => {
    let live = true;
    void readReport(store.sql).then((next) => { if (live) setReport(next); }, () => { if (live) setReport(null); });
    return () => { live = false; };
  }, [store, sync]);

  const dismiss = useCallback(async () => {
    await dismissEvents(store.sql);
    setReport(await readReport(store.sql));
  }, [store]);

  if (!report) return null;
  const plural = new Intl.PluralRules(locale);
  const say = (kind: "rows" | "refund" | "unpaired" | "trash" | "kept" | "clash", count: number) =>
    interpolate(copy[kind][plural.select(count) === "one" ? "one" : "other"], { count });
  const countIn = (list: readonly { code: WebSyncIssueCode }[], code: WebSyncIssueCode) => list.filter((issue) => issue.code === code).length;
  // A name clash is a current issue too, but its own sentence; `currentTotal` counts every current issue exactly,
  // also those beyond the 200 kept in `current`.
  const clashes = countIn(report.current, "dimension_name_conflict");
  const rows = Math.max(0, report.currentTotal - clashes);
  const lines: string[] = [];
  if (rows > 0) lines.push(say("rows", rows));
  for (const { code, key } of EVENT_KINDS) {
    const n = code === "dimension_name_conflict" ? clashes : countIn(report.events, code);
    if (n > 0) lines.push(say(key, n));
  }
  if (lines.length === 0) return null;
  const details = report.events.map((event) => event.detail?.trim()).filter((text): text is string => !!text).slice(0, DETAIL_LIMIT);
  return (
    <div className="bw-sync bw-sync-warn" role="status" aria-label={copy.label}>
      {lines.map((line) => <p key={line} style={{ margin: 0 }}>{line}</p>)}
      {details.length > 0 && (
        <details>
          <summary>{copy.details}</summary>
          <ul>{details.map((text, index) => <li key={index}>{text}</li>)}</ul>
        </details>
      )}
      {report.events.length > 0 && <button type="button" onClick={() => void dismiss()}>{copy.dismiss}</button>}
    </div>
  );
}
