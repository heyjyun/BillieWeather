// Settings › Account Settings › Plan & Credits in the apps: the same data and copy as the website panel
// (app/views/finance/billie_credits/_settings_panel.html.erb). Renders nothing when the server has Billie
// Credits turned off or the app is offline.
import { useEffect, useState } from "react";
import copyByLocale from "../i18n/billieCredits.json";
import { useAccount } from "../hooks/useAccount";
import { useI18n } from "../i18n";
import { fetchCreditCenter, type CreditCenter } from "../services/billieCredits";

type Copy = typeof copyByLocale.en;
// The Founding Member copy, identical to config/locales/billie_contribution.<locale>.yml.
const FOUNDING = {
  en: ["Help shape the future of BillieWeather.", "Answer & Earn Credits", "Exclusive to Founding Members", "You're not just using Billie. You're helping build it."],
  es: ["Ayuda a dar forma al futuro de BillieWeather.", "Responde y gana créditos", "Exclusivo para Miembros Fundadores", "No solo usas Billie. Estás ayudando a construirlo."],
  ja: ["BillieWeatherの未来づくりにご協力ください。", "質問に答えてクレジットを獲得", "創設メンバー限定", "あなたはBillieを使っているだけでなく、その開発にも貢献しています。"],
  ko: ["BillieWeather의 미래를 함께 만들어 주세요.", "질문에 답하고 크레딧 받기", "창립 회원 전용", "당신은 단순히 Billie를 사용하는 것이 아니라, 그것을 만들어가고 있습니다."],
  "zh-CN": ["帮助塑造 BillieWeather 的未来。", "回答问题，赚取积分", "创始会员专享", "你不只是在使用 Billie，更是在帮助打造它。"],
  "zh-TW": ["幫助塑造 BillieWeather 的未來。", "回答問題，賺取積分", "創始會員專屬", "你不只是在使用 Billie，更是在幫助打造它。"],
} as const;

const fill = (text: string, values: Record<string, string | number>) => text.replace(/%\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));

export function PlanCreditsSection() {
  const { locale } = useI18n();
  const { getToken } = useAccount();
  const [center, setCenter] = useState<CreditCenter | null>(null);
  const c: Copy = (copyByLocale as Record<string, Copy>)[locale] ?? copyByLocale.en;
  const founding = FOUNDING[locale as keyof typeof FOUNDING] ?? FOUNDING.en;
  const number = new Intl.NumberFormat(locale);
  const units = (count: number) => fill(c.units, { count: number.format(count) });

  useEffect(() => {
    const token = getToken();
    if (!token) return;
    const controller = new AbortController();
    void fetchCreditCenter(token, controller.signal).then((result) => { if (!controller.signal.aborted) setCenter(result); });
    return () => controller.abort();
  }, [getToken]);

  if (!center) return null;
  const { summary, entries, rewards } = center;
  const usage = entries.filter((entry) => entry.kind === "settle");
  const sources = summary.breakdown.filter((row) => row.issued > 0);

  return (
    <section className="bw-panel" id="settings-plan-credits" aria-labelledby="settings-plan-credits-heading">
      <h2 id="settings-plan-credits-heading">{c.heading}</h2>
      <p>{c.intro}</p>
      <dl className="bw-account-facts">
        <div><dt>{c.available}</dt><dd data-testid="credits-available">{number.format(summary.available)}</dd></div>
        <div><dt>{c.pending}</dt><dd>{number.format(summary.pending_rewards)}</dd></div>
        <div><dt>{c.reserved}</dt><dd>{number.format(summary.reserved)}</dd></div>
        <div><dt>{c.consumed}</dt><dd>{number.format(summary.consumed)}</dd></div>
      </dl>
      <h3>{c.breakdown}</h3>
      {sources.length ? (
        <ul className="bw-plain-list">{sources.map((row) => <li key={row.source}>{(c.sources as Record<string, string>)[row.source] ?? row.source} · {units(row.available)}</li>)}</ul>
      ) : <p className="bw-caption">{c.history_empty}</p>}
      <h3>{c.expiry}</h3>
      <p className="bw-caption">{summary.expiry.next_expiring_at ? fill(c.expiry_next, { date: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(summary.expiry.next_expiring_at)) }) : c.expiry_none}</p>
      <details>
        <summary>{c.history}</summary>
        {entries.length ? <ul className="bw-plain-list">{entries.map((entry) => <li key={entry.id}>{(c.kinds as Record<string, string>)[entry.kind] ?? entry.kind} · {units(entry.units)}</li>)}</ul> : <p className="bw-caption">{c.history_empty}</p>}
      </details>
      <details>
        <summary>{c.usage}</summary>
        {usage.length ? <ul className="bw-plain-list">{usage.map((entry) => <li key={entry.id}>{entry.feature} · {units(entry.units)}</li>)}</ul> : <p className="bw-caption">{c.usage_empty}</p>}
      </details>
      <h3>{c.earn}</h3>
      <p>{summary.membership.contribution_rewards ? c.earn_member : c.earn_ordinary}</p>
      <p><button type="button" className="bw-button bw-button-outline" disabled aria-disabled="true">{c.get_credits}</button> <small className="bw-caption">{c.get_credits_soon}</small></p>
      {summary.membership.founding_member && (
        <section className="bw-callout" id="settings-founding-member" aria-labelledby="settings-founding-member-heading">
          <span className="bw-badge">{c.founding_status}</span>
          <h3 id="settings-founding-member-heading">{founding[0]}</h3>
          <p><strong>{founding[1]}</strong> · {founding[2]}</p>
          <p>{founding[3]}</p>
          <dl className="bw-account-facts">
            <div><dt>{c.founding_earned}</dt><dd>{number.format(summary.contributions.earned)}</dd></div>
            <div><dt>{c.founding_pending}</dt><dd>{number.format(summary.pending_rewards)}</dd></div>
            <div><dt>{c.founding_validated}</dt><dd>{number.format(summary.contributions.validated)}</dd></div>
          </dl>
          <p className="bw-caption">{c.founding_benefits}</p>
          <h4>{c.contributions}</h4>
          {rewards.length ? <ul className="bw-plain-list">{rewards.map((claim) => <li key={claim.id}>{(c.statuses as Record<string, string>)[claim.status] ?? claim.status} · {units(claim.approved_units ?? claim.quoted_units)}</li>)}</ul> : <p className="bw-caption">{c.contributions_empty}</p>}
          <p className="bw-caption">{c.provisional}</p>
        </section>
      )}
    </section>
  );
}
