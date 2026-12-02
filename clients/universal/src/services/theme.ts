/**
 * Appearance preferences kept on this device only (localStorage). Nothing here is reported,
 * synced or sent anywhere. The tokens stylesheet reads `<html data-theme>`; without it the
 * operating system's light/dark setting applies.
 */
import { normalizeDisplayMode, type SidebarDisplayMode } from "@billie/shared-types";
import { useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";

const THEME_KEY = "billie.theme";
const SIDEBAR_KEY = "billie.sidebar";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the choice lasts for this session only
  }
}

export function savedTheme(): ThemeChoice {
  const value = read(THEME_KEY);
  return value === "light" || value === "dark" ? value : "system";
}

export function applyTheme(choice: ThemeChoice) {
  if (typeof document === "undefined") return;
  if (choice === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", choice);
}

export function setTheme(choice: ThemeChoice) {
  write(THEME_KEY, choice === "system" ? null : choice);
  applyTheme(choice);
}

export function savedSidebarCollapsed(): boolean {
  return read(SIDEBAR_KEY) === "collapsed";
}

export function saveSidebarCollapsed(collapsed: boolean) {
  write(SIDEBAR_KEY, collapsed ? "collapsed" : null);
}

// Settings › Appearance › Sidebar layout: "grouped" (default; small category headings) or "flat" (the same
// entries without headings). Kept on this device only, like the theme; the key matches the website's.
// It never changes which features are shown, their categories or their order (useModules). Components
// subscribe, so a change applies everywhere at once, without a reload.
const SIDEBAR_LAYOUT_KEY = "billie.sidebarLayout";
const layoutListeners = new Set<() => void>();

export function savedSidebarLayout(): SidebarDisplayMode {
  return normalizeDisplayMode(read(SIDEBAR_LAYOUT_KEY));
}

export function saveSidebarLayout(mode: SidebarDisplayMode) {
  write(SIDEBAR_LAYOUT_KEY, mode === "flat" ? "flat" : null);
  layoutListeners.forEach((listener) => listener());
}

function subscribeSidebarLayout(listener: () => void) {
  layoutListeners.add(listener);
  return () => { layoutListeners.delete(listener); };
}

/** The sidebar layout on this device; re-renders when it changes. */
export function useSidebarLayout(): SidebarDisplayMode {
  return useSyncExternalStore(subscribeSidebarLayout, savedSidebarLayout, () => "grouped");
}
