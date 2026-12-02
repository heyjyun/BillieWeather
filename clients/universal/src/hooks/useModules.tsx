// Feature Library state: which modules are in the sidebar. Whether a module can be used never depends
// on it (isModuleEnabled: every module available in the app works). Independent of the interface mode
// and the active ledger.
import {
  arrangeCategories, changeLayout, emptyLayout, enabledModules, hiddenModules, isAvailable, isInSidebar, isModuleEnabled, newCustomCategoryId, normalizeLayout,
  setSidebarOrder as orderPreferences, setSidebarStructure, sidebarCategories, sidebarModules,
  type LayoutChange, type ModuleCategory, type ModuleDefinition, type ModulePreferences, type SidebarLayout, type SidebarStructure,
} from "@billie/shared-types";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ModulePreferenceRequestError, fetchModulePreferences, putModulePreferences } from "../services/modulePreferenceApi";
import { chooseSidebar, loadModulePreferences, saveModulePreferences } from "../services/modulePreferences";
import {
  acknowledgeMutation, acknowledgeOrder, canSyncChoice, canSyncOrder, displayedPreferences, enqueueOrder, enqueuePreference, freezeMutation, freezeOrder,
  isSnapshot, loadReplica, observeSnapshot, resolvePreference, restoreReplicaDefaults, saveReplica, serverVisible, type ModuleConflict, type ModuleReplica,
} from "../services/moduleSync";

type SyncStatus = "local" | "synced" | "pending" | "error" | "storage_error";

interface ModulesContextValue {
  preferences: ModulePreferences;
  /** Whether the module can be used in the app. Never depends on the sidebar. */
  usable: (id: string) => boolean;
  /** Whether the module has a sidebar entry. */
  inSidebar: (id: string) => boolean;
  /** The sidebar entries, in the person's order, category by category (Settings follows them, always). */
  sidebarList: ModuleDefinition[];
  /** The sidebar by category: shown modules only, empty categories left out. Flat mode shows the same list without headings. */
  sidebarGroups: ModuleCategory[];
  /**
   * Every category with its modules usable in the app, in the person's order (Sidebar customization, Feature
   * Library). Includes custom categories and emptied catalog categories (possibly without modules).
   */
  libraryGroups: ModuleCategory[];
  /** The person's category structure (custom categories, names, moved features). */
  layout: SidebarLayout;
  /**
   * Applies one structure change (create, rename, delete, move a category or move a feature to another
   * category) and saves it with the order. Returns false when the change is not allowed (nothing saved).
   */
  changeStructure: (change: LayoutChange) => boolean;
  /** A new custom category id, for `changeStructure({ type: "create", ... })`. */
  newCategoryId: () => string;
  /** Shows or hides every usable feature of a category. */
  setCategoryVisible: (group: string, visible: boolean) => void;
  /** Restores the default categories (no custom ones, original names and assignments) and order; the selection stays. */
  restoreDefaultOrder: () => void;
  /** Restores the default features (Financial Overview and AI Insight); the order stays. */
  restoreDefaultSelection: () => void;
  /** Usable modules without a sidebar entry (opened from Settings or the Feature Library). */
  hiddenList: ModuleDefinition[];
  setSidebarVisible: (id: string, visible: boolean) => void;
  /** Saves the order of the sidebar entries (ids as the person arranged them). */
  setSidebarOrder: (ids: string[]) => void;
  restoreSidebarDefaults: () => void;
  status: SyncStatus;
  conflicts: Record<string, ModuleConflict>;
  /** The account's sidebar choice, for a conflict. */
  serverInSidebar: (id: string) => boolean;
  resolve: (id: string, keepLocal: boolean) => void;
}

interface Props {
  ownerKey: string | null;
  accountId?: string | null;
  getToken?: () => string | null;
  offline?: boolean;
  children: ReactNode;
}

const ModulesContext = createContext<ModulesContextValue | null>(null);
// Outside a provider (a page rendered on its own, e.g. in a test) the catalog defaults apply, exactly
// as for a person with no stored choice. "Everything on" here used to hide whether a page works for a
// default account.
const usable = (id: string) => isModuleEnabled(id, "app");
const fallback: ModulesContextValue = {
  preferences: { format: 1, modules: {} }, usable, inSidebar: (id) => isInSidebar(id, null, "app"),
  sidebarList: sidebarModules(null, "app"), hiddenList: hiddenModules(null, "app"),
  sidebarGroups: sidebarCategories(null, "app"), libraryGroups: usableGroups(null, null), layout: emptyLayout(), changeStructure: () => false, newCategoryId: () => newCustomCategoryId(),
  setCategoryVisible: () => undefined, restoreDefaultOrder: () => undefined, restoreDefaultSelection: () => undefined,
  setSidebarVisible: () => undefined, setSidebarOrder: () => undefined, restoreSidebarDefaults: () => undefined, status: "local", conflicts: {}, serverInSidebar: (id) => isInSidebar(id, null, "app"), resolve: () => undefined,
};
const noToken = () => null;

