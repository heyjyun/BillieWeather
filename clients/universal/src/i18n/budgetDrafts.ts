// Copy for the budget draft workspace inside "Plan with Billie" (components/BudgetDraftWorkspace.tsx), in
// all six supported languages. Server refusal codes (Finance::BudgetDrafts) map to `codes`; unknown codes
// fall back to `codes.failed`.
import { useI18n, type Locale } from "./index";

const en = {
  heading: "Budget drafts",
  intro: "Review and edit a budget plan before anything is saved. Nothing changes until you confirm.",
  newDraft: "Start a draft",
  saved: "Saved drafts",
  open: "Open", discard: "Discard draft", untitled: "Untitled budget",
  fields: { name: "Budget name", method: "Budgeting method", period: "Period", amount: "Amount or funding", currency: "Currency" },
  methods: { simple: "Simple spending limit", category: "Category-based", envelope: "Envelope", percentage: "Percentage-based", zero_based: "Zero-based", goal: "Goal-based", revenue_expense: "Revenue & expense", hybrid: "Custom / hybrid" },
  periods: { month: "Monthly", year: "Yearly" },
  lines: { heading: "Allocations", label: "Line", amount: "Amount", percent: "Percent", kind: "Type", add: "Add line", remove: "Remove {label}" },
  kinds: { spending: "Spending", savings: "Savings", debt: "Debt" },
  sources: { verified: "Verified price", historical: "Historical", user: "Your estimate", estimate: "Billie estimate", unknown: "Unknown" },
  totals: { planned: "Planned", unallocated: "Unallocated", savings: "Savings", invalid: "{count} line(s) need an amount", over: "Allocations exceed the total" },
  preview: { heading: "Financial impact", update: "Check plan", spentSoFar: "Spent so far this period", remaining: "Remaining", stale: "You edited the plan. Check it again before confirming.", expires: "This proposal expires at {time}." },
  confirm: { acknowledge: "I reviewed this plan and want to activate this budget.", activate: "Confirm and activate", save: "Save draft", reject: "Reject", done: "Budget activated.", draftSaved: "Draft saved. It is not active.", undo: "Undo", undone: "Undone." },
  codes: {
    invalid: "Some fields need attention.", not_activatable: "This plan can be saved as a draft but not activated yet.", expired: "This proposal expired. Check the plan again.",
    stale_proposal: "The plan changed since it was checked. Check it again.", forbidden: "This proposal belongs to another account.", wrong_book: "This proposal was made for another book.",
    wrong_environment: "This proposal was made in another environment.", confirmation_required: "Tick the confirmation box first.", idempotency_conflict: "This confirmation was already used for a different plan.",
    changed_since: "The budget changed since; it can no longer be undone.", already_undone: "Already undone.", not_found: "That draft no longer exists.", not_draft: "That budget is no longer a draft.",
    rejected: "Proposal rejected. Nothing was changed.", failed: "Something went wrong. Nothing was changed.",
  },
  issues: { required: "Required", invalid: "Invalid", invalid_amount: "Enter an amount like 120 or 120.50", duplicate: "Duplicate line", taken: "A budget for this scope and period already exists", over_allocated: "Over-allocated", over_100: "Percentages exceed 100%", unverified: "A verified price needs its source and retrieval time", unknown_values: "Some costs are unknown", not_fully_allocated: "Every dollar needs a job before activation", not_supported: "This method has no allocation lines", expected_not_confirmed: "Plan relies on income that is expected but not yet confirmed", differs_from_book: "Currency differs from your book", estimated_values: "Includes Billie estimates" },
};

export type BudgetDraftsCopy = typeof en;

