// Ask Billie in the apps: the floating assistant, its one-time financial-data prompt and
// Settings › Privacy & Permissions › Ask Billie. The wording matches the website
// (config/locales/ask_billie_global.*.yml) so every client says the same thing.
import { useI18n, type Locale } from "./index";

export type AskBillieReason = "service_unavailable" | "ai_disabled" | "permission_required" | "limit_reached" | "unavailable";
export type AskBilliePermissionState = "not_configured" | "allowed" | "denied";

const en = {
  reportedCost: "Reported cost", estimatedCost: "Estimated cost",
  launcher: "Ask Billie",
  title: "Ask Billie",
  subtitle: "Your AI Accountant & Guide",
  expand: "Expand",
  restore: "Restore size",
  minimize: "Minimize",
  you: "You",
  billie: "Billie",
  empty: "What would you like help with? Ask about BillieWeather, your books, or another topic.",
  placeholder: "Ask a question…",
  send: "Send", cancel: "Cancel",
  thinking: "Billie is thinking…",
  clear: "Clear conversation",
  offline: "Sign in and connect to the internet to use Ask Billie.",
  error: "Billie could not answer. Please try again.",
  financialOn: "Using your financial data",
  privacySettings: "Privacy & Permissions",
  prompt: {
    title: "Can Ask Billie use your financial data?",
    body: "Ask Billie sends your questions to {service} to answer them. With your permission, Billie can also read relevant records (transactions, balances, budgets, receivables, tax settings) to answer questions about your finances. Without it, Billie answers general questions and explains how BillieWeather works.",
    note: "You decide once. Change it any time in Settings › Privacy & Permissions › Ask Billie.",
    allow: "Allow financial data",
    deny: "Continue without financial data",
    error: "Billie could not save your choice. Please try again.",
  },
  status: { allowed: "Financial data: allowed", denied: "Financial data: not used", not_configured: "Financial data: not decided yet" },
  reasons: {
    service_unavailable: "Ask Billie's AI service is not turned on for this BillieWeather environment yet. Nothing is wrong with your account; please try again later.",
    ai_disabled: "BillieWeather AI is turned off for your account. Turn it on in Settings › Privacy & Permissions to use Ask Billie.",
    permission_required: "Choose whether Ask Billie may use your financial data to start.",
    limit_reached: "You have reached this month's Ask Billie limit. It resets at the start of next month.",
    unavailable: "Ask Billie is temporarily unavailable. Please try again in a few minutes.",
  } as Record<AskBillieReason, string>,
  settings: {
    title: "Ask Billie",
    intro: "Whether Ask Billie may read your financial records to answer questions. This applies to the website and the BillieWeather apps signed in to this account.",
    current: "Current setting: {state}",
    states: { allowed: "Allowed", denied: "Denied", not_configured: "Not configured (you will be asked when you first open Ask Billie)" } as Record<AskBilliePermissionState, string>,
    allowed: "Allow Ask Billie to use my financial data",
    denied: "Don't allow: general questions and product guidance only",
    revokeNote: "Turning this off stops Ask Billie from reading your records from the next question. It does not erase conversations that were already processed; clear them with Clear history in Ask Billie, or delete your data below.",
    save: "Save Ask Billie permission",
    saved: "Ask Billie permission saved.",
    error: "Billie could not save your choice. Please try again.",
  },
};

export type AskBillieCopy = typeof en;

