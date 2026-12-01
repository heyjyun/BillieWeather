// Settings › Features & Sidebar: the Feature Library and, in BillieWeather Mac Dev App only, the
// device-local AI Connections switch.
import { lazy, Suspense } from "react";
import { DEVELOPER_AI } from "../services/ai/contract";
import { FeatureManager } from "../pages/FeatureLibrary";
import type { SectionProps } from "./registry";

export function FeatureLibrarySection({ shell }: SectionProps) {
  return <FeatureManager embedded open={shell?.openModule} />;
}

// Public builds never load it: DEVELOPER_AI is false at build time there.
const DeveloperAiSection = DEVELOPER_AI ? lazy(() => import("../components/ai/DeveloperAiSection")) : null;

/** Mac Dev App only: the device-local AI Connections switch (never synced). Renders nothing elsewhere. */
export function DeveloperAiSettings({ shell }: SectionProps) {
  if (!DeveloperAiSection) return null;
  return <Suspense fallback={null}><DeveloperAiSection openPage={shell ? () => shell.go("ai-connections") : undefined} /></Suspense>;
}