const es: BudgetDraftsCopy = {
  heading: "Borradores de presupuesto",
  intro: "Revisa y edita un plan de presupuesto antes de guardar nada. Nada cambia hasta que confirmes.",
  newDraft: "Empezar un borrador", saved: "Borradores guardados", open: "Abrir", discard: "Descartar borrador", untitled: "Presupuesto sin nombre",
  fields: { name: "Nombre del presupuesto", method: "Método", period: "Periodo", amount: "Importe o fondos", currency: "Moneda" },
  methods: { simple: "Límite de gasto simple", category: "Por categorías", envelope: "Sobres", percentage: "Por porcentajes", zero_based: "Base cero", goal: "Por metas", revenue_expense: "Ingresos y gastos", hybrid: "Personalizado / híbrido" },
  periods: { month: "Mensual", year: "Anual" },
  lines: { heading: "Asignaciones", label: "Línea", amount: "Importe", percent: "Porcentaje", kind: "Tipo", add: "Añadir línea", remove: "Quitar {label}" },
  kinds: { spending: "Gasto", savings: "Ahorro", debt: "Deuda" },
  sources: { verified: "Precio verificado", historical: "Histórico", user: "Tu estimación", estimate: "Estimación de Billie", unknown: "Desconocido" },
  totals: { planned: "Planificado", unallocated: "Sin asignar", savings: "Ahorro", invalid: "{count} línea(s) necesitan importe", over: "Las asignaciones superan el total" },
  preview: { heading: "Impacto financiero", update: "Revisar plan", spentSoFar: "Gastado en este periodo", remaining: "Restante", stale: "Editaste el plan. Revísalo de nuevo antes de confirmar.", expires: "Esta propuesta caduca a las {time}." },
  confirm: { acknowledge: "Revisé este plan y quiero activar este presupuesto.", activate: "Confirmar y activar", save: "Guardar borrador", reject: "Rechazar", done: "Presupuesto activado.", draftSaved: "Borrador guardado. No está activo.", undo: "Deshacer", undone: "Deshecho." },
  codes: {
    invalid: "Algunos campos necesitan atención.", not_activatable: "Este plan se puede guardar como borrador, pero aún no activar.", expired: "La propuesta caducó. Revisa el plan de nuevo.",
    stale_proposal: "El plan cambió desde la revisión. Revísalo de nuevo.", forbidden: "Esta propuesta pertenece a otra cuenta.", wrong_book: "Esta propuesta se hizo para otro libro.",
    wrong_environment: "Esta propuesta se hizo en otro entorno.", confirmation_required: "Marca primero la casilla de confirmación.", idempotency_conflict: "Esta confirmación ya se usó para otro plan.",
    changed_since: "El presupuesto cambió; ya no se puede deshacer.", already_undone: "Ya se deshizo.", not_found: "Ese borrador ya no existe.", not_draft: "Ese presupuesto ya no es un borrador.",
    rejected: "Propuesta rechazada. No se cambió nada.", failed: "Algo salió mal. No se cambió nada.",
  },
  issues: { required: "Obligatorio", invalid: "No válido", invalid_amount: "Escribe un importe como 120 o 120.50", duplicate: "Línea duplicada", taken: "Ya existe un presupuesto para este ámbito y periodo", over_allocated: "Sobreasignado", over_100: "Los porcentajes superan el 100%", unverified: "Un precio verificado necesita su fuente y hora de consulta", unknown_values: "Hay costes desconocidos", not_fully_allocated: "Cada unidad necesita un destino antes de activar", not_supported: "Este método no tiene líneas", expected_not_confirmed: "El plan depende de ingresos esperados aún no confirmados", differs_from_book: "La moneda difiere de la de tu libro", estimated_values: "Incluye estimaciones de Billie" },
};

