// Copy for loan repayment schedules on the Recurring & Bills page (LoanPaymentPanel), in every supported
// language. Kept beside recurringMessages.ts so the shared page copy stays untouched.

const en = {
  badge: "Loan",
  title: "Loan payment",
  nextSplit: "Next payment split (Financing Engine)",
  principal: "Principal", interest: "Interest", fees: "Fees", escrow: "Escrow",
  estimated: "Estimated",
  estimatedHelp: "Calculated from the loan terms. The lender's statement wins.",
  incomplete: "Interest unknown: Mark as paid is refused so nothing is booked as principal. Record this payment on Financing with the interest from your lender's statement.",
  local: "This device has no loan terms. A payment marked as paid here is kept as \"allocation pending\": it leaves your paying account but does not reduce the loan until you enter its interest.",
  pendingTitle: "Allocation pending",
  pendingCount: "{count} payment(s) waiting for their interest",
  pendingItem: "{date} · {amount}",
  interestRequired: "Enter the interest (0 only if there really was none).",
  allocate: "Allocate",
  allocated: "Payment split: {principal} principal reduces the loan.",
  undo: "Undo",
  undone: "Allocation undone; the payment is pending again.",
  verified: "Verified against the lender statement", linkBank: "Link bank transaction", unlinkBank: "Unlink bank transaction",
  openFinancing: "Open Financing",
  problems: {
    interest_required: "Enter the interest (0 only if there really was none).",
    negative_amount: "Amounts must be 0 or more.",
    parts_exceed_payment: "Interest, fees and escrow are more than the payment.",
    failed: "The payment could not be split. Nothing was changed.",
  },
};

export type LoanPaymentMessages = typeof en;

const zhCN: LoanPaymentMessages = {
  badge: "贷款", title: "贷款还款", nextSplit: "下一期拆分（融资引擎）",
  principal: "本金", interest: "利息", fees: "费用", escrow: "托管款", estimated: "估算",
  estimatedHelp: "根据贷款条款计算，以贷款方对账单为准。",
  incomplete: "利息未知：为避免整笔记为本金，“标记已付”会被拒绝。请在融资页面用贷款方对账单上的利息记录这笔还款。",
  local: "此设备上没有贷款条款。在这里标记已付的还款会保留为“待拆分”：从付款账户扣除，但在你填写利息之前不会减少贷款本金。",
  pendingTitle: "待拆分", pendingCount: "{count} 笔还款等待填写利息", pendingItem: "{date} · {amount}",
  interestRequired: "请输入利息（只有确实没有利息时才填 0）。", allocate: "拆分",
  allocated: "已拆分：{principal} 本金减少了贷款。", undo: "撤销", undone: "已撤销拆分，这笔还款恢复为待拆分。",
  verified: "已与贷款机构对账单核对", linkBank: "关联银行流水", unlinkBank: "取消关联银行流水",
  openFinancing: "打开融资",
  problems: { interest_required: "请输入利息（只有确实没有利息时才填 0）。", negative_amount: "金额必须为 0 或以上。",
    parts_exceed_payment: "利息、费用和托管款超过了还款额。", failed: "无法拆分这笔还款，未做任何更改。" },
};

const zhTW: LoanPaymentMessages = {
  badge: "貸款", title: "貸款還款", nextSplit: "下一期拆分（融資引擎）",
  principal: "本金", interest: "利息", fees: "費用", escrow: "託管款", estimated: "估算",
  estimatedHelp: "根據貸款條款計算，以貸款方對帳單為準。",
  incomplete: "利息未知：為避免整筆記為本金，「標記已付」會被拒絕。請在融資頁面用貸款方對帳單上的利息記錄這筆還款。",
  local: "此裝置上沒有貸款條款。在這裡標記已付的還款會保留為「待拆分」：從付款帳戶扣除，但在你填寫利息之前不會減少貸款本金。",
  pendingTitle: "待拆分", pendingCount: "{count} 筆還款等待填寫利息", pendingItem: "{date} · {amount}",
  interestRequired: "請輸入利息（只有確實沒有利息時才填 0）。", allocate: "拆分",
  allocated: "已拆分：{principal} 本金減少了貸款。", undo: "復原", undone: "已復原拆分，這筆還款恢復為待拆分。",
  verified: "已與貸款機構對帳單核對", linkBank: "連結銀行交易", unlinkBank: "解除銀行交易連結",
  openFinancing: "開啟融資",
  problems: { interest_required: "請輸入利息（只有確實沒有利息時才填 0）。", negative_amount: "金額必須為 0 或以上。",
    parts_exceed_payment: "利息、費用和託管款超過了還款額。", failed: "無法拆分這筆還款，未做任何變更。" },
};

