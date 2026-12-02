// Local OCR performance statistics (OCR_ARCHITECTURE.md §3.4, DECISIONS.md D-9/D-10).
//
// One bucket per engine id × document type × language bucket. Counts and milliseconds only: no
// document text, file names, amounts, images or error messages ever reach this module's state,
// and every key is validated against an enumeration or a strict pattern before it is used.
import { OCR_DOCUMENT_TYPES, OCR_ENGINE_ID, type OcrAttemptOutcome, type OcrDocumentType } from "@billie/finance-core";

/** Upper edges of the latency histogram, in milliseconds; the last bucket is open. */
export const LATENCY_EDGES_MS = [100, 250, 500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000, 120_000] as const;
export const MAX_STAT_BUCKETS = 48;
export const MAX_STATS_BYTES = 32 * 1024;
export const OCR_STATS_STORAGE_KEY = "billie.ocr.stats.v1";
const SCHEMA = 1;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;

export interface OcrStatsStorage {
  read(): string | null;
  write(value: string): void;
}

export interface OcrStatBucket {
  engine: string;
  documentType: OcrDocumentType | "other";
  languages: string;
  count: number;
  successes: number;
  partials: number;
  failures: number;
  timeouts: number;
  cancellations: number;
  pages: number;
  /** Counts per LATENCY_EDGES_MS bucket, plus one for the open bucket. */
  latency: number[];
  maxMs: number;
  initCount: number;
  initTotalMs: number;
  /** Optional correction signal from the review layer: fields shown, fields the person changed. */
  correctionFields: number;
  correctionChanged: number;
  /** Sequence number of the last update, for least-recently-updated eviction. */
  touched: number;
}

export interface OcrStatSummary {
  engine: string;
  documentType: string;
  languages: string;
  count: number;
  successRate: number;
  timeouts: number;
  p50Ms: number | null;
  p90Ms: number | null;
  p99Ms: number | null;
  correctionRate: number | null;
}

export interface OcrStatKey {
  engine: string;
  documentType: string;
  languages: readonly string[];
}

const clean = {
  engine: (id: string) => (OCR_ENGINE_ID.test(id) ? id : "other"),
  documentType: (type: string): OcrDocumentType | "other" => ((OCR_DOCUMENT_TYPES as readonly string[]).includes(type) ? (type as OcrDocumentType) : "other"),
  languages: (languages: readonly string[]) => {
    const valid = [...new Set(languages.filter((language) => typeof language === "string" && LANGUAGE.test(language)))].sort().slice(0, 6);
    return valid.length > 0 ? valid.join("+") : "none";
  },
};
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0);

function emptyBucket(engine: string, documentType: OcrDocumentType | "other", languages: string): OcrStatBucket {
  return {
    engine, documentType, languages, count: 0, successes: 0, partials: 0, failures: 0, timeouts: 0, cancellations: 0, pages: 0,
    latency: new Array(LATENCY_EDGES_MS.length + 1).fill(0), maxMs: 0, initCount: 0, initTotalMs: 0, correctionFields: 0, correctionChanged: 0, touched: 0,
  };
}

/** Rebuilds a bucket from stored JSON, keeping only known numeric fields and validated keys. */
function readBucket(raw: unknown): OcrStatBucket | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.engine !== "string" || typeof item.documentType !== "string" || typeof item.languages !== "string") return null;
  const engine = clean.engine(item.engine);
  const languages = item.languages === "none" ? "none" : clean.languages(item.languages.split("+"));
  const bucket = emptyBucket(engine, clean.documentType(item.documentType), languages);
  for (const field of ["count", "successes", "partials", "failures", "timeouts", "cancellations", "pages", "maxMs", "initCount", "initTotalMs", "correctionFields", "correctionChanged", "touched"] as const) bucket[field] = count(item[field]);
  if (Array.isArray(item.latency) && item.latency.length === bucket.latency.length) bucket.latency = item.latency.map(count);
  return bucket;
}

function percentile(bucket: OcrStatBucket, fraction: number): number | null {
  const total = bucket.latency.reduce((sum, value) => sum + value, 0);
  if (total === 0) return null;
  const target = Math.ceil(total * fraction);
  let seen = 0;
  for (let index = 0; index < bucket.latency.length; index += 1) {
    seen += bucket.latency[index];
    if (seen >= target) return index < LATENCY_EDGES_MS.length ? Math.min(LATENCY_EDGES_MS[index], bucket.maxMs || LATENCY_EDGES_MS[index]) : bucket.maxMs;
  }
  return bucket.maxMs;
}

export class OcrStats {
  private buckets = new Map<string, OcrStatBucket>();
  private sequence = 0;

