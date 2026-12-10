import { createRoot } from "react-dom/client";
import { Overview } from "../src/overview/Overview";
import {
  position,
  type Action,
  type Context,
  type Scope,
  type Sources,
  type Projection,
} from "../src/overview/model";

const node = document.getElementById("financial-overview");
if (node) {
  const context: Context = JSON.parse(node.dataset.context!);
  const links: Record<Action, string> = JSON.parse(node.dataset.links!);
  const source = node.dataset.source!;
  const urlFor = (base: string, scope: Scope) => {
    const url = new URL(base, location.origin);
    url.searchParams.set("locale", context.locale);
    url.searchParams.set("currency", scope.currency);
    if (scope.account) url.searchParams.set("account_id", scope.account);
    url.searchParams.set("preset", scope.period.preset);
    if (scope.period.startDate && scope.period.endDate) {
      url.searchParams.set("start_date", scope.period.startDate);
      url.searchParams.set("end_date", scope.period.endDate);
    }
    return url;
  };
  function sources(scope: Scope): Sources {
    const request = async <T,>(section: Exclude<keyof Sources, "forecastBasis"> | "summary"): Promise<T> => {
      const url = urlFor(source, scope);
      url.searchParams.set("section", section);
      const res = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!res.ok) throw Error(String(res.status));
      return res.json();
    };
    type SummarySection = Exclude<keyof Sources, "forecast" | "forecastBasis">;
    type Summary = { [K in SummarySection]: Awaited<ReturnType<Sources[K]>> };
    let summary: Promise<Summary> | undefined;
    const read = async <K extends SummarySection,>(section: K): Promise<Summary[K]> => {
      try {
        return (await (summary ??= request<Summary>("summary")))[section];
      } catch {
        // Fall back to independent requests so a failed section cannot hide the others.
        return request<Summary[K]>(section);
      }
    };
    let pending: ReturnType<Sources["position"]> | undefined;
    const holdings: Sources["position"] = () =>
      (pending ??= read("position").catch((e) => {
        pending = undefined;
        throw e;
      }));
    return {
      flow: () => read("flow"),
      position: holdings,
      spending: () => read("spending"),
      recent: () => read("recent"),
      bills: () => read("bills"),
      budget: () => read("budget"),
      insight: () => read("insight"),
      // The projection does not depend on the opening balance, only its display does: both requests
      // start together instead of the forecast waiting for the position round trip. With no opening
      // balance the projection is discarded (and its failure ignored), exactly as before.
      forecast: async () => {
        const projection = request<Projection[]>("forecast");
        projection.catch(() => {});
        const opening = position(await holdings()).available;
        if (opening === null) return [];
        return (await projection).map((p) => ({ ...p, balance: opening + p.balance }));
      },
    };
  }
  createRoot(node).render(
    <Overview
      context={context}
      sources={sources}
      scopeChanged={(scope) => {
        history.replaceState(history.state, "", urlFor(location.pathname, scope));
      }}
      navigate={(action, scope, category, activity) => {
        const url =
          action === "transactions" ||
          (action === "report" && !scope.account && scope.currency === context.currency)
            ? urlFor(links[action], scope)
            : new URL(links[action], location.origin);
        url.searchParams.set("locale", context.locale);
        if (activity) url.searchParams.set("activity", activity);
        if (category) url.searchParams.set("category", category);
        location.assign(url.href);
      }}
    />,
  );
}
