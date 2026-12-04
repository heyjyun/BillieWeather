// Chart colors for Reports 2.0, derived only from the design tokens (docs/design/BRAND_SYSTEM.md §7).
//
// Stable category colors: a category's color is a deterministic hash of its canonical key over the
// validated categorical palette viz0..viz6, so "Groceries" is the same color in every chart, report,
// export and theme slot, regardless of which other categories are present or how rows are sorted.
// The palette is the token palette that passes ≥ 3:1 against the plot surface and the color-vision
// ΔE checks in both themes (packages/design-tokens/test/tokens.test.ts); no other hue is invented here.
// Seven slots mean two categories can share a hue in one chart: such collisions get a decal pattern
// (colorsWithCollisions), and every chart also carries labels/legend, so color is never the only signal.
// Reserved keys keep their semantic tokens: "Other" → vizOther, uncategorized → vizUncategorized.
// User-defined category colors (the `colorsFor` input) always win.
import { color, font, space, type ColorTokens, type ThemeName } from "@billie/design-tokens";

export type ChartTheme = ThemeName;

export const OTHER_KEYS = new Set(["__other__", "Other"]);
export const UNCATEGORIZED_KEYS = new Set(["", "__uncategorized__", "Uncategorized"]);

export function tokens(theme: ChartTheme): ColorTokens {
  return color[theme];
}

export function categoricalPalette(theme: ChartTheme): string[] {
  const t = tokens(theme);
  return [t.viz0, t.viz1, t.viz2, t.viz3, t.viz4, t.viz5, t.viz6];
}

/** FNV-1a 32-bit over the UTF-16 code units: stable across platforms, runs and JS engines. */
export function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The palette slot a category key always maps to (-1 for Other/uncategorized, which use their own tokens). */
export function paletteSlot(key: string): number {
  if (OTHER_KEYS.has(key) || UNCATEGORIZED_KEYS.has(key)) return -1;
  return stableHash(key) % 7;
}

export type ColorsFor = (key: string) => string | null | undefined;

/** The stable color of one category key in a theme. */
export function categoryColor(key: string, theme: ChartTheme, colorsFor?: ColorsFor): string {
  const custom = colorsFor?.(key);
  if (custom) return custom;
  const t = tokens(theme);
  if (OTHER_KEYS.has(key)) return t.vizOther;
  if (UNCATEGORIZED_KEYS.has(key)) return t.vizUncategorized;
  return categoricalPalette(theme)[paletteSlot(key)];
}

export interface KeyedColor { key: string; color: string; /** True when an earlier key in this chart already has the same color. */ collides: boolean }

/** Colors for a chart's keys, flagging within-chart collisions (they get a decal so they stay distinguishable). */
export function colorsWithCollisions(keys: readonly string[], theme: ChartTheme, colorsFor?: ColorsFor): KeyedColor[] {
  const seen = new Set<string>();
  return keys.map((key) => {
    const value = categoryColor(key, theme, colorsFor);
    const collides = seen.has(value);
    seen.add(value);
    return { key, color: value, collides };
  });
}

/** Semantic series colors (direction, not judgment): always paired with sign/labels by the option builder. */
export function semanticColors(theme: ChartTheme) {
  const t = tokens(theme);
  return { income: t.vizIncome, spending: t.vizExpense, positive: t.positive, negative: t.negative, neutral: t.neutral, actual: t.vizActual };
}

/** Metrics that read as money in or money out keep their semantic color instead of a categorical slot. */
export function metricColor(metricId: string, index: number, theme: ChartTheme): string {
  const s = semanticColors(theme);
  if (["total_income", "cash_inflows", "project_revenue", "assets"].includes(metricId)) return s.income;
  if (["total_spending", "cash_outflows", "project_expenses", "liabilities", "recurring_spending"].includes(metricId)) return s.spending;
  return categoricalPalette(theme)[index % 7];
}

/** Sequential ramp (low → high) for heatmaps: a quiet neutral to the sky actual-series hue. */
export function sequentialRamp(theme: ChartTheme): string[] {
  const t = tokens(theme);
  return [t.surfaceMuted, t.brandSky, t.vizActual];
}

/** Diverging ramp (negative → zero → positive) for heatmaps over signed values. */
export function divergingRamp(theme: ChartTheme): string[] {
  const t = tokens(theme);
  return [t.negative, t.surfaceMuted, t.positive];
}

export const chartFont = { family: font.family, size: font.size, weight: font.weight };
export const chartSpace = space;

/** Mutes a #RRGGBB color for comparison series (alpha), keeping the hue so the legend pairs them. */
export function muted(hex: string, alpha = 0.45): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const n = parseInt(match[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