const es: AskBillieCopy = {
  reportedCost: "Coste informado", estimatedCost: "Coste estimado",
  launcher: "Ask Billie", title: "Ask Billie", subtitle: "Tu contador y guía con IA", expand: "Ampliar", restore: "Restaurar tamaño", minimize: "Minimizar",
  you: "Tú", billie: "Billie", empty: "¿En qué te ayudo? Pregunta sobre BillieWeather, tus cuentas u otro tema.", placeholder: "Haz una pregunta…", send: "Enviar", cancel: "Cancelar",
  thinking: "Billie está pensando…", clear: "Borrar conversación", offline: "Inicia sesión y conéctate a internet para usar Ask Billie.",
  error: "Billie no pudo responder. Inténtalo de nuevo.", financialOn: "Usando tus datos financieros", privacySettings: "Privacidad y permisos",
  prompt: {
    title: "¿Puede Ask Billie usar tus datos financieros?",
    body: "Ask Billie envía tus preguntas a {service} para responderlas. Con tu permiso, Billie también puede leer los registros relevantes (transacciones, saldos, presupuestos, cuentas por cobrar, configuración fiscal) para responder preguntas sobre tus finanzas. Sin él, Billie responde preguntas generales y explica cómo funciona BillieWeather.",
    note: "Decides una sola vez. Puedes cambiarlo cuando quieras en Configuración › Privacidad y permisos › Ask Billie.",
    allow: "Permitir datos financieros", deny: "Continuar sin datos financieros", error: "Billie no pudo guardar tu elección. Inténtalo de nuevo.",
  },
  status: { allowed: "Datos financieros: permitidos", denied: "Datos financieros: no se usan", not_configured: "Datos financieros: sin decidir" },
  reasons: {
    service_unavailable: "El servicio de IA de Ask Billie aún no está activado en este entorno de BillieWeather. Tu cuenta está bien; inténtalo más tarde.",
    ai_disabled: "BillieWeather AI está desactivada en tu cuenta. Actívala en Configuración › Privacidad y permisos para usar Ask Billie.",
    permission_required: "Para empezar, elige si Ask Billie puede usar tus datos financieros.",
    limit_reached: "Alcanzaste el límite de Ask Billie de este mes. Se restablece a principios del próximo mes.",
    unavailable: "Ask Billie no está disponible temporalmente. Inténtalo de nuevo en unos minutos.",
  },
  settings: {
    title: "Ask Billie",
    intro: "Si Ask Billie puede leer tus registros financieros para responder preguntas. Se aplica al sitio web y a las apps de BillieWeather con esta cuenta.",
    current: "Configuración actual: {state}",
    states: { allowed: "Permitido", denied: "Denegado", not_configured: "Sin configurar (se te preguntará al abrir Ask Billie por primera vez)" },
    allowed: "Permitir que Ask Billie use mis datos financieros", denied: "No permitir: solo preguntas generales y ayuda del producto",
    revokeNote: "Al desactivarlo, Ask Billie deja de leer tus registros desde la siguiente pregunta. No borra las conversaciones ya procesadas; bórralas con Borrar historial en Ask Billie o elimina tus datos más abajo.",
    save: "Guardar permiso de Ask Billie", saved: "Permiso de Ask Billie guardado.", error: "Billie no pudo guardar tu elección. Inténtalo de nuevo.",
  },
};

