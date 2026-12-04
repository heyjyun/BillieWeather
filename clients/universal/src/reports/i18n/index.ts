// Reports Studio copy in the six app locales (en, es, ja, ko, zh-CN, zh-TW), following the per-feature
// JSON convention of src/i18n (one file keyed by locale, read with the app's useI18n locale). Section,
// metric, dimension and methodology names come from the export labels (workstream E) so the screen, the
// print view and every exported file use the same words.
import { useMemo } from "react";
import { categoryLabel, interpolate, useI18n, type Locale } from "../../i18n";
import { exportLabels, type ChartLabels, type ExportLabels } from "../deps";
import copyJson from "./reports.json";

export type ReportsCopy = (typeof copyJson)["en"];
export const REPORTS_COPY = copyJson as Record<Locale, ReportsCopy>;

export function reportsCopy(locale: string): ReportsCopy {
  return (REPORTS_COPY as Record<string, ReportsCopy>)[locale] ?? REPORTS_COPY.en;
}

export interface ReportsText {
  locale: Locale;
  c: ReportsCopy;
  /** Export/registry labels (sections, metrics, dimensions, methodology) in the same locale. */
  x: ExportLabels;
  f: (template: string, vars?: Record<string, string | number>) => string;
  /** Display name of a category key path ("Food › Groceries"), translated where it is a default category. */
  category: (key: string) => string;
  /** Labels for the chart components (workstream C). */
  chart: Partial<ChartLabels>;
  templateName: (id: string, fallback?: string) => string;
  templateDescription: (id: string) => string;
}

const SEPARATOR = " › ";

export function useReportsText(): ReportsText {
  const { locale, m } = useI18n();
  return useMemo(() => {
    const c = reportsCopy(locale);
    const x = exportLabels(locale);
    const category = (key: string) => {
      if (!key || key === "__none__" || key === "Uncategorized") return x.uncategorized;
      if (key === "__other__") return x.other;
      return key.split(SEPARATOR).map((part) => categoryLabel(m, part)).join(SEPARATOR);
    };
    const value = (dimension: string, key: string): string | undefined => {
      if (dimension === "category") return category(key);
      if (dimension === "transaction_type") return (c.columns as Record<string, string>)[key];
      return undefined;
    };
    const templates = c.templates as Record<string, string[]>;
    const chart: Partial<ChartLabels> = {
      metric: (id) => (x.metrics as Record<string, string>)[id] ?? id,
      dimension: (id) => (x.dimensions as Record<string, string>)[id] ?? id,
      value,
      other: x.other,
      uncategorized: x.uncategorized,
      comparisonOf: (name) => interpolate(x.comparisonColumn, { label: name }),
      change: x.change,
      total: x.total,
      income: x.metrics.total_income,
      spending: x.metrics.total_spending,
      surplus: c.report.surplus,
      deficit: c.report.deficit,
    };
    return {
      locale, c, x, f: interpolate, category, chart,
      templateName: (id, fallback) => templates[id]?.[0] ?? fallback ?? id,
      templateDescription: (id) => templates[id]?.[1] ?? "",
    };
  }, [locale, m]);
}
