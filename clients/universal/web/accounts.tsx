// Rails serves the same Accounts & Assets page as the local client (built by scripts/build-overview.mjs).
// The server renders a plain page first, so it works without JavaScript; this replaces it. Mount
// keeps that server-rendered content in place until React actually commits (useLayoutEffect below),
// and restores it on any mount error, so a thrown error never leaves the page blank (same convention
// as web/recurring.tsx's mountRecurring, after a production incident where accounts.tsx had no such
// guard and a mount failure here would have cleared the fallback with nothing to replace it).
import { createRoot } from "react-dom/client";
import { useLayoutEffect, useState } from "react";
import { AccountsPage, type PageData } from "../src/accounts/AccountsPage";
import type { TableActions } from "../src/accounts/AccountTable";
import type { ClassificationCategory, ClassificationTag } from "../src/accounts/backend";
import { INSTITUTIONS, institutionDisplayName } from "../../../packages/finance-core/src/institutions";
import { webBackend, type WebEndpoints } from "./accountsBackend";

type Links = Record<"edit" | "transactions" | "entry" | "adjust" | "statements" | "archive" | "unarchive" | "destroy" | "reorder" | "manual" | "fx" | "profile", string>;
interface Data extends PageData {
  classification: { personalInstitutions: string[]; categories: ClassificationCategory[]; tags: ClassificationTag[] };
  links: Links; endpoints: WebEndpoints; ai: { available: boolean; consented: boolean } }

const token = () => document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "";
const link = (template: string, id: string) => template.replace("__ID__", encodeURIComponent(id));

/** Sends a Rails form (with method override and CSRF token) so the server's redirect and notice apply. */
function submit(url: string, method: "patch" | "delete", fields: Record<string, string> = {}) {
  const form = document.createElement("form");
  form.method = "post";
  form.action = url;
  for (const [name, value] of Object.entries({ _method: method, authenticity_token: token(), ...fields })) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

/** Re-reads this page's server data (same HTML, no navigation), so totals come from the server again. */
async function reload(): Promise<Data | null> {
  const response = await fetch(location.pathname + location.search, { credentials: "same-origin", headers: { Accept: "text/html" }, cache: "no-store" });
  if (!response.ok) return null;
  const html = new DOMParser().parseFromString(await response.text(), "text/html");
  const raw = html.getElementById("accounts-table")?.dataset.table;
  return raw ? (JSON.parse(raw) as Data) : null;
}

function WebAccounts({ initial }: { initial: Data }) {
  const [data, setData] = useState(initial);
  const { links } = data;
  const go = (url: string) => location.assign(url);
  const refresh = async () => { const next = await reload(); if (next) setData(next); };
  const [backend] = useState(() => webBackend(initial.endpoints, initial.ai, async () => {}));
  backend.classification = {
    institutionNames: async () => [...new Set([...data.classification.personalInstitutions,
      ...INSTITUTIONS.map((institution) => institutionDisplayName(institution, data.context.locale))])].sort(),
    categories: async () => data.classification.categories,
    tags: async () => data.classification.tags,
  };
  backend.refresh = refresh; // always the latest closure
  const table: TableActions = {
    open: () => {},
    edit: (row) => go(link(links.edit, row.id)),
    transactions: (row) => go(link(links.transactions, row.id)),
    addTransaction: (row) => go(link(links.entry, row.id)),
    updateBalance: (row) => { history.pushState(null, "", `#account-${row.id}`); dispatchEvent(new HashChangeEvent("hashchange")); },
    importStatement: () => go(links.statements),
    archive: (row) => submit(link(links.archive, row.id), "patch"),
    unarchive: (row) => submit(link(links.unarchive, row.id), "patch"),
    remove: (row) => submit(link(links.destroy, row.id), "delete"),
    reorder: async (ids) => {
      const res = await fetch(links.reorder, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": token() },
        body: JSON.stringify({ ids: ids.filter((id) => !data.rows.find((r) => r.id === id)?.readonly) }),
        credentials: "same-origin",
      });
      if (!res.ok) throw Error(String(res.status));
      setData((old) => ({ ...old, rows: old.rows.map((row) => ({ ...row, sortOrder: ids.indexOf(row.id) })) }));
    },
  };
  const form = async (url: string, fields: Record<string, string>) => {
    const body = new FormData();
    body.append("_method", "patch");
    body.append("authenticity_token", token());
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    const res = await fetch(url, { method: "POST", body, credentials: "same-origin", headers: { "X-CSRF-Token": token() } });
    if (!res.ok) throw Error(String(res.status));
    await refresh();
  };
  return (
    <AccountsPage data={data} platform={{
      backend, table,
      statement: () => go(links.statements),
      edit: (row) => (row.readonly ? undefined : go(link(links.edit, row.id))),
      transactions: (row) => go(link(links.transactions, row.id)),
      setBaseCurrency: (code) => form(links.fx, { "fx[base_currency]": code }),
      updateCashOnHand: (amount) => form(links.profile, { "finance_profile[cash_on_hand]": amount, return_to: "accounts" }),
    }} />
  );
}

/** Wraps WebAccounts so `onMounted` (hide the fallback) only fires after React actually commits. */
function MountedWebAccounts({ initial, onMounted }: { initial: Data; onMounted: () => void }) {
  useLayoutEffect(onMounted, [onMounted]);
  return <WebAccounts initial={initial} />;
}

/** Exported for tests. Mirrors web/recurring.tsx's mountRecurring: `[data-accounts-fallback]` (the
 * plain, server-rendered page) and `[data-accounts-root]` (where React mounts) are siblings inside
 * `host`, both already in the document, so a thrown mount error can restore the fallback verbatim
 * instead of leaving `host` blank. */
export function mountAccounts(host: HTMLElement) {
  const fallback = host.querySelector<HTMLElement>("[data-accounts-fallback]");
  const mount = host.querySelector<HTMLElement>("[data-accounts-root]");
  if (!host.dataset.table || !fallback || !mount) return;
  let data: Data;
  try {
    data = JSON.parse(host.dataset.table);
  } catch {
    return; // malformed data: leave the server-rendered fallback exactly as it was, untouched
  }
  const restoreFallback = () => {
    mount.replaceChildren();
    fallback.hidden = false;
  };
  const root = createRoot(mount, { onUncaughtError: restoreFallback });
  try {
    root.render(<MountedWebAccounts initial={data} onMounted={() => { fallback.hidden = true; }} />);
  } catch {
    restoreFallback();
  }
}

const node = document.getElementById("accounts-table");
if (node) mountAccounts(node);
