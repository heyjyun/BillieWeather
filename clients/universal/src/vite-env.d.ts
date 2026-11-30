/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BILLIE_API_URL?: string;
  readonly VITE_BILLIE_IDENTITY_URL?: string;
  /** "1" only in BillieWeather Mac Dev App builds (scripts/tauri.mjs, BILLIE_VARIANT=dev). */
  readonly VITE_BILLIE_DEVELOPER_AI?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
