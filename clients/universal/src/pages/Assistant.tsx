// Legacy route kept only so old deep links/bookmarks to "assistant" still land somewhere real: AI
// Insight 2.0 (2026-12-04) unified the app's entry point onto the Financial Intelligence Center
// (pages/Insights.tsx), the same page Web already used (packages/shared-types/schema/module-catalog.json
// ai_assistant.destination.app). The former cards here — a natural-language "Open Command Bar"
// instruction (redundant with the global command bar and Ask Billie), the one-click AI classification
// panel (now Categories' own, and Transactions' toolbar action), and a device-only "ask your ledger"
// card (folded into the Dev-only AI Connections page's own gating) — are retired, not hidden.
import { Insights } from "./Insights";

export function Assistant() {
  return <Insights />;
}
