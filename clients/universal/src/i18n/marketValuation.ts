// Live cryptocurrency holding valuation copy (docs/architecture/accounts-redesign.md §13/§16):
// the status badge, "as of" timestamp and "price unavailable" states shown wherever a crypto
// holding's market value appears (Accounts & Assets, Overview, Reports). Mirrors the status
// vocabulary already used on the website (Finance::MarketData::Domain::PRICING_STATUSES) and the
// Settings → Market Data section's own locale keys. Self-contained, like multiCurrency.ts, so the
// shared accounts table and overview bundles can both import it without a React provider.

const en = {
  value: "Market value",
  asOf: "as of {time}",
  unavailable: "Price unavailable",
  partial: "{count} holdings priced; {missing} unavailable",
  status: {
    live: "Live",
    recent: "Recent",
    cached: "Cached",
    delayed: "Delayed",
    stale: "Stale",
    unavailable: "Unavailable",
  },
};
export type MarketValuationCopy = typeof en;
export type MarketValuationLocale = "en" | "zh-CN" | "zh-TW" | "ja" | "ko" | "es";

export const marketValuationMessages: Record<MarketValuationLocale, MarketValuationCopy> = {
  en,
  "zh-CN": {
    value: "市场价值",
    asOf: "截至 {time}",
    unavailable: "价格不可用",
    partial: "{count} 项持仓已定价；{missing} 项不可用",
    status: {
      live: "实时",
      recent: "近期",
      cached: "缓存",
      delayed: "延迟",
      stale: "过期",
      unavailable: "不可用",
    },
  },
  "zh-TW": {
    value: "市場價值",
    asOf: "截至 {time}",
    unavailable: "價格不可用",
    partial: "{count} 項持倉已定價；{missing} 項不可用",
    status: {
      live: "即時",
      recent: "近期",
      cached: "快取",
      delayed: "延遲",
      stale: "過期",
      unavailable: "不可用",
    },
  },
  "ja": {
    value: "時価評価額",
    asOf: "{time} 時点",
    unavailable: "価格を取得できません",
    partial: "{count} 件に価格あり、{missing} 件取得不可",
    status: {
      live: "ライブ",
      recent: "直近",
      cached: "キャッシュ",
      delayed: "遅延",
      stale: "古い",
      unavailable: "取得不可",
    },
  },
  "ko": {
    value: "시가 평가액",
    asOf: "{time} 기준",
    unavailable: "가격 정보 없음",
    partial: "{count}건 가격 적용, {missing}건 가격 없음",
    status: {
      live: "실시간",
      recent: "최근",
      cached: "캐시됨",
      delayed: "지연",
      stale: "오래됨",
      unavailable: "사용 불가",
    },
  },
  "es": {
    value: "Valor de mercado",
    asOf: "a las {time}",
    unavailable: "Precio no disponible",
    partial: "{count} posiciones valoradas; {missing} no disponibles",
    status: {
      live: "En vivo",
      recent: "Reciente",
      cached: "En caché",
      delayed: "Retrasado",
      stale: "Desactualizado",
      unavailable: "No disponible",
    },
  },
};

export function marketValuationCopy(locale: string): MarketValuationCopy {
  return marketValuationMessages[locale as MarketValuationLocale] ?? en;
}
