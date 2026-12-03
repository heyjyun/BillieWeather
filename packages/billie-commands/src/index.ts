// @billie/commands — BillieWeather's typed commands, shared by every platform: definitions (the
// single source of truth), command-bar strings in every interface language, and message translation.
export * from "./actions";
export * from "./messages";
export * from "./translate";
export * from "./intelligence";
// Billie Command previews proposed by AI agents, and the command bar's cards, for contextual assistants.
export * from "./web/proposals";
export {
  conversationId, resetConversationId, createCommandClient, newRequestId, sequencer, currentPage, sameSitePath, CommandTransportError,
  type CommandClient, type CommandEvent, type CommandEndpoints, type InterpretBody,
} from "./web/commandClient";
// reduce/INITIAL/Clarification: the same interpret->clarify->confirm->done event state machine the
// global command bar runs, reused (not reimplemented) by any other embedded, page-specific assistant
// that talks to the real BillieCommand protocol directly (see CategoriesAssistant.tsx).
export { AccountBatchEditor, CardView, Clarification, reduce, INITIAL, ASK_BILLIE_CODES, type PanelState } from "./web/CommandPanel";
export { PANEL_STRINGS, fill as fillPanelMessage, type PanelMessages } from "./web/panelMessages";
