import type { ReactElement } from "react";
// Account and institution icons. BillieWeather ships no verified institution logos, so every account
// uses a consistent generic glyph for its type, with the institution's initial when one is known.
// When verified logo assets exist, add them here (keyed by normalized institution name) — never fetch
// third-party logos at runtime.
const LIABILITY = new Set(["credit_card", "loan", "mortgage", "auto_loan", "personal_loan"]);

const glyphs: Record<string, ReactElement> = {
  bank: <path d="M3 8h14L10 3.5 3 8ZM4.5 8v6M8 8v6M12 8v6M15.5 8v6M3 16h14" />,
  card: <><rect x="2.5" y="5" width="15" height="10" rx="2" /><path d="M2.5 8.5h15M5.5 12.5h3" /></>,
  cash: <><rect x="2.5" y="5.5" width="15" height="9" rx="1.5" /><circle cx="10" cy="10" r="2" /></>,
  wallet: <><path d="M3.5 6.5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-11Z" /><path d="M3.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h8" /><circle cx="13" cy="11.5" r="1" /></>,
  growth: <><path d="M3 15.5l4.5-4.5 3 3L17 7.5" /><path d="M12.5 7.5H17V12" /></>,
  home: <path d="M3.5 9.5 10 4l6.5 5.5M5.5 8v8h9V8" />,
  loan: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5v7M12 8.2c-.4-.7-1.2-1.1-2-1.1-1.1 0-2 .6-2 1.5 0 2 4 1.1 4 3 0 .9-.9 1.5-2 1.5-.9 0-1.7-.4-2.1-1.1" /></>,
  other: <><circle cx="10" cy="10" r="6.5" /><path d="M7 10h6" /></>,
  // The shared "car" glyph (packages/design-tokens icons.car) redrawn on this 20px grid.
  car: <><path d="M4.2 14H2.5v-3.7L4.6 6h8.3l2.9 4.5h1.7V14h-1.5M7.6 14h4.8M2.5 10.5h13M9.2 6v4.5" /><circle cx="5.9" cy="14.1" r="1.6" /><circle cx="14.1" cy="14.1" r="1.6" /></>,
};

export function glyphFor(type: string) {
  if (type === "credit_card") return "card";
  if (type === "cash") return "cash";
  if (type === "payment_app") return "wallet";
  if (["investment", "retirement", "receivable"].includes(type)) return "growth";
  if (type === "mortgage") return "home";
  if (type === "auto_loan") return "car";
  if (LIABILITY.has(type)) return "loan";
  if (["checking", "savings", "term_deposit"].includes(type)) return "bank";
  return type ? "other" : "bank";
}

export function InstitutionIcon({ name, type, size = "md" }: { name?: string | null; type: string; size?: "sm" | "md" }) {
  const initial = (name ?? "").trim().charAt(0).toLocaleUpperCase();
  return (
    <span className={`aa-icon aa-icon-${size}` + (LIABILITY.has(type) ? " aa-icon-liability" : "")} aria-hidden="true">
      <svg viewBox="0 0 20 20">{glyphs[glyphFor(type)]}</svg>
      {initial && <b>{initial}</b>}
    </span>
  );
}