const ja: AskBillieCopy = {
  reportedCost: "報告された費用", estimatedCost: "推定費用",
  launcher: "Billie に質問", title: "Billie に質問", subtitle: "AI 会計士＆ガイド", expand: "拡大", restore: "元のサイズに戻す", minimize: "最小化",
  you: "あなた", billie: "Billie", empty: "何をお手伝いしましょう？ BillieWeather、帳簿、その他のことを質問できます。", placeholder: "質問を入力…", send: "送信", cancel: "キャンセル",
  thinking: "Billie が考えています…", clear: "会話を消去", offline: "Billie に質問を使うには、サインインしてインターネットに接続してください。",
  error: "Billie が回答できませんでした。もう一度お試しください。", financialOn: "財務データを使用中", privacySettings: "プライバシーと権限",
  prompt: {
    title: "Billie に質問で財務データを使いますか？",
    body: "Billie に質問は、回答のために質問を {service} に送信します。許可すると、財務に関する質問に答えるため、関連する記録（取引、残高、予算、売掛金、税設定）も読み取ります。許可しない場合は、一般的な質問と BillieWeather の使い方に回答します。",
    note: "選択は一度だけです。設定 › プライバシーと権限 › Billie に質問 でいつでも変更できます。",
    allow: "財務データを許可", deny: "財務データなしで続ける", error: "選択を保存できませんでした。もう一度お試しください。",
  },
  status: { allowed: "財務データ：許可", denied: "財務データ：使用しない", not_configured: "財務データ：未選択" },
  reasons: {
    service_unavailable: "この BillieWeather 環境では、Billie に質問の AI サービスがまだ有効になっていません。アカウントに問題はありません。後でもう一度お試しください。",
    ai_disabled: "このアカウントでは BillieWeather AI がオフです。設定 › プライバシーと権限 でオンにすると Billie に質問を使えます。",
    permission_required: "始めるには、Billie に質問が財務データを使えるかどうかを選んでください。",
    limit_reached: "今月の Billie に質問の上限に達しました。来月の初めにリセットされます。",
    unavailable: "Billie に質問は一時的に利用できません。数分後にもう一度お試しください。",
  },
  settings: {
    title: "Billie に質問",
    intro: "Billie に質問が質問への回答のために財務記録を読み取れるかどうか。このアカウントでサインインしているウェブサイトと BillieWeather アプリに適用されます。",
    current: "現在の設定：{state}",
    states: { allowed: "許可", denied: "拒否", not_configured: "未設定（初めて Billie に質問を開いたときに確認します）" },
    allowed: "Billie に質問に財務データの使用を許可する", denied: "許可しない：一般的な質問と製品ガイドのみ",
    revokeNote: "オフにすると、次の質問から記録を読み取りません。すでに処理された会話は消去されません。Billie に質問の「履歴を消去」か、下のデータ削除で消去してください。",
    save: "Billie に質問の権限を保存", saved: "Billie に質問の権限を保存しました。", error: "選択を保存できませんでした。もう一度お試しください。",
  },
};

const ko: AskBillieCopy = {
  reportedCost: "보고된 비용", estimatedCost: "예상 비용",
  launcher: "Billie에게 묻기", title: "Billie에게 묻기", subtitle: "AI 회계사 & 가이드", expand: "확대", restore: "원래 크기", minimize: "최소화",
  you: "나", billie: "Billie", empty: "무엇을 도와드릴까요? BillieWeather, 장부 또는 다른 주제에 대해 물어보세요.", placeholder: "질문을 입력하세요…", send: "보내기", cancel: "취소",
  thinking: "Billie가 생각 중…", clear: "대화 지우기", offline: "Billie에게 묻기를 사용하려면 로그인하고 인터넷에 연결하세요.",
  error: "Billie가 답하지 못했습니다. 다시 시도하세요.", financialOn: "재무 데이터 사용 중", privacySettings: "개인정보 및 권한",
  prompt: {
    title: "Billie에게 묻기가 재무 데이터를 사용해도 될까요?",
    body: "Billie에게 묻기는 답변을 위해 질문을 {service}(으)로 보냅니다. 허용하면 재무 관련 질문에 답하기 위해 관련 기록(거래, 잔액, 예산, 매출채권, 세금 설정)도 읽습니다. 허용하지 않으면 일반 질문과 BillieWeather 사용법에만 답합니다.",
    note: "한 번만 선택합니다. 설정 › 개인정보 및 권한 › Billie에게 묻기에서 언제든지 바꿀 수 있습니다.",
    allow: "재무 데이터 허용", deny: "재무 데이터 없이 계속", error: "선택을 저장하지 못했습니다. 다시 시도하세요.",
  },
  status: { allowed: "재무 데이터: 허용됨", denied: "재무 데이터: 사용 안 함", not_configured: "재무 데이터: 아직 선택 안 함" },
  reasons: {
    service_unavailable: "이 BillieWeather 환경에서는 Billie에게 묻기 AI 서비스가 아직 켜져 있지 않습니다. 계정에는 문제가 없습니다. 나중에 다시 시도하세요.",
    ai_disabled: "이 계정에서 BillieWeather AI가 꺼져 있습니다. 설정 › 개인정보 및 권한에서 켜면 Billie에게 묻기를 사용할 수 있습니다.",
    permission_required: "시작하려면 Billie에게 묻기가 재무 데이터를 사용할 수 있는지 선택하세요.",
    limit_reached: "이번 달 Billie에게 묻기 한도에 도달했습니다. 다음 달 초에 초기화됩니다.",
    unavailable: "Billie에게 묻기를 일시적으로 사용할 수 없습니다. 몇 분 후 다시 시도하세요.",
  },
  settings: {
    title: "Billie에게 묻기",
    intro: "Billie에게 묻기가 질문에 답하기 위해 재무 기록을 읽을 수 있는지 여부입니다. 이 계정으로 로그인한 웹사이트와 BillieWeather 앱에 적용됩니다.",
    current: "현재 설정: {state}",
    states: { allowed: "허용", denied: "거부", not_configured: "설정 안 됨(처음 Billie에게 묻기를 열 때 물어봅니다)" },
    allowed: "Billie에게 묻기가 내 재무 데이터를 사용하도록 허용", denied: "허용 안 함: 일반 질문과 제품 안내만",
    revokeNote: "끄면 다음 질문부터 기록을 읽지 않습니다. 이미 처리된 대화는 지워지지 않습니다. Billie에게 묻기의 기록 지우기나 아래의 데이터 삭제로 지우세요.",
    save: "Billie에게 묻기 권한 저장", saved: "Billie에게 묻기 권한을 저장했습니다.", error: "선택을 저장하지 못했습니다. 다시 시도하세요.",
  },
};

