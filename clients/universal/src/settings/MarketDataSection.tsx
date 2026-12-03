// Settings → Transactions & Classification Rules → Market Data (spec §15/§16/§18). Read-only: the
// refresh frequency, the providers actually in use, and the ones considered and excluded (with why) —
// the same facts app/views/finance/settings/sections/_market_data.html.erb shows on the website, read
// here from the shared packages/finance-core/src/marketData.ts config instead of a Rails model.
// Not yet re-exported from @billie/finance-core's barrel (packages/finance-core/src/index.ts is
// claimed by another session), so this reaches the specific module directly — the same pattern
// already used by src/services/ledger.ts for ./institutions and ./cryptoAssets.
import { DEFAULT_REFRESH_INTERVAL, EXCLUDED_PROVIDERS, PROVIDERS, REFRESH_INTERVALS } from "../../../../packages/finance-core/src/marketData";
import { useI18n } from "../i18n";

export function MarketDataSection() {
  const { m } = useI18n();
  const x = m.settings.marketData;
  const interval = REFRESH_INTERVALS[DEFAULT_REFRESH_INTERVAL];
  const intervalLabel = x.refreshIntervals[interval.label_key as keyof typeof x.refreshIntervals] ?? interval.label_key;
  const excluded = Object.entries(EXCLUDED_PROVIDERS);
  return (
    <section className="bw-panel" id="settings-market-data" aria-labelledby="settings-market-data-heading">
      <h2 id="settings-market-data-heading">{x.title}</h2>
      <p className="bw-caption">{x.refreshFrequency}: {intervalLabel}</p>
      <h3>{x.providersTitle}</h3>
      <ul className="bw-settings-capabilities">
        {PROVIDERS.map((provider) => (
          <li key={provider.id}><span><strong>{provider.label}</strong> · {provider.kind}</span></li>
        ))}
      </ul>
      {excluded.length > 0 && (
        <>
          <h3>{x.excludedProvidersTitle}</h3>
          <ul className="bw-settings-capabilities">
            {excluded.map(([id, reason]) => (
              <li key={id}><span><strong>{id}</strong> — {reason}</span></li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