const ja: BudgetDraftsCopy = {
  heading: "予算の下書き",
  intro: "保存する前に予算プランを確認・編集できます。確定するまで何も変更されません。",
  newDraft: "下書きを作成", saved: "保存した下書き", open: "開く", discard: "下書きを破棄", untitled: "名称未設定の予算",
  fields: { name: "予算名", method: "予算方式", period: "期間", amount: "金額または資金", currency: "通貨" },
  methods: { simple: "シンプルな支出上限", category: "カテゴリ別", envelope: "封筒式", percentage: "割合ベース", zero_based: "ゼロベース", goal: "目標ベース", revenue_expense: "収入と支出", hybrid: "カスタム / ハイブリッド" },
  periods: { month: "毎月", year: "毎年" },
  lines: { heading: "配分", label: "項目", amount: "金額", percent: "割合", kind: "種類", add: "項目を追加", remove: "{label} を削除" },
  kinds: { spending: "支出", savings: "貯蓄", debt: "返済" },
  sources: { verified: "確認済みの価格", historical: "過去の実績", user: "あなたの見積もり", estimate: "Billie の見積もり", unknown: "不明" },
  totals: { planned: "計画額", unallocated: "未配分", savings: "貯蓄", invalid: "{count} 件の項目に金額が必要です", over: "配分が合計を超えています" },
  preview: { heading: "家計への影響", update: "プランを確認", spentSoFar: "今期の支出", remaining: "残り", stale: "プランを編集しました。確定前にもう一度確認してください。", expires: "この提案は {time} に期限切れになります。" },
  confirm: { acknowledge: "このプランを確認し、この予算を有効にします。", activate: "確定して有効にする", save: "下書きを保存", reject: "却下", done: "予算を有効にしました。", draftSaved: "下書きを保存しました。まだ有効ではありません。", undo: "元に戻す", undone: "元に戻しました。" },
  codes: {
    invalid: "確認が必要な項目があります。", not_activatable: "このプランは下書きとして保存できますが、まだ有効にできません。", expired: "提案の期限が切れました。もう一度確認してください。",
    stale_proposal: "確認後にプランが変わりました。もう一度確認してください。", forbidden: "この提案は別のアカウントのものです。", wrong_book: "この提案は別の帳簿用です。",
    wrong_environment: "この提案は別の環境で作成されました。", confirmation_required: "先に確認のチェックを入れてください。", idempotency_conflict: "この確定は別のプランですでに使われています。",
    changed_since: "予算が変更されたため、元に戻せません。", already_undone: "すでに元に戻しています。", not_found: "その下書きはもうありません。", not_draft: "その予算はもう下書きではありません。",
    rejected: "提案を却下しました。何も変更されていません。", failed: "問題が発生しました。何も変更されていません。",
  },
  issues: { required: "必須", invalid: "無効", invalid_amount: "120 や 120.50 のように入力してください", duplicate: "項目が重複しています", taken: "この範囲と期間の予算はすでにあります", over_allocated: "配分超過", over_100: "割合が 100% を超えています", unverified: "確認済みの価格には出典と取得日時が必要です", unknown_values: "不明な費用があります", not_fully_allocated: "有効にする前にすべての資金を配分してください", not_supported: "この方式には配分項目がありません", expected_not_confirmed: "未確定の見込み収入に依存しています", differs_from_book: "通貨が帳簿と異なります", estimated_values: "Billie の見積もりを含みます" },
};

