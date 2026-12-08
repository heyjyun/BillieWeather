// Input sets: the synthetic corpus (split from the corpus module, if it exists) and the real-engine replay documents.
import { currencyExponent } from "../../../src/universal/currency";
import type { H1Case, H1Split } from "../corpus/types";
import { replayDocuments } from "../replay";
import type { BenchCase } from "./adapters";

export async function loadCorpus(split: H1Split): Promise<BenchCase[]> {
  try {
    // A variable specifier with the extension: resolved at run time, so the bench still runs while the corpus module does not exist.
    const specifier = "../corpus/index.ts";
    const module = (await import(/* @vite-ignore */ specifier)) as { buildCorpus?: (split: H1Split) => H1Case[] | Promise<H1Case[]> };
    return module.buildCorpus ? [...(await module.buildCorpus(split))] : [];
  } catch (error) {
    if (/Cannot find|Failed to (load|resolve)|ERR_MODULE_NOT_FOUND/i.test(String((error as Error)?.message))) return [];
    throw error;
  }
}

export function replayDeviceCurrency(id: string): string {
  if (id.includes("ko")) return "KRW";
  if (id.includes("zh-Hans")) return "CNY";
  if (id.includes("zh-Hant")) return "TWD";
  if (id.includes("ja")) return "JPY";
  if (id.startsWith("en-")) return "USD";
  return "EUR";
}

/** The ten statements read by the real PP-OCRv6 engine, as transactions-only cases (no description, currency or docType truth). */
export function loadReplay(): BenchCase[] {
  return replayDocuments().map((doc) => {
    const currency = replayDeviceCurrency(doc.id);
    const exponent = currencyExponent(currency);
    const minor = (text: string) => Math.round(Number(text) * 10 ** exponent);
    return {
      id: `replay:${doc.id}`, split: "dev", family: "replay", language: doc.id.split("-statement")[0].split("-columns")[0], corruptions: [], ocr: doc.ocr,
      deviceCurrency: currency, today: "2026-12-08", transactionsOnly: true,
      truth: {
        docType: "bank_statement", currency, exponent, support: "clean",
        statement: {
          openingMinor: null, closingMinor: null, periodStart: null, periodEnd: null,
          transactions: doc.rows.map((row) => ({ date: row.date, description: "", amountMinor: minor(row.amount), balanceMinor: minor(row.balance), page: 1 })),
        },
      },
    } satisfies BenchCase;
  });
}
