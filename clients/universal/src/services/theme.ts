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

/**
 * Settings › Appearance › Sidebar Appearance: Expanded (resizable), Compact ("Icons Only") or Hidden.
 * Kept on this device only, like the theme. Replaces the old boolean `billie.sidebar` ("collapsed" | absent);
 * an install that only ever saw the boolean is read once as Compact (collapsed) or Expanded (absent).
 */
export type SidebarMode = "expanded" | "compact" | "hidden";
const SIDEBAR_MODE_KEY = "billie.sidebar.mode";
const SIDEBAR_WIDTH_KEY = "billie.sidebar.width";
const SIDEBAR_LAST_VISIBLE_KEY = "billie.sidebar.lastVisibleMode";

export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 420;
export const SIDEBAR_WIDTH_DEFAULT = 256;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(width)));
}

const sidebarListeners = new Set<() => void>();
function notifySidebar() { sidebarListeners.forEach((listener) => listener()); }
function subscribeSidebar(listener: () => void) { sidebarListeners.add(listener); return () => { sidebarListeners.delete(listener); }; }

export function savedSidebarMode(): SidebarMode {
  const value = read(SIDEBAR_MODE_KEY);
  if (value === "expanded" || value === "compact" || value === "hidden") return value;
  return read(SIDEBAR_KEY) === "collapsed" ? "compact" : "expanded"; // one-time read of the old boolean
}

export function savedSidebarWidth(): number {
  const value = Number(read(SIDEBAR_WIDTH_KEY));
  return value > 0 ? clampSidebarWidth(value) : SIDEBAR_WIDTH_DEFAULT;
}

/** The mode to return to when leaving Hidden: the last Expanded or Compact mode, Expanded by default. */
export function savedSidebarLastVisibleMode(): "expanded" | "compact" {
  return read(SIDEBAR_LAST_VISIBLE_KEY) === "compact" ? "compact" : "expanded";
}

export function saveSidebarMode(mode: SidebarMode) {
  write(SIDEBAR_MODE_KEY, mode);
  write(SIDEBAR_KEY, null); // retire the legacy boolean once the mode is explicitly saved
  if (mode !== "hidden") write(SIDEBAR_LAST_VISIBLE_KEY, mode);
  notifySidebar();
}

/** Persisted once, when a drag or keyboard resize ends — never on every intermediate step. */
export function saveSidebarWidth(width: number) {
  write(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(width)));
  notifySidebar();
}

/** Settings › Appearance › Sidebar Appearance › Reset Sidebar Layout. Never touches Feature Library preferences. */
export function resetSidebarLayout() {
  write(SIDEBAR_MODE_KEY, null);
  write(SIDEBAR_WIDTH_KEY, null);
  write(SIDEBAR_LAST_VISIBLE_KEY, null);
  write(SIDEBAR_KEY, null);
  notifySidebar();
}

export function useSidebarMode(): SidebarMode {
  return useSyncExternalStore(subscribeSidebar, savedSidebarMode, () => "expanded");
}

export function useSidebarWidth(): number {
  return useSyncExternalStore(subscribeSidebar, savedSidebarWidth, () => SIDEBAR_WIDTH_DEFAULT);
}

/** Cmd on macOS/iOS, Ctrl everywhere else — for the Settings › Appearance shortcut hints only. */
export function shortcutModifierLabel(): string {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent || "";
  return /Mac|iPhone|iPad|iPod/.test(platform) ? "⌘" : "Ctrl";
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