const ko: BudgetDraftsCopy = {
  heading: "예산 초안",
  intro: "저장하기 전에 예산 계획을 검토하고 편집하세요. 확인하기 전에는 아무것도 바뀌지 않습니다.",
  newDraft: "초안 시작", saved: "저장된 초안", open: "열기", discard: "초안 삭제", untitled: "이름 없는 예산",
  fields: { name: "예산 이름", method: "예산 방식", period: "기간", amount: "금액 또는 자금", currency: "통화" },
  methods: { simple: "단순 지출 한도", category: "카테고리별", envelope: "봉투식", percentage: "비율 기반", zero_based: "제로 베이스", goal: "목표 기반", revenue_expense: "수입 및 지출", hybrid: "사용자 지정 / 혼합" },
  periods: { month: "매월", year: "매년" },
  lines: { heading: "배분", label: "항목", amount: "금액", percent: "비율", kind: "유형", add: "항목 추가", remove: "{label} 삭제" },
  kinds: { spending: "지출", savings: "저축", debt: "부채 상환" },
  sources: { verified: "확인된 가격", historical: "과거 기록", user: "내 예상", estimate: "Billie 예상", unknown: "알 수 없음" },
  totals: { planned: "계획", unallocated: "미배분", savings: "저축", invalid: "{count}개 항목에 금액이 필요합니다", over: "배분이 총액을 초과합니다" },
  preview: { heading: "재무 영향", update: "계획 확인", spentSoFar: "이번 기간 지출", remaining: "남은 금액", stale: "계획을 수정했습니다. 확인하기 전에 다시 점검하세요.", expires: "이 제안은 {time}에 만료됩니다." },
  confirm: { acknowledge: "이 계획을 검토했으며 이 예산을 활성화하겠습니다.", activate: "확인 후 활성화", save: "초안 저장", reject: "거절", done: "예산이 활성화되었습니다.", draftSaved: "초안을 저장했습니다. 아직 활성 상태가 아닙니다.", undo: "실행 취소", undone: "취소되었습니다." },
  codes: {
    invalid: "확인이 필요한 항목이 있습니다.", not_activatable: "이 계획은 초안으로 저장할 수 있지만 아직 활성화할 수 없습니다.", expired: "제안이 만료되었습니다. 계획을 다시 확인하세요.",
    stale_proposal: "확인 후 계획이 바뀌었습니다. 다시 확인하세요.", forbidden: "이 제안은 다른 계정의 것입니다.", wrong_book: "이 제안은 다른 장부용입니다.",
    wrong_environment: "이 제안은 다른 환경에서 만들어졌습니다.", confirmation_required: "먼저 확인란을 선택하세요.", idempotency_conflict: "이 확인은 이미 다른 계획에 사용되었습니다.",
    changed_since: "예산이 변경되어 더 이상 취소할 수 없습니다.", already_undone: "이미 취소되었습니다.", not_found: "해당 초안이 더 이상 없습니다.", not_draft: "해당 예산은 더 이상 초안이 아닙니다.",
    rejected: "제안을 거절했습니다. 변경된 내용이 없습니다.", failed: "문제가 발생했습니다. 변경된 내용이 없습니다.",
  },
  issues: { required: "필수", invalid: "잘못됨", invalid_amount: "120 또는 120.50 같은 금액을 입력하세요", duplicate: "중복 항목", taken: "이 범위와 기간의 예산이 이미 있습니다", over_allocated: "초과 배분", over_100: "비율이 100%를 넘습니다", unverified: "확인된 가격에는 출처와 조회 시각이 필요합니다", unknown_values: "알 수 없는 비용이 있습니다", not_fully_allocated: "활성화 전에 모든 자금을 배분하세요", not_supported: "이 방식에는 배분 항목이 없습니다", expected_not_confirmed: "아직 확정되지 않은 예상 수입에 의존합니다", differs_from_book: "통화가 장부와 다릅니다", estimated_values: "Billie 예상을 포함합니다" },
};

const zhCN: BudgetDraftsCopy = {
  heading: "预算草稿",
  intro: "保存前先检查并编辑预算方案。在你确认之前，不会有任何更改。",
  newDraft: "新建草稿", saved: "已保存的草稿", open: "打开", discard: "删除草稿", untitled: "未命名预算",
  fields: { name: "预算名称", method: "预算方法", period: "周期", amount: "金额或资金", currency: "币种" },
  methods: { simple: "简单支出上限", category: "按类别", envelope: "信封预算", percentage: "按比例", zero_based: "零基预算", goal: "目标预算", revenue_expense: "收入与支出", hybrid: "自定义 / 混合" },
  periods: { month: "每月", year: "每年" },
  lines: { heading: "分配", label: "项目", amount: "金额", percent: "比例", kind: "类型", add: "添加项目", remove: "删除 {label}" },
  kinds: { spending: "支出", savings: "储蓄", debt: "还款" },
  sources: { verified: "已核实价格", historical: "历史数据", user: "你的估算", estimate: "Billie 估算", unknown: "未知" },
  totals: { planned: "已计划", unallocated: "未分配", savings: "储蓄", invalid: "{count} 个项目需要填写金额", over: "分配超过总额" },
  preview: { heading: "财务影响", update: "检查方案", spentSoFar: "本期已支出", remaining: "剩余", stale: "你修改了方案，确认前请重新检查。", expires: "此提议将于 {time} 过期。" },
  confirm: { acknowledge: "我已检查此方案，并要启用这个预算。", activate: "确认并启用", save: "保存草稿", reject: "拒绝", done: "预算已启用。", draftSaved: "草稿已保存，尚未启用。", undo: "撤销", undone: "已撤销。" },
  codes: {
    invalid: "部分字段需要修改。", not_activatable: "此方案可保存为草稿，但暂时不能启用。", expired: "提议已过期，请重新检查方案。",
    stale_proposal: "检查后方案已变化，请重新检查。", forbidden: "此提议属于另一个账户。", wrong_book: "此提议属于另一个账本。",
    wrong_environment: "此提议来自另一个环境。", confirmation_required: "请先勾选确认框。", idempotency_conflict: "此确认已用于另一个方案。",
    changed_since: "预算已被修改，无法再撤销。", already_undone: "已经撤销。", not_found: "该草稿已不存在。", not_draft: "该预算已不是草稿。",
    rejected: "已拒绝提议，没有任何更改。", failed: "出现问题，没有任何更改。",
  },
  issues: { required: "必填", invalid: "无效", invalid_amount: "请输入如 120 或 120.50 的金额", duplicate: "项目重复", taken: "该范围和周期已有预算", over_allocated: "超额分配", over_100: "比例超过 100%", unverified: "已核实价格需要注明来源和获取时间", unknown_values: "有未知费用", not_fully_allocated: "启用前每一元都需要安排用途", not_supported: "此方法没有分配项目", expected_not_confirmed: "方案依赖尚未到账的预期收入", differs_from_book: "币种与账本不同", estimated_values: "包含 Billie 估算" },
};

