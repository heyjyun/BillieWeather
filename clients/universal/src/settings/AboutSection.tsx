// Account Settings › About BillieWeather. Labels come from the shared registry (the website renders the same
// ones, app/views/finance/settings/sections/_about.html.erb); values come from this build and, when the person
// presses Check server while signed in, from the server. Opening Settings sends no request. Developer diagnostics appear only when the server sends them (developer accounts outside
// Production). No credential, host, path or personal data is shown.
import { ABOUT_LABELS, MODULE_CATALOG_VERSION, localized } from "@billie/shared-types";
import { useEffect, useState } from "react";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { API_CONTRACT, appBuild, compatible, serverRelease, type AppBuild, type ServerRelease } from "../services/about";

const PLATFORMS: Record<string, string> = { macos: "macOS", windows: "Windows", linux: "Linux", ios: "iOS", android: "Android" };

export function AboutSection() {
  const { locale } = useI18n();
  const { getToken } = useAccount();
  const finance = useFinance();
  const [build, setBuild] = useState<AppBuild | null | undefined>(undefined);
  const [server, setServer] = useState<ServerRelease | null>(null);
  const [checking, setChecking] = useState(false);
  const token = typeof getToken === "function" ? getToken() : null;
  const label = (key: keyof typeof ABOUT_LABELS.fields) => localized(ABOUT_LABELS.fields[key], locale);
  const environment = (id: string) => id in ABOUT_LABELS.environments
    ? localized(ABOUT_LABELS.environments[id as keyof typeof ABOUT_LABELS.environments], locale) : id;

  useEffect(() => {
    let live = true;
    void appBuild().then((value) => { if (live) setBuild(value); });
    return () => { live = false; };
  }, []);

  const check = () => {
    if (!token || checking) return;
    setChecking(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    serverRelease(token, controller.signal).then(setServer, () => setServer(null)).finally(() => { clearTimeout(timer); setChecking(false); });
  };

  const unavailable = label("unavailable");
  const checked = finance.lastChecked ? new Date(finance.lastChecked) : null;
  const lastSync = checked && !Number.isNaN(checked.getTime())
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(checked) : unavailable;
  const rows: Array<[string, string]> = [
    [label("version"), build?.version ?? unavailable],
    [label("build"), build?.build ?? unavailable],
    [label("platform"), build ? `${PLATFORMS[build.platform] ?? build.platform} (${build.arch})` : "Web preview"],
    [label("environment"), build ? environment(build.environment) : unavailable],
    [label("commit"), build ? build.commit.slice(0, 12) : unavailable],
    [label("api_contract"), API_CONTRACT],
    [label("backend"), server ? `${server.version} · ${server.revision.slice(0, 12)} · ${compatible(server) ? label("compatible") : label("incompatible")}` : unavailable],
    [label("feature_catalog"), String(MODULE_CATALOG_VERSION)],
    [label("last_sync"), lastSync],
  ];
  const developer = server?.developer;

  return (
    <section className="bw-panel" id="settings-about" aria-labelledby="settings-about-heading">
      <h2 id="settings-about-heading">{localized(ABOUT_LABELS.title, locale)}</h2>
      <dl className="bw-about-list">
        {rows.map(([name, value]) => (
          <div key={name} className="bw-about-row"><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {token ? <button type="button" className="bw-button bw-button-outline" onClick={check} disabled={checking}>{label("check")}</button> : null}
      {developer ? (
        <details className="bw-about-diagnostics">
          <summary>{label("diagnostics")}</summary>
          <dl className="bw-about-list">
            <div className="bw-about-row"><dt>Server environment</dt><dd>{environment(server.environment)}</dd></div>
            <div className="bw-about-row"><dt>Schema migration</dt><dd>{developer.schema_migration ?? unavailable}</dd></div>
            <div className="bw-about-row"><dt>Knowledge engine</dt><dd>{developer.knowledge_engine ?? unavailable} (schema {developer.knowledge_schema ?? "?"})</dd></div>
            {(developer.baie ?? []).map((row) => (
              <div key={row.tier} className="bw-about-row"><dt>BAIE {row.tier}</dt><dd>{row.model || "—"} · {row.enabled ? "enabled" : "disabled"}{row.configured ? "" : " · no key"}</dd></div>
            ))}
          </dl>
        </details>
      ) : null}
    </section>
  );
}