/** Categories listed in the app: with a feature usable here, custom ones (even empty) and emptied catalog ones. */
function usableGroups(order: readonly string[] | null | undefined, layout: SidebarLayout | null | undefined): ModuleCategory[] {
  return arrangeCategories(order, layout)
    .filter((group) => group.modules.length === 0 || group.modules.some((module) => isAvailable(module, "app")))
    .map((group) => ({ ...group, modules: group.modules.filter((module) => isAvailable(module, "app")) }));
}
const SYNC_BUILD_ENABLED = import.meta.env.VITE_BILLIE_MODULE_SYNC !== "0";
const POLL_MS = 30_000;

export function ModulesProvider({ ownerKey, accountId, getToken = noToken, offline = false, children }: Props) {
  const [local, setLocal] = useState(() => loadModulePreferences(ownerKey));
  const [replica, setReplica] = useState<ModuleReplica | null>(() => accountId ? loadReplica(accountId, local) : null);
  const current = useRef(replica);
  const wake = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState<SyncStatus>(replica?.snapshot ? "synced" : "local");

  const commit = useCallback((next: ModuleReplica): boolean => {
    current.current = next;
    setReplica(next);
    const saved = saveReplica(next);
    if (!saved) setStatus("storage_error");
    // Keep a rollback copy only after the first-sync choices and pending acknowledgments settle.
    if (saved && next.snapshot && !next.pending.length && !Object.keys(next.conflicts).length) {
      saveModulePreferences(ownerKey, displayedPreferences(next));
    }
    return saved;
  }, [ownerKey]);

  const preferences = replica ? displayedPreferences(replica) : local;

  const setSidebarVisible = (id: string, visible: boolean) => {
    const state = current.current;
    if (!state) return setLocal((previous) => chooseSidebar(ownerKey, previous, id, visible));
    const next = enqueuePreference(state, id, visible);
    if (next !== state && commit(next)) setStatus("pending");
    wake.current?.();
  };

  const setSidebarOrder = (ids: string[]) => {
    const state = current.current;
    if (!state) {
      return setLocal((previous) => {
        const next = orderPreferences(previous, ids, "app");
        saveModulePreferences(ownerKey, next);
        return next;
      });
    }
    const next = enqueueOrder(state, orderPreferences(displayedPreferences(state), ids, "app").order ?? []);
    if (commit(next)) setStatus(canSyncOrder(next) ? "pending" : status);
    wake.current?.();
  };

  // Saves an order together with a category structure (custom categories, names, moved features).
  const saveStructure = (structure: SidebarStructure) => {
    const state = current.current;
    const keys = structure.order.filter((id) => usable(id));
    if (!state) {
      setLocal((previous) => {
        const next = setSidebarStructure(previous, { order: keys, layout: structure.layout });
        saveModulePreferences(ownerKey, next);
        return next;
      });
      return;
    }
    const next = enqueueOrder(state, keys, normalizeLayout(structure.layout));
    if (commit(next)) setStatus(canSyncOrder(next) ? "pending" : status);
    wake.current?.();
  };

  const layout = normalizeLayout(preferences.layout);
  const changeStructure = (change: LayoutChange): boolean => {
    const result = changeLayout(preferences.order, layout, change);
    if (change.type !== "move_category" && JSON.stringify(result.layout) === JSON.stringify(layout)
      && JSON.stringify(result.order) === JSON.stringify(arrangeCategories(preferences.order, layout).flatMap((group) => group.modules.map((module) => module.id)))) return false;
    saveStructure(result);
    return true;
  };

  const restoreSidebarDefaults = () => {
    const state = current.current;
    if (!state) {
      setLocal((previous) => {
        const choices = { ...previous.modules };
        for (const module of enabledModules("app")) delete choices[module.id];
        const next = { format: previous.format, modules: choices };
        saveModulePreferences(ownerKey, next);
        return next;
      });
      return;
    }
    const next = restoreReplicaDefaults(state);
    if (next !== state && commit(next)) setStatus("pending");
    wake.current?.();
  };

  const setCategoryVisible = (group: string, visible: boolean) => {
    const category = arrangeCategories(preferences.order, layout).find((item) => item.id === group);
    for (const module of category?.modules ?? []) {
      if (isAvailable(module, "app") && isInSidebar(module.id, preferences, "app") !== visible) setSidebarVisible(module.id, visible);
    }
  };

  const restoreDefaultOrder = () => saveStructure({ order: [], layout: emptyLayout() });

  const restoreDefaultSelection = () => {
    for (const module of enabledModules("app")) {
      if (isInSidebar(module.id, preferences, "app") !== module.defaultSidebarVisible) setSidebarVisible(module.id, module.defaultSidebarVisible);
    }
  };

  const resolve = (id: string, keepLocal: boolean) => {
    const state = current.current;
    if (state && commit(resolvePreference(state, id, keepLocal))) setStatus("pending");
    wake.current?.();
  };

  useEffect(() => {
    if (!accountId || !SYNC_BUILD_ENABLED) return;
    const owner = accountId;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let retryCount = 0;
    let rerun = false;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      if (!signal.aborted) timer = setTimeout(() => void run(), ms);
    };

    async function run() {
      if (signal.aborted || !current.current) return;
      if (running) {
        rerun = true;
        return;
      }
      clearTimeout(timer);
      let state = current.current;
      const token = getToken();
      if (!token || offline || navigator.onLine === false) {
        if (state.pending.length) setStatus("pending");
        return;
      }
      const active = () => !signal.aborted && getToken() === token;
      running = true;
      let next = POLL_MS;
      try {
        if (!state.snapshot) {
          const remote = await fetchModulePreferences(token, signal);
          if (!active()) return;
          if (!isSnapshot(remote, owner)) throw new Error("Wrong module preference account");
          state = observeSnapshot(current.current!, remote);
          if (!commit(state)) return;
          if (!state.pending.length && !(state.orderPending.length && canSyncOrder(state))) {
            setStatus("synced");
            retryCount = 0;
            return;
          }
        }
        while (state.pending.some((item) => canSyncChoice(item.moduleKey)) && active()) {
          state = freezeMutation(state);
          const item = state.pending[0];
          if (!item?.request || !commit(state)) return;
          const reply = await putModulePreferences(token, item.request, signal);
          if (!active()) return;
          state = acknowledgeMutation(current.current!, item.id, reply);
          if (!commit(state)) return;
        }
        while (state.orderPending.length && canSyncOrder(state) && active()) {
          state = freezeOrder(state);
          const item = state.orderPending[0];
          if (!item?.request || !commit(state)) return;
          const reply = await putModulePreferences(token, item.request, signal);
          if (!active()) return;
          state = acknowledgeOrder(current.current!, item.id, reply);
          if (!commit(state)) return;
        }
        const remote = await fetchModulePreferences(token, signal);
        if (!active()) return;
        if (!isSnapshot(remote, owner)) throw new Error("Wrong module preference account");
        state = observeSnapshot(current.current!, remote);
        if (commit(state)) setStatus(state.pending.length || (state.orderPending.length && canSyncOrder(state)) ? "pending" : "synced");
        retryCount = 0;
      } catch (error) {
        if (!active()) return;
        if (error instanceof ModulePreferenceRequestError && error.status === 404) {
          if (!state.snapshot) saveModulePreferences(ownerKey, displayedPreferences(current.current!));
          setStatus(state.snapshot ? "pending" : "local");
        } else {
          setStatus("error");
          if (!(error instanceof ModulePreferenceRequestError) || ![401, 409, 422].includes(error.status ?? 0)) {
            retryCount += 1;
            next = Math.min(60_000, 1_000 * (2 ** Math.min(retryCount, 6))) + Math.random() * 500;
          }
        }
      } finally {
        running = false;
        if (active()) schedule(rerun ? 0 : next);
        rerun = false;
      }
    }

    const trigger = () => { void run(); };
    const foreground = () => { if (document.visibilityState === "visible") trigger(); };
    wake.current = trigger;
    window.addEventListener("online", trigger);
    document.addEventListener("visibilitychange", foreground);
    trigger();
    return () => {
      controller.abort();
      clearTimeout(timer);
      wake.current = null;
      window.removeEventListener("online", trigger);
      document.removeEventListener("visibilitychange", foreground);
    };
  }, [accountId, commit, getToken, offline, ownerKey]);

  const inSidebar = (id: string) => isInSidebar(id, preferences, "app");
  const serverInSidebar = (id: string) => {
    const choice = replica?.snapshot?.modules[id];
    return choice ? serverVisible(choice) : isInSidebar(id, null, "app");
  };
  return (
    <ModulesContext.Provider value={{
      preferences, usable, inSidebar, sidebarList: sidebarModules(preferences, "app"), hiddenList: hiddenModules(preferences, "app"),
      sidebarGroups: sidebarCategories(preferences, "app"), libraryGroups: usableGroups(preferences.order, layout), layout, changeStructure, newCategoryId: () => newCustomCategoryId(),
      setCategoryVisible, restoreDefaultOrder, restoreDefaultSelection,
      setSidebarVisible, setSidebarOrder, restoreSidebarDefaults, status, conflicts: replica?.conflicts ?? {}, resolve, serverInSidebar,
    }}>
      {children}
    </ModulesContext.Provider>
  );
}

export function useModules(): ModulesContextValue {
  return useContext(ModulesContext) ?? fallback;
}
