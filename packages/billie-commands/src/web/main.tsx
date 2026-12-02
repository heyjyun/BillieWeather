// Entry point of public/billie-command.js (built by scripts/build-web.mjs). The Rails layout renders
// an empty <div data-smart-command …> in the app's top bar; this mounts the Billie Command panel into it.
// Pages work without this file: it only adds the bar.
//
// The local parser (@nlae/core, through the remote controller) runs first, in the browser, with only
// category and page names from GET /app/command/context; a plan it fully understands is sent along as a
// candidate (`client_plan`). The server (/app/command/v1) validates, resolves, confirms and executes.

import { createRoot } from "react-dom/client";
import { webRegistry } from "../actions";
import { commandEn, commandEs, commandJa, commandKo, commandZhCN, commandZhTW, type CommandMessages } from "../messages";
import "@nlae/react/commandBar.css";
import "./commandBar.web.css";
import { CommandPanel } from "./CommandPanel";
import { PANEL_STRINGS, panelEn } from "./panelMessages";
import { createRemoteController } from "./remoteController";

const STRINGS: Record<string, CommandMessages> = { en: commandEn, "zh-CN": commandZhCN, "zh-TW": commandZhTW, ja: commandJa, ko: commandKo, es: commandEs };

function mount(node: HTMLElement) {
  if (node.dataset.smartCommandReady) return;
  node.dataset.smartCommandReady = "1";
  const locale = node.dataset.locale ?? "en";
  const csrfToken = () => document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? null;
  const local = createRemoteController({
    registry: webRegistry(),
    endpoints: { context: node.dataset.contextUrl!, preview: node.dataset.previewUrl!, execute: node.dataset.executeUrl!, undo: node.dataset.undoUrl! },
    csrfToken,
    preferHan: () => locale === "zh-CN" || locale === "zh-TW",
  });
  // One command at a time: the local session never carries a half-answered question into the next one.
  const localPlan = async (text: string) => {
    try {
      await local.context();
      return await local.submit(text);
    } finally {
      local.reset();
    }
  };
  const endpoints = { interpret: node.dataset.interpretUrl!, undo: node.dataset.commandUndoUrl!, executionTemplate: node.dataset.executionUrlTemplate!,
    reset: node.dataset.interpretUrl!.replace(/\/interpret$/, "/conversation/reset") };
  createRoot(node).render(
    <CommandPanel locale={locale} strings={STRINGS[locale] ?? commandEn} panel={PANEL_STRINGS[locale] ?? panelEn} endpoints={endpoints} csrfToken={csrfToken} localPlan={localPlan} />,
  );
  node.hidden = false;
}

function start() {
  document.querySelectorAll<HTMLElement>("[data-smart-command]").forEach(mount);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