const ja: LoanPaymentMessages = {
  badge: "ローン", title: "ローン返済", nextSplit: "次回の内訳（資金調達エンジン）",
  principal: "元金", interest: "利息", fees: "手数料", escrow: "エスクロー", estimated: "推定",
  estimatedHelp: "ローン条件から計算しています。貸し手の明細が優先されます。",
  incomplete: "利息が不明です。全額が元金として計上されないよう「支払済み」は拒否されます。貸し手の明細の利息を使って「資金調達」で記録してください。",
  local: "この端末にはローン条件がありません。ここで支払済みにした返済は「内訳待ち」として残ります。支払元口座からは引かれますが、利息を入力するまでローン残高は減りません。",
  pendingTitle: "内訳待ち", pendingCount: "{count} 件の返済が利息の入力を待っています", pendingItem: "{date} · {amount}",
  interestRequired: "利息を入力してください（本当になかった場合のみ0）。", allocate: "内訳を確定",
  allocated: "内訳を確定しました：元金 {principal} がローンを減らしました。", undo: "取り消す", undone: "内訳を取り消しました。返済は再び内訳待ちです。",
  verified: "貸付明細と照合済み", linkBank: "銀行取引を関連付ける", unlinkBank: "銀行取引との関連付けを解除",
  openFinancing: "資金調達を開く",
  problems: { interest_required: "利息を入力してください（本当になかった場合のみ0）。", negative_amount: "金額は0以上にしてください。",
    parts_exceed_payment: "利息・手数料・エスクローが支払額を超えています。", failed: "内訳を確定できませんでした。何も変更していません。" },
};

const ko: LoanPaymentMessages = {
  badge: "대출", title: "대출 상환", nextSplit: "다음 상환 분할 (금융 엔진)",
  principal: "원금", interest: "이자", fees: "수수료", escrow: "에스크로", estimated: "추정",
  estimatedHelp: "대출 조건으로 계산했습니다. 대출 기관 명세서가 우선합니다.",
  incomplete: "이자를 알 수 없습니다. 전액이 원금으로 기록되지 않도록 '납부 완료'는 거부됩니다. 대출 기관 명세서의 이자로 금융에서 기록하세요.",
  local: "이 기기에는 대출 조건이 없습니다. 여기서 납부 완료로 표시한 상환은 '분할 대기'로 남습니다. 출금 계좌에서는 빠지지만 이자를 입력하기 전까지 대출 잔액은 줄지 않습니다.",
  pendingTitle: "분할 대기", pendingCount: "상환 {count}건이 이자 입력을 기다립니다", pendingItem: "{date} · {amount}",
  interestRequired: "이자를 입력하세요(정말 없었을 때만 0).", allocate: "분할",
  allocated: "분할 완료: 원금 {principal}이(가) 대출을 줄였습니다.", undo: "되돌리기", undone: "분할을 되돌렸습니다. 상환이 다시 분할 대기 상태입니다.",
  verified: "대출 명세서와 대조 완료", linkBank: "은행 거래 연결", unlinkBank: "은행 거래 연결 해제",
  openFinancing: "금융 열기",
  problems: { interest_required: "이자를 입력하세요(정말 없었을 때만 0).", negative_amount: "금액은 0 이상이어야 합니다.",
    parts_exceed_payment: "이자·수수료·에스크로가 상환액보다 많습니다.", failed: "상환을 분할하지 못했습니다. 변경된 것은 없습니다." },
};

const es: LoanPaymentMessages = {
  badge: "Préstamo", title: "Pago de préstamo", nextSplit: "Reparto del próximo pago (motor de financiación)",
  principal: "Capital", interest: "Interés", fees: "Comisiones", escrow: "Depósito en garantía", estimated: "Estimado",
  estimatedHelp: "Calculado con las condiciones del préstamo. Prevalece el extracto del prestamista.",
  incomplete: "Interés desconocido: «Marcar como pagado» se rechaza para no registrar todo como capital. Registra este pago en Financiación con el interés del extracto del prestamista.",
  local: "Este dispositivo no tiene las condiciones del préstamo. Un pago marcado aquí como pagado queda «pendiente de reparto»: sale de la cuenta de pago, pero no reduce el préstamo hasta que indiques su interés.",
  pendingTitle: "Pendiente de reparto", pendingCount: "{count} pago(s) esperando su interés", pendingItem: "{date} · {amount}",
  interestRequired: "Indica el interés (0 solo si realmente no hubo).", allocate: "Repartir",
  allocated: "Pago repartido: {principal} de capital reduce el préstamo.", undo: "Deshacer", undone: "Reparto deshecho; el pago vuelve a estar pendiente.",
  verified: "Verificado con el extracto del préstamo", linkBank: "Vincular movimiento bancario", unlinkBank: "Desvincular movimiento bancario",
  openFinancing: "Abrir Financiación",
  problems: { interest_required: "Indica el interés (0 solo si realmente no hubo).", negative_amount: "Los importes deben ser 0 o más.",
    parts_exceed_payment: "Interés, comisiones y depósito superan el pago.", failed: "No se pudo repartir el pago. No se cambió nada." },
};

const messages: Record<string, LoanPaymentMessages> = { en, "zh-CN": zhCN, "zh-TW": zhTW, ja, ko, es };
export const loanPaymentCopy = (locale: string): LoanPaymentMessages => messages[locale] ?? en;
export const loanPaymentLocales = Object.keys(messages);