const zhCN: AskBillieCopy = {
  reportedCost: "已报告费用", estimatedCost: "估算费用",
  launcher: "问问 Billie", title: "问问 Billie", subtitle: "你的 AI 会计与向导", expand: "放大", restore: "恢复大小", minimize: "最小化",
  you: "你", billie: "Billie", empty: "需要什么帮助？可以问 BillieWeather、你的账目或其他话题。", placeholder: "输入问题…", send: "发送", cancel: "取消",
  thinking: "Billie 正在思考…", clear: "清除对话", offline: "登录并联网后即可使用问问 Billie。",
  error: "Billie 无法回答，请重试。", financialOn: "正在使用你的财务数据", privacySettings: "隐私与权限",
  prompt: {
    title: "允许问问 Billie 使用你的财务数据吗？",
    body: "问问 Billie 会把你的问题发送给 {service} 来生成回答。获得你的允许后，Billie 还可以读取相关记录（交易、余额、预算、应收账款、税务设置）来回答有关你财务的问题。不允许时，Billie 只回答一般性问题并介绍 BillieWeather 的用法。",
    note: "只需选择一次。可随时在 设置 › 隐私与权限 › 问问 Billie 中更改。",
    allow: "允许使用财务数据", deny: "不使用财务数据，继续", error: "无法保存你的选择，请重试。",
  },
  status: { allowed: "财务数据：已允许", denied: "财务数据：不使用", not_configured: "财务数据：尚未选择" },
  reasons: {
    service_unavailable: "此 BillieWeather 环境尚未开启问问 Billie 的 AI 服务。你的账户没有问题，请稍后再试。",
    ai_disabled: "你的账户已关闭 BillieWeather AI。请在 设置 › 隐私与权限 中开启后使用问问 Billie。",
    permission_required: "开始前，请选择问问 Billie 是否可以使用你的财务数据。",
    limit_reached: "你已达到本月问问 Billie 的使用上限，下个月初重置。",
    unavailable: "问问 Billie 暂时不可用，请几分钟后再试。",
  },
  settings: {
    title: "问问 Billie",
    intro: "问问 Billie 是否可以读取你的财务记录来回答问题。适用于以此账户登录的网站和 BillieWeather 应用。",
    current: "当前设置：{state}",
    states: { allowed: "已允许", denied: "已拒绝", not_configured: "未设置（首次打开问问 Billie 时会询问你）" },
    allowed: "允许问问 Billie 使用我的财务数据", denied: "不允许：只回答一般性问题和产品指南",
    revokeNote: "关闭后，问问 Billie 从下一个问题起不再读取你的记录。已处理过的对话不会被删除；可在问问 Billie 中点“清除记录”，或在下方删除你的数据。",
    save: "保存问问 Billie 权限", saved: "已保存问问 Billie 权限。", error: "无法保存你的选择，请重试。",
  },
};

