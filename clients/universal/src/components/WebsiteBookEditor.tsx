import { useI18n } from "../i18n";
import { websiteUrl } from "../services/account";
import { openExternal } from "../services/session";

const labels = {
  en: ["Edit website accounts", "Edit website budgets", "Manage website loans", "Edit website fixed assets"],
  "zh-CN": ["编辑网站账本账户", "编辑网站账本预算", "管理网站账本贷款", "编辑网站账本固定资产"],
  "zh-TW": ["編輯網站帳本帳戶", "編輯網站帳本預算", "管理網站帳本貸款", "編輯網站帳本固定資產"],
  ja: ["ウェブ帳簿の口座を編集", "ウェブ帳簿の予算を編集", "ウェブ帳簿のローンを管理", "ウェブ帳簿の固定資産を編集"],
  ko: ["웹 장부 계좌 편집", "웹 장부 예산 편집", "웹 장부 대출 관리", "웹 장부 고정 자산 편집"],
  es: ["Editar cuentas del libro web", "Editar presupuestos del libro web", "Gestionar préstamos del libro web", "Editar activos fijos del libro web"],
};
export function WebsiteBookEditor({ page }: { page: "accounts" | "budgets" | "financing" | "fixed-assets" }) {
  const { locale } = useI18n();
  const label = labels[locale][{ accounts: 0, budgets: 1, financing: 2, "fixed-assets": 3 }[page]];
  return <button type="button" className="bw-link-button" onClick={() => void openExternal(websiteUrl(`/app/${page}`, locale))}>{label} ↗</button>;
}
