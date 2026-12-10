// The typed command bar at the top of every page. Parsing, previews and execution all run on this
// device (offline); data changes go through the same FinanceStore methods the pages use and are
// always previewed and confirmed first. One session per signed-in account and database: switching
// either starts over, so no plan, history or undo crosses databases.
//
// Commands this device cannot read on its own are interpreted by the BillieWeather server when the person
// is signed in and online (commands/desktopController.ts, services/commandApi.ts) — interpretation only: the
// plan still runs here, through the same preview, confirmation and undo.

import { ActionExecutor, DialogueSession, NaturalLanguageEngine } from "@nlae/core";
import { translateCommandMessage } from "@billie/commands";
import { CommandBar, createLocalController, type CommandBarHandle, type CommandBarLabels } from "@nlae/react";
import "@nlae/react/commandBar.css";
import { useMemo, useRef } from "react";
import type { Page } from "../App";
import { VoiceInputButton } from "./VoiceInputButton";
import { billieRegistry, PRODUCT } from "../commands/actions";
import { createAuthorizer, createEntities, createHandlers, entryAccounts, type TransactionFilter } from "../commands/handlers";
import { createDesktopController } from "../commands/desktopController";
import { interpretCommand } from "../services/commandApi";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, isLocale, MESSAGES, useI18n } from "../i18n";
import { setTheme } from "../services/theme";

/** The device's local date (YYYY-MM-DD). */
const localToday = () => new Date().toLocaleDateString("en-CA");

/** Translates an engine or host message by code (shared with the website). */
export { translateCommandMessage };

export function CommandCenter({ go }: { go: (page: Page, part?: string | null, filter?: TransactionFilter, intent?: undefined, reportsRequest?: string) => void }) {
  const { m, locale, setLocale } = useI18n();
  const { account, getToken } = useAccount();
  // The owner-checked token of whoever is signed in right now, never one read straight from storage.
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const finance = useFinance();
  // Handlers read the latest data and callbacks through refs: the engine is built once per database.
  const latest = useRef({ finance, m, go, setLocale, locale });
  latest.current = { finance, m, go, setLocale, locale };
  const principal = account?.email ?? null;
  const tenant = `${principal ?? ""}#${finance.activeDatabaseId}`;
  const store = finance.store;

  const controller = useMemo(() => {
    const deps = {
      store,
      data: () => latest.current.finance,
      refresh: () => latest.current.finance.refresh(),
      navigate: (page: Page, filter?: TransactionFilter, reportsTab?: string, reportsRequest?: string) =>
        latest.current.go(page, reportsTab ?? null, filter, undefined, reportsRequest),
      locale: () => latest.current.locale,
      setLanguage: (next: string) => { if (isLocale(next)) latest.current.setLocale(next); },
      setTheme,
      categoryLabel: (name: string) => categoryLabel(latest.current.m, name),
      today: localToday,
    };
    const registry = billieRegistry();
    const entities = createEntities(deps);
    const engine = new NaturalLanguageEngine(registry, entities);
    const executor = new ActionExecutor({ registry, entities, authorizer: createAuthorizer(), handlers: createHandlers(deps) });
    const session = new DialogueSession(engine);
    const parseContext = () => ({ product: PRODUCT, tenant, now: new Date(), defaultCurrency: latest.current.finance.currency });
    const base = createLocalController({
      session,
      executor,
      entities,
      parseContext,
      executionContext: () => ({ product: PRODUCT, tenant, principal, now: new Date() }),
      preferHan: () => locale === "zh-CN" || locale === "zh-TW",
    });
    return createDesktopController({
      base, session, entities, parseContext, today: localToday,
      accounts: () => latest.current.finance.accounts,
      // Server interpretation only while signed in and online; otherwise the bar says the AI fallback is unavailable.
      async remote(text) {
        if (!principal || (typeof navigator !== "undefined" && navigator.onLine === false)) return null;
        const token = getTokenRef.current();
        if (!token) return null;
        const { accounts, customCategories } = latest.current.finance;
        return interpretCommand(token, {
          requestId: crypto.randomUUID(), text, locale: latest.current.locale, page: null,
          entities: { accounts: entryAccounts(accounts).map((a) => ({ ref: String(a.id), name: a.name, type: a.type, currency: a.currency })), categories: [...customCategories] },
        });
      },
    });
    // A new account or database gets a new session, executor, idempotency and undo store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, tenant, principal]);

  const c = m.command;
  const actionName = (id: string) => (c.actions as Record<string, string>)[id.replace(".", "_")] ?? id;
  const labels: CommandBarLabels = c.labels;
  const bar = useRef<CommandBarHandle>(null);
  return (
    <div className="bw-command">
      <CommandBar
        ref={bar}
        controller={controller}
        labels={labels}
        voiceButton={<VoiceInputButton className="nlae-voice" onResult={(text) => bar.current?.submit(text)} />}
        format={(message) => translateCommandMessage(c, m.nav as unknown as Record<string, string>, actionName, message)}
        actionName={actionName}
        paramName={(_id, param) => (c.params as Record<string, string>)[param] ?? param}
        valueLabel={(_id, param, value, fallback) => {
          if (param === "category" || param === "from" || param === "target") return categoryLabel(m, value);
          if (param === "page") return (m.nav as unknown as Record<string, string>)[value] ?? fallback;
          if (param === "theme") return (c.themes as Record<string, string>)[value] ?? fallback;
          if (param === "language") return isLocale(value) ? MESSAGES[value].languageName : fallback;
          return fallback;
        }}
      />
    </div>
  );
}