const zhTW: AskBillieCopy = {
  reportedCost: "已回報費用", estimatedCost: "估算費用",
  launcher: "問問 Billie", title: "問問 Billie", subtitle: "你的 AI 會計與嚮導", expand: "放大", restore: "還原大小", minimize: "最小化",
  you: "你", billie: "Billie", empty: "需要什麼幫助？可以問 BillieWeather、你的帳目或其他話題。", placeholder: "輸入問題…", send: "傳送", cancel: "取消",
  thinking: "Billie 正在思考…", clear: "清除對話", offline: "登入並連上網路後即可使用問問 Billie。",
  error: "Billie 無法回答，請重試。", financialOn: "正在使用你的財務資料", privacySettings: "隱私與權限",
  prompt: {
    title: "允許問問 Billie 使用你的財務資料嗎？",
    body: "問問 Billie 會把你的問題傳送給 {service} 來產生回答。取得你的允許後，Billie 也可以讀取相關紀錄（交易、餘額、預算、應收帳款、稅務設定）來回答有關你財務的問題。不允許時，Billie 只回答一般問題並介紹 BillieWeather 的用法。",
    note: "只需選擇一次。可隨時在 設定 › 隱私與權限 › 問問 Billie 中變更。",
    allow: "允許使用財務資料", deny: "不使用財務資料，繼續", error: "無法儲存你的選擇，請重試。",
  },
  status: { allowed: "財務資料：已允許", denied: "財務資料：不使用", not_configured: "財務資料：尚未選擇" },
  reasons: {
    service_unavailable: "此 BillieWeather 環境尚未開啟問問 Billie 的 AI 服務。你的帳戶沒有問題，請稍後再試。",
    ai_disabled: "你的帳戶已關閉 BillieWeather AI。請在 設定 › 隱私與權限 中開啟後使用問問 Billie。",
    permission_required: "開始前，請選擇問問 Billie 是否可以使用你的財務資料。",
    limit_reached: "你已達到本月問問 Billie 的使用上限，下個月初重設。",
    unavailable: "問問 Billie 暫時無法使用，請幾分鐘後再試。",
  },
  settings: {
    title: "問問 Billie",
    intro: "問問 Billie 是否可以讀取你的財務紀錄來回答問題。適用於以此帳戶登入的網站和 BillieWeather 應用程式。",
    current: "目前設定：{state}",
    states: { allowed: "已允許", denied: "已拒絕", not_configured: "未設定（第一次開啟問問 Billie 時會詢問你）" },
    allowed: "允許問問 Billie 使用我的財務資料", denied: "不允許：只回答一般問題和產品指南",
    revokeNote: "關閉後，問問 Billie 從下一個問題起不再讀取你的紀錄。已處理過的對話不會被刪除；可在問問 Billie 中點「清除紀錄」，或在下方刪除你的資料。",
    save: "儲存問問 Billie 權限", saved: "已儲存問問 Billie 權限。", error: "無法儲存你的選擇，請重試。",
  },
};

export const askBillieMessages: Record<Locale, AskBillieCopy> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

export function useAskBillieCopy(): AskBillieCopy {
  const { locale } = useI18n();
  return askBillieMessages[locale] ?? en;
}
