// Which platform this client runs on, for engine selection. Mirrors the rules ocrEngine.ts used
// before the orchestrator: iPadOS reports a Macintosh user agent with touch points.
import type { OcrPlatform } from "@billie/finance-core";

export interface PlatformProbe {
  tauri: boolean;
  userAgent: string;
  maxTouchPoints: number;
}

export function detectOcrPlatform({ tauri, userAgent, maxTouchPoints }: PlatformProbe): OcrPlatform {
  if (!tauri) return "web";
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return "ios";
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "macos";
  return "linux";
}

export function currentPlatformProbe(tauri: boolean): PlatformProbe {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return { tauri, userAgent: nav?.userAgent ?? "", maxTouchPoints: nav?.maxTouchPoints ?? 0 };
}