  constructor(private readonly storage: OcrStatsStorage | null = null) {
    try {
      const stored = storage?.read();
      if (stored) {
        const parsed = JSON.parse(stored) as { schema?: unknown; buckets?: unknown };
        if (parsed.schema === SCHEMA && Array.isArray(parsed.buckets)) {
          for (const raw of parsed.buckets.slice(0, MAX_STAT_BUCKETS)) {
            const bucket = readBucket(raw);
            if (!bucket) continue;
            this.buckets.set(this.id(bucket), bucket);
            this.sequence = Math.max(this.sequence, bucket.touched);
          }
        }
      }
    } catch {
      this.buckets.clear(); // unreadable statistics are discarded, never repaired
    }
  }

  /** One engine attempt. `latencyMs` is recognition time; `initMs` is counted only when an initialisation ran. */
  record(key: OcrStatKey, outcome: OcrAttemptOutcome, measures: { latencyMs: number; initMs?: number; pages?: number }): void {
    if (outcome === "skipped" || outcome === "input_rejected") return;
    const bucket = this.bucket(key);
    bucket.count += 1;
    if (outcome === "success") bucket.successes += 1;
    else if (outcome === "partial") bucket.partials += 1;
    else if (outcome === "timeout") bucket.timeouts += 1;
    else if (outcome === "cancelled") bucket.cancellations += 1;
    else bucket.failures += 1;
    bucket.pages += count(measures.pages);
    if (outcome === "success" || outcome === "partial") {
      const latency = count(measures.latencyMs);
      const index = LATENCY_EDGES_MS.findIndex((edge) => latency <= edge);
      bucket.latency[index < 0 ? LATENCY_EDGES_MS.length : index] += 1;
      bucket.maxMs = Math.max(bucket.maxMs, latency);
    }
    if (measures.initMs !== undefined) {
      bucket.initCount += 1;
      bucket.initTotalMs += count(measures.initMs);
    }
    this.persist();
  }

  /** Correction signal from the review layer: how many OCR-filled fields were shown and how many were changed. */
  recordCorrection(key: OcrStatKey, fields: number, changed: number): void {
    const bucket = this.bucket(key);
    bucket.correctionFields += count(fields);
    bucket.correctionChanged += Math.min(count(changed), count(fields));
    this.persist();
  }

  snapshot(): OcrStatBucket[] {
    return [...this.buckets.values()].map((bucket) => ({ ...bucket, latency: [...bucket.latency] }));
  }

  summary(): OcrStatSummary[] {
    return [...this.buckets.values()].map((bucket) => ({
      engine: bucket.engine, documentType: bucket.documentType, languages: bucket.languages, count: bucket.count,
      successRate: bucket.count === 0 ? 0 : (bucket.successes + bucket.partials) / bucket.count, timeouts: bucket.timeouts,
      p50Ms: percentile(bucket, 0.5), p90Ms: percentile(bucket, 0.9), p99Ms: percentile(bucket, 0.99),
      correctionRate: bucket.correctionFields === 0 ? null : bucket.correctionChanged / bucket.correctionFields,
    }));
  }

  serialize(): string {
    return JSON.stringify({ schema: SCHEMA, buckets: [...this.buckets.values()] });
  }

  clear(): void {
    this.buckets.clear();
    this.persist();
  }

  private id(bucket: Pick<OcrStatBucket, "engine" | "documentType" | "languages">): string {
    return `${bucket.engine}|${bucket.documentType}|${bucket.languages}`;
  }

  private bucket(key: OcrStatKey): OcrStatBucket {
    const fresh = emptyBucket(clean.engine(key.engine), clean.documentType(key.documentType), clean.languages(key.languages));
    const id = this.id(fresh);
    let bucket = this.buckets.get(id);
    if (!bucket) {
      bucket = fresh;
      this.buckets.set(id, bucket);
    }
    this.sequence += 1;
    bucket.touched = this.sequence;
    return bucket;
  }

  private evictOldest(): void {
    let oldest: string | null = null;
    let touched = Infinity;
    for (const [id, bucket] of this.buckets) if (bucket.touched < touched) { touched = bucket.touched; oldest = id; }
    if (oldest !== null) this.buckets.delete(oldest);
  }

  private persist(): void {
    while (this.buckets.size > MAX_STAT_BUCKETS) this.evictOldest();
    let serialized = this.serialize();
    while (serialized.length > MAX_STATS_BYTES && this.buckets.size > 0) {
      this.evictOldest();
      serialized = this.serialize();
    }
    try {
      this.storage?.write(serialized);
    } catch {
      // Storage full or unavailable: statistics are best effort.
    }
  }
}

/** The WebView's localStorage, wrapped so a blocked or full storage never breaks OCR. */
export function localOcrStatsStorage(): OcrStatsStorage | null {
  try {
    const storage = typeof window === "undefined" ? undefined : window.localStorage;
    if (!storage) return null;
    return {
      read: () => { try { return storage.getItem(OCR_STATS_STORAGE_KEY); } catch { return null; } },
      write: (value) => { try { storage.setItem(OCR_STATS_STORAGE_KEY, value); } catch { /* best effort */ } },
    };
  } catch {
    return null;
  }
}
