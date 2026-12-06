// Multi-Account copy (docs/architecture/multi-account.md §4): account selector, chooser, Manage accounts.
import { useI18n, type Locale } from "./index";

export interface AccountsCopy {
  menuLabel: string; switchSection: string; actionsSection: string; current: string; signedOut: string; switching: string;
  addAccount: string; manageAccounts: string; signOutCurrent: string; signOutAll: string;
  expired: string; offline: string; limitReached: string;
  chooserTitle: string; chooserHint: string; signInAgain: string; useAnother: string; backTo: string; addTitle: string; addHint: string;
  manageHint: string; remove: string; signOutOne: string; statusSignedIn: string; confirmAll: string; confirmRemove: string; cancel: string;
}

const en: AccountsCopy = {
  menuLabel: "Accounts", switchSection: "Switch account", actionsSection: "Account actions", current: "Current account", signedOut: "Signed out", switching: "Switching…",
  addAccount: "Add another account", manageAccounts: "Manage accounts", signOutCurrent: "Sign out of current account", signOutAll: "Sign out of all accounts",
  expired: "{name} is signed out on this device. Sign in again to use it.", offline: "Could not reach BillieWeather. You are still signed in as {name}.", limitReached: "This device already has the most accounts it can keep ({max}). Remove one in Manage accounts first.",
  chooserTitle: "Choose an account", chooserHint: "Pick an account to continue, or sign in with another one.", signInAgain: "Sign in again", useAnother: "Use another account", backTo: "Back to {name}", addTitle: "Add another account", addHint: "Your current account stays signed in on this device.",
  manageHint: "Removing an account only signs it out on this device. It never deletes the account or any of its data.", remove: "Remove from this device", signOutOne: "Sign out", statusSignedIn: "Signed in", confirmAll: "Sign out of every account on this device?", confirmRemove: "Remove {name} from this device?", cancel: "Cancel",
};
const zhCN: AccountsCopy = {
  menuLabel: "账户", switchSection: "切换账户", actionsSection: "账户操作", current: "当前账户", signedOut: "已退出", switching: "正在切换…",
  addAccount: "添加其他账户", manageAccounts: "管理账户", signOutCurrent: "退出当前账户", signOutAll: "退出所有账户",
  expired: "{name} 在此设备上已退出登录，请重新登录后使用。", offline: "无法连接 BillieWeather，仍保持登录 {name}。", limitReached: "此设备最多可保存 {max} 个账户。请先在“管理账户”中移除一个。",
  chooserTitle: "选择账户", chooserHint: "选择一个账户继续，或登录其他账户。", signInAgain: "重新登录", useAnother: "使用其他账户", backTo: "返回 {name}", addTitle: "添加其他账户", addHint: "当前账户仍会保持登录。",
  manageHint: "移除账户只会在此设备上退出登录，不会删除账户或其任何数据。", remove: "从此设备移除", signOutOne: "退出登录", statusSignedIn: "已登录", confirmAll: "退出此设备上的所有账户？", confirmRemove: "从此设备移除 {name}？", cancel: "取消",
};
const zhTW: AccountsCopy = {
  menuLabel: "帳戶", switchSection: "切換帳戶", actionsSection: "帳戶操作", current: "目前帳戶", signedOut: "已登出", switching: "正在切換…",
  addAccount: "新增其他帳戶", manageAccounts: "管理帳戶", signOutCurrent: "登出目前帳戶", signOutAll: "登出所有帳戶",
  expired: "{name} 在此裝置上已登出，請重新登入後使用。", offline: "無法連線到 BillieWeather，仍維持登入 {name}。", limitReached: "此裝置最多可保存 {max} 個帳戶。請先在「管理帳戶」中移除一個。",
  chooserTitle: "選擇帳戶", chooserHint: "選擇一個帳戶繼續，或登入其他帳戶。", signInAgain: "重新登入", useAnother: "使用其他帳戶", backTo: "返回 {name}", addTitle: "新增其他帳戶", addHint: "目前帳戶仍會保持登入。",
  manageHint: "移除帳戶只會在此裝置上登出，不會刪除帳戶或其任何資料。", remove: "從此裝置移除", signOutOne: "登出", statusSignedIn: "已登入", confirmAll: "登出此裝置上的所有帳戶？", confirmRemove: "從此裝置移除 {name}？", cancel: "取消",
};
const ja: AccountsCopy = {
  menuLabel: "アカウント", switchSection: "アカウントを切り替え", actionsSection: "アカウント操作", current: "現在のアカウント", signedOut: "ログアウト済み", switching: "切り替え中…",
  addAccount: "別のアカウントを追加", manageAccounts: "アカウントを管理", signOutCurrent: "現在のアカウントからログアウト", signOutAll: "すべてのアカウントからログアウト",
  expired: "{name} はこのデバイスでログアウトされています。使うには再度ログインしてください。", offline: "BillieWeather に接続できません。引き続き {name} でログインしています。", limitReached: "このデバイスに保存できるアカウントは最大 {max} 件です。先に「アカウントを管理」で1件削除してください。",
  chooserTitle: "アカウントを選択", chooserHint: "続行するアカウントを選ぶか、別のアカウントでログインしてください。", signInAgain: "再ログイン", useAnother: "別のアカウントを使う", backTo: "{name} に戻る", addTitle: "別のアカウントを追加", addHint: "現在のアカウントはログインしたままです。",
  manageHint: "アカウントの削除は、このデバイスでのログアウトだけを行います。アカウントやそのデータは削除されません。", remove: "このデバイスから削除", signOutOne: "ログアウト", statusSignedIn: "ログイン中", confirmAll: "このデバイスのすべてのアカウントからログアウトしますか？", confirmRemove: "{name} をこのデバイスから削除しますか？", cancel: "キャンセル",
};
const ko: AccountsCopy = {
  menuLabel: "계정", switchSection: "계정 전환", actionsSection: "계정 작업", current: "현재 계정", signedOut: "로그아웃됨", switching: "전환 중…",
  addAccount: "다른 계정 추가", manageAccounts: "계정 관리", signOutCurrent: "현재 계정에서 로그아웃", signOutAll: "모든 계정에서 로그아웃",
  expired: "{name} 계정은 이 기기에서 로그아웃되었습니다. 사용하려면 다시 로그인하세요.", offline: "BillieWeather에 연결할 수 없습니다. 계속 {name} 계정으로 로그인되어 있습니다.", limitReached: "이 기기에는 계정을 최대 {max}개까지 저장할 수 있습니다. 먼저 '계정 관리'에서 하나를 제거하세요.",
  chooserTitle: "계정 선택", chooserHint: "계속할 계정을 선택하거나 다른 계정으로 로그인하세요.", signInAgain: "다시 로그인", useAnother: "다른 계정 사용", backTo: "{name}(으)로 돌아가기", addTitle: "다른 계정 추가", addHint: "현재 계정은 로그인된 상태로 유지됩니다.",
  manageHint: "계정을 제거하면 이 기기에서만 로그아웃됩니다. 계정이나 데이터는 삭제되지 않습니다.", remove: "이 기기에서 제거", signOutOne: "로그아웃", statusSignedIn: "로그인됨", confirmAll: "이 기기의 모든 계정에서 로그아웃할까요?", confirmRemove: "{name} 계정을 이 기기에서 제거할까요?", cancel: "취소",
};
const es: AccountsCopy = {
  menuLabel: "Cuentas", switchSection: "Cambiar de cuenta", actionsSection: "Acciones de cuenta", current: "Cuenta actual", signedOut: "Sesión cerrada", switching: "Cambiando…",
  addAccount: "Añadir otra cuenta", manageAccounts: "Administrar cuentas", signOutCurrent: "Cerrar sesión de la cuenta actual", signOutAll: "Cerrar sesión de todas las cuentas",
  expired: "{name} tiene la sesión cerrada en este dispositivo. Inicia sesión de nuevo para usarla.", offline: "No se pudo conectar con BillieWeather. Sigues con la sesión de {name}.", limitReached: "Este dispositivo ya guarda el máximo de cuentas ({max}). Elimina una en Administrar cuentas.",
  chooserTitle: "Elige una cuenta", chooserHint: "Elige una cuenta para continuar o inicia sesión con otra.", signInAgain: "Iniciar sesión de nuevo", useAnother: "Usar otra cuenta", backTo: "Volver a {name}", addTitle: "Añadir otra cuenta", addHint: "Tu cuenta actual sigue con la sesión iniciada.",
  manageHint: "Eliminar una cuenta solo cierra su sesión en este dispositivo. Nunca borra la cuenta ni sus datos.", remove: "Quitar de este dispositivo", signOutOne: "Cerrar sesión", statusSignedIn: "Sesión iniciada", confirmAll: "¿Cerrar la sesión de todas las cuentas de este dispositivo?", confirmRemove: "¿Quitar {name} de este dispositivo?", cancel: "Cancelar",
};

export const accountsMessages: Record<Locale, AccountsCopy> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

export function useAccountsCopy(): AccountsCopy {
  const { locale } = useI18n();
  return accountsMessages[locale as Locale] ?? en;
}

/** The name shown for an account: nickname, else email. */
export const displayName = (account: { nickname: string | null; email: string }): string => account.nickname?.trim() || account.email;
