import { defaultCategoryByName, defaultCategoryLabel, defaultCategoryName, UNCATEGORIZED } from "@billie/finance-core";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { en, type Messages } from "./en";
import { es } from "./es";
import { ja } from "./ja";
import { ko } from "./ko";
import { zhCN } from "./zh-CN";
import { zhTW } from "./zh-TW";

export const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "ko", "es"] as const;
export type Locale = (typeof LOCALES)[number];
export const MESSAGES: Record<Locale, Messages> = { en, "zh-CN": zhCN, "zh-TW": zhTW, ja, ko, es };

const STORAGE_KEY = "billie.locale";

// Which default (system key) each of the open book's categories carries, set by FinanceProvider when the
// book's categories are read. Without it, a name that is a default's English name counts as that default.
let categoryKeys: Map<string, string | null> | null = null;

/** Tells categoryLabel which default each category of the open book is (null: none known yet). */
export function setCategoryKeys(rows: ReadonlyArray<{ name: string; key: string | null }> | null): void {
  categoryKeys = rows ? new Map(rows.map((row) => [row.name.toLowerCase(), row.key])) : null;
}

/**
 * A category's name in the interface language. A default category is translated only while its stored
 * name is still the default English name for its key (schema/default-categories.json labels); a renamed
 * default and the person's own categories are shown exactly as typed. Uncategorized is always translated.
 */
export function categoryLabel(m: Messages, name: string): string {
  const own = m.categories as Record<string, string>;
  if (name === UNCATEGORIZED) return own.Uncategorized ?? name;
  const key = categoryKeys ? categoryKeys.get(name.toLowerCase()) ?? null : defaultCategoryByName(name)?.key ?? null;
  if (!key || defaultCategoryName(key) !== name) return name;
  if (Object.prototype.hasOwnProperty.call(own, name)) return own[name];
  const locale = LOCALES.find((code) => MESSAGES[code] === m) ?? "en";
  return locale === "en" ? name : defaultCategoryLabel(key, locale) ?? name;
}

export const isLocale = (value: unknown): value is Locale => typeof value === "string" && (LOCALES as readonly string[]).includes(value);

/** Same rules as the Rails site: exact match, then Chinese script/region, then the base language. */
export function detectLocale(preferences: readonly string[]): Locale {
  for (const preference of preferences) {
    const lower = preference.toLowerCase();
    const exact = LOCALES.find((locale) => locale.toLowerCase() === lower);
    if (exact) return exact;
    const parts = lower.split("-");
    if (parts[0] === "zh") {
      const traditional = parts.includes("hant") || (!parts.includes("hans") && parts.some((part) => ["tw", "hk", "mo"].includes(part)));
      return traditional ? "zh-TW" : "zh-CN";
    }
    const base = LOCALES.find((locale) => locale === parts[0]);
    if (base) return base;
  }
  return "en";
}

function initialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // storage unavailable
  }
  return detectLocale(typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]);
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;
interface I18nValue { locale: Locale; setLocale: (locale: Locale) => void; m: Messages; t: Translate }

const I18nContext = createContext<I18nValue | null>(null);

const PLURAL = /\{(\w+),\s*plural,((?:\s*(?:=\d+|\w+)\s*\{[^{}]*\})+)\s*\}/g;
const PLURAL_FORM = /(=\d+|\w+)\s*\{([^{}]*)\}/g;
const pluralRules = new Map<string, Intl.PluralRules>();

/**
 * Fills {name} placeholders and ICU-style plurals, `{count, plural, one {# account} other {# accounts}}`
 * (PWA-148). The form is chosen by CLDR rules for `locale` (Intl.PluralRules); `=0` style exact forms win,
 * `other` is the fallback, and `#` stands for the number. Languages without plurals only need `other`.
 */
export function interpolate(text: string, vars: Record<string, string | number> = {}, locale: string = "en"): string {
  const withPlurals = text.replace(PLURAL, (match, name: string, forms: string) => {
    if (!(name in vars)) return match;
    const n = Number(vars[name]);
    const table = new Map([...forms.matchAll(PLURAL_FORM)].map((m) => [m[1], m[2]] as const));
    let rules = pluralRules.get(locale);
    if (!rules) { rules = new Intl.PluralRules(locale); pluralRules.set(locale, rules); }
    const chosen = table.get(`=${n}`) ?? table.get(rules.select(n)) ?? table.get("other") ?? "";
    return chosen.replace(/#/g, String(vars[name]));
  });
  return withPlurals.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export function I18nProvider({ children, initial }: { children: ReactNode; initial?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(initial ?? initialLocale);
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // storage unavailable
    }
  }, []);
  // Also for the language found at startup, not only after a change: screen readers pronounce by it.
  useLayoutEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const value = useMemo<I18nValue>(() => {
    const m = MESSAGES[locale];
    const t: Translate = (key, vars) => {
      const text = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], m);
      return interpolate(typeof text === "string" ? text : key, vars, locale);
    };
    return { locale, setLocale, m, t };
  }, [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}

export function LanguageSelect({ id, onChange }: { id: string; onChange?: (locale: Locale) => void }) {
  const { locale, setLocale } = useI18n();
  return (
    <select id={id} value={locale} onChange={(event) => { const next = event.target.value as Locale; setLocale(next); onChange?.(next); }}>
      {LOCALES.map((code) => <option key={code} value={code}>{MESSAGES[code].languageName}</option>)}
    </select>
  );
}
