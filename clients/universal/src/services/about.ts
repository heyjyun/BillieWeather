// About BillieWeather in the apps: what this build is (src-tauri/src/about.rs) and, when signed in, what the
// server runs (GET /api/client/v1/about, lib/billie_release.rb). Nothing here is secret or user data.
import { invoke } from "@tauri-apps/api/core";
import { AccountError, API_ORIGIN, networkFailure } from "./account";
import { isTauri } from "./platform";

/** The client API namespace this app calls. A server reporting another contract needs a matching app. */
export const API_CONTRACT = "client/v1";

export interface AppBuild {
  version: string;
  build: string;
  commit: string;
  environment: "development" | "production" | "test";
  platform: string;
  arch: string;
}

export interface ServerRelease {
  version: string;
  revision: string;
  environment: string;
  api_contract: string;
  feature_catalog: number;
  settings_registry: number;
  developer?: {
    schema_migration?: string;
    knowledge_engine?: string;
    knowledge_schema?: number;
    baie?: Array<{ tier: string; family: string; model: string; enabled: boolean; configured: boolean }>;
  };
}

/** The installed app's own build, or null in a plain browser preview (no native shell). */
export async function appBuild(): Promise<AppBuild | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<AppBuild>("about_build");
  } catch {
    return null;
  }
}

export async function serverRelease(token: string, signal: AbortSignal): Promise<ServerRelease> {
  try {
    const response = await fetch(API_ORIGIN + "/api/client/v1/about", {
      signal, cache: "no-store", credentials: "omit",
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
    });
    if (!response.ok) throw new AccountError(response.status === 401 ? "unauthorized" : "unknown");
    const body = await response.json() as Partial<ServerRelease> | null;
    if (!body || typeof body.version !== "string" || typeof body.revision !== "string" || typeof body.api_contract !== "string") {
      throw new AccountError("unknown");
    }
    return body as ServerRelease;
  } catch (error) {
    if (error instanceof AccountError) throw error;
    throw new AccountError(networkFailure());
  }
}

export const compatible = (server: Pick<ServerRelease, "api_contract">) => server.api_contract === API_CONTRACT;