const zhTW: BudgetDraftsCopy = {
  heading: "預算草稿",
  intro: "儲存前先檢查並編輯預算方案。在你確認之前，不會有任何變更。",
  newDraft: "新增草稿", saved: "已儲存的草稿", open: "開啟", discard: "刪除草稿", untitled: "未命名預算",
  fields: { name: "預算名稱", method: "預算方法", period: "週期", amount: "金額或資金", currency: "幣別" },
  methods: { simple: "簡單支出上限", category: "依類別", envelope: "信封預算", percentage: "依比例", zero_based: "零基預算", goal: "目標預算", revenue_expense: "收入與支出", hybrid: "自訂 / 混合" },
  periods: { month: "每月", year: "每年" },
  lines: { heading: "分配", label: "項目", amount: "金額", percent: "比例", kind: "類型", add: "新增項目", remove: "刪除 {label}" },
  kinds: { spending: "支出", savings: "儲蓄", debt: "還款" },
  sources: { verified: "已查證價格", historical: "歷史資料", user: "你的估算", estimate: "Billie 估算", unknown: "未知" },
  totals: { planned: "已規劃", unallocated: "未分配", savings: "儲蓄", invalid: "{count} 個項目需要填寫金額", over: "分配超過總額" },
  preview: { heading: "財務影響", update: "檢查方案", spentSoFar: "本期已支出", remaining: "剩餘", stale: "你修改了方案，確認前請重新檢查。", expires: "此提議將於 {time} 過期。" },
  confirm: { acknowledge: "我已檢查此方案，並要啟用這個預算。", activate: "確認並啟用", save: "儲存草稿", reject: "拒絕", done: "預算已啟用。", draftSaved: "草稿已儲存，尚未啟用。", undo: "復原", undone: "已復原。" },
  codes: {
    invalid: "部分欄位需要修改。", not_activatable: "此方案可儲存為草稿，但暫時不能啟用。", expired: "提議已過期，請重新檢查方案。",
    stale_proposal: "檢查後方案已變更，請重新檢查。", forbidden: "此提議屬於另一個帳戶。", wrong_book: "此提議屬於另一本帳本。",
    wrong_environment: "此提議來自另一個環境。", confirmation_required: "請先勾選確認框。", idempotency_conflict: "此確認已用於另一個方案。",
    changed_since: "預算已被修改，無法再復原。", already_undone: "已經復原。", not_found: "該草稿已不存在。", not_draft: "該預算已不是草稿。",
    rejected: "已拒絕提議，沒有任何變更。", failed: "發生問題，沒有任何變更。",
  },
  issues: { required: "必填", invalid: "無效", invalid_amount: "請輸入如 120 或 120.50 的金額", duplicate: "項目重複", taken: "此範圍和週期已有預算", over_allocated: "超額分配", over_100: "比例超過 100%", unverified: "已查證價格需要註明來源和取得時間", unknown_values: "有未知費用", not_fully_allocated: "啟用前每一元都需要安排用途", not_supported: "此方法沒有分配項目", expected_not_confirmed: "方案依賴尚未入帳的預期收入", differs_from_book: "幣別與帳本不同", estimated_values: "包含 Billie 估算" },
};

export const budgetDraftsMessages: Record<Locale, BudgetDraftsCopy> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

export function useBudgetDraftsCopy(): BudgetDraftsCopy {
  const { locale } = useI18n();
  return budgetDraftsMessages[locale] ?? en;
}
