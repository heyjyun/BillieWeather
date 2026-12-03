// Copy for the Categories page, in every supported language. Follows the same
// `Record<string, PageMessages>` shape as src/recurring/recurringMessages.ts / src/accounts/pageMessages.ts
// — a self-contained module for this standalone website bundle, not the Tauri app's src/i18n context
// (which needs an I18nProvider that does not exist outside the desktop app; see CategoriesAssistant.tsx's
// header comment and the final report's DECISIONS for why). The "Manage Categories & Tags" button/dialog
// title text below matches clients/universal/src/i18n/en.ts's categoryPage.manage/manageTitle verbatim,
// so the website and the desktop app read the same, even though each sources it differently.
const en = {
  title: "Categories",
  subtitle: "See what each category holds, spot what still needs one, and let Billie help — nothing changes until you say so.",
  manage: "Manage Categories & Tags",
  manageTitle: "Manage categories & tags",
  close: "Close",
  assistant: {
    title: "Ask Billie about your categories",
    placeholder: "Ask about a category, or ask Billie to create, rename or move one…",
    send: "Ask",
    thinking: "Thinking…",
    confirm: "Confirm",
    actionUnavailable: "Billie can answer questions here, but can't make that change from this panel yet.",
    suggestions: {
      biggest: "What's my biggest category this month?",
      uncategorized: "How many transactions need a category?",
      create: "Create a category called Pets",
      trend: "Is Groceries higher than usual?",
    },
  },
  reviewBar: {
    label: "{count} transactions need a category",
    review: "Review",
    aiSuggestions: "AI Suggestions",
  },
  review: {
    title: "Review uncategorized transactions",
    empty: "Nothing left to review.",
    accept: "Save",
    dismiss: "Skip",
    later: "Later",
    chooseCategory: "Choose a category",
    direction: { in: "Money in", out: "Money out" },
    noDetail: "Nothing more specific than Uncategorized is known about this transaction.",
    close: "Close",
    suggested: "Billie suggests: {category}",
    useSuggestion: "Use this",
    rejectSuggestion: "Not this",
  },
  suggestions: {
    title: "AI Suggestions",
    intro: "Billie suggested a category for these groups of transactions. Uncheck any row you don't want, or change its category, then apply only what's left checked. Nothing is saved yet.",
    consent: "I agree to send {service}, for up to {max} merchants, the cleaned transaction text and direction, and my category names.",
    run: "Find suggestions",
    selectAll: "Select all",
    selectNone: "Select none",
    apply: "Apply selected",
    applying: "Applying…",
    cancel: "Cancel",
    none: "No suggestions right now.",
    applied: "Categorized {count} transactions.",
    proposalsNote: "Billie also proposed {count} new subcategories — review them below the tree.",
    undo: "Undo",
    unavailable: "AI categorization is not connected yet.",
    matches: "{count} transactions",
  },
  views: { donut: "Donut", bar: "Bar", tags: "Tags" },
  filters: {
    toggle: "Filters", dateFrom: "From date", dateTo: "To date", account: "Account", type: "Type",
    category: "Category", tags: "Tags", tagModeAny: "Match any", tagModeAll: "Match all", merchant: "Merchant",
    project: "Project", currency: "Currency", reset: "Reset", expand: "Show more levels", collapse: "Show fewer levels",
  },
  direction: { all: "All", income: "Income", expense: "Expenses", transfer: "Transfers" },
  detail: {
    eyebrow: "CATEGORY DETAILS", openInTransactions: "Open in Transactions", close: "Close details",
    count: "{count} transactions", noTransactions: "No transactions match this selection.",
  },
  tags: {
    none: "No tags yet. Create one from Manage Categories & Tags.",
    applyToSelected: "Apply to selected",
    selected: "{count} selected",
  },
  manageDialog: {
    categoriesTab: "Categories", tagsTab: "Tags",
    newName: "New category", newPlaceholder: "e.g. Childcare, Pets, Gifts", parentLabel: "Under (optional)",
    noParent: "Top level", kindLabel: "Type (top level only)", kindExpense: "Expense", kindIncome: "Income",
    add: "Add category", rename: "Rename", renameLabel: "New name", move: "Move", moveUnder: "Move under",
    merge: "Merge", mergeInto: "Merge into", delete: "Delete", deleteMoveTo: "Move its transactions to",
    deleteConfirm: "Delete {name}? Its transactions move to the category you chose.",
    cancel: "Cancel", save: "Save",
    newTagName: "New tag", addTag: "Add tag", renameTag: "Rename tag", deleteTag: "Delete tag",
    deleteTagConfirm: "Delete the tag {name}? It is removed from every transaction.",
  },
  empty: {
    heading: "Nothing categorized yet",
    description: "Once you have some transactions, Billie can help sort them — or add your first category yourself.",
    addFirst: "Add your first category",
  },
  emptyTags: { heading: "No tags yet", description: "Tags are independent of category — use them for things like trips, projects or people." },
};

export type PageMessages = typeof en;

function build(overrides: DeepPartial<PageMessages>): PageMessages {
  return merge(en, overrides) as PageMessages;
}
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
function merge(base: unknown, patch: unknown): unknown {
  if (typeof base !== "object" || base === null || typeof patch !== "object" || patch === null) return patch ?? base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) out[key] = merge(out[key], value);
  return out;
}

const es: PageMessages = build({
  title: "Categorías",
  subtitle: "Mira qué contiene cada categoría, detecta lo que aún necesita una, y deja que Billie ayude — nada cambia hasta que tú lo decidas.",
  manage: "Administrar categorías y etiquetas",
  manageTitle: "Administrar categorías y etiquetas",
  close: "Cerrar",
  assistant: {
    title: "Pregúntale a Billie sobre tus categorías",
    placeholder: "Pregunta sobre una categoría, o pide a Billie crear, renombrar o mover una…",
    send: "Preguntar", thinking: "Pensando…", confirm: "Confirmar",
    actionUnavailable: "Billie puede responder preguntas aquí, pero aún no puede hacer ese cambio desde este panel.",
    suggestions: {
      biggest: "¿Cuál es mi categoría más grande este mes?",
      uncategorized: "¿Cuántas transacciones necesitan categoría?",
      create: "Crear una categoría llamada Mascotas",
      trend: "¿Supermercado está más alto de lo normal?",
    },
  },
  reviewBar: { label: "{count} transacciones necesitan categoría", review: "Revisar", aiSuggestions: "Sugerencias de IA" },
  review: {
    title: "Revisar transacciones sin categoría", empty: "No queda nada por revisar.", accept: "Guardar", dismiss: "Omitir", later: "Más tarde",
    chooseCategory: "Elige una categoría", direction: { in: "Entrada", out: "Salida" },
    noDetail: "No se sabe nada más específico que Sin categoría sobre esta transacción.", close: "Cerrar",
    suggested: "Billie sugiere: {category}", useSuggestion: "Usar esta", rejectSuggestion: "No es esta",
  },
  suggestions: {
    title: "Sugerencias de IA",
    intro: "Billie sugirió una categoría para estos grupos de transacciones. Desmarca lo que no quieras, o cambia su categoría, y aplica solo lo que quede marcado. Nada se guarda todavía.",
    consent: "Acepto enviar a {service}, para hasta {max} comercios, el texto limpio de la transacción y su dirección, y mis nombres de categoría.",
    run: "Buscar sugerencias", selectAll: "Seleccionar todo", selectNone: "No seleccionar nada", apply: "Aplicar selección",
    applying: "Aplicando…", cancel: "Cancelar", none: "No hay sugerencias por ahora.", applied: "Se categorizaron {count} transacciones.",
    proposalsNote: "Billie también propuso {count} nuevas subcategorías — revísalas debajo del árbol.", undo: "Deshacer",
    unavailable: "La categorización con IA aún no está conectada.", matches: "{count} transacciones",
  },
  views: { donut: "Dona", bar: "Barras", tags: "Etiquetas" },
  filters: {
    toggle: "Filtros", dateFrom: "Desde", dateTo: "Hasta", account: "Cuenta", type: "Tipo", category: "Categoría",
    tags: "Etiquetas", tagModeAny: "Cualquiera", tagModeAll: "Todas", merchant: "Comercio", project: "Proyecto",
    currency: "Moneda", reset: "Restablecer", expand: "Mostrar más niveles", collapse: "Mostrar menos niveles",
  },
  direction: { all: "Todo", income: "Ingresos", expense: "Gastos", transfer: "Transferencias" },
  detail: { eyebrow: "DETALLES DE LA CATEGORÍA", openInTransactions: "Abrir en Transacciones", close: "Cerrar detalles", count: "{count} transacciones", noTransactions: "Ninguna transacción coincide con esta selección." },
  tags: { none: "Aún no hay etiquetas. Crea una desde Administrar categorías y etiquetas.", applyToSelected: "Aplicar a la selección", selected: "{count} seleccionadas" },
  manageDialog: {
    categoriesTab: "Categorías", tagsTab: "Etiquetas", newName: "Nueva categoría", newPlaceholder: "p. ej. Cuidado infantil, Mascotas, Regalos",
    parentLabel: "Dentro de (opcional)", noParent: "Nivel superior", kindLabel: "Tipo (solo nivel superior)", kindExpense: "Gasto", kindIncome: "Ingreso",
    add: "Agregar categoría", rename: "Renombrar", renameLabel: "Nuevo nombre", move: "Mover", moveUnder: "Mover dentro de",
    merge: "Fusionar", mergeInto: "Fusionar en", delete: "Eliminar", deleteMoveTo: "Mover sus transacciones a",
    deleteConfirm: "¿Eliminar {name}? Sus transacciones se mueven a la categoría elegida.", cancel: "Cancelar", save: "Guardar",
    newTagName: "Nueva etiqueta", addTag: "Agregar etiqueta", renameTag: "Renombrar etiqueta", deleteTag: "Eliminar etiqueta",
    deleteTagConfirm: "¿Eliminar la etiqueta {name}? Se quita de todas las transacciones.",
  },
  empty: { heading: "Todavía no hay nada categorizado", description: "Cuando tengas transacciones, Billie puede ayudar a ordenarlas — o agrega tu primera categoría.", addFirst: "Agregar tu primera categoría" },
  emptyTags: { heading: "Aún no hay etiquetas", description: "Las etiquetas son independientes de la categoría — úsalas para viajes, proyectos o personas." },
});

const ja: PageMessages = build({
  title: "カテゴリ",
  subtitle: "各カテゴリの内容を確認し、未分類の取引を見つけて、Billie に手伝ってもらいましょう — あなたが決めるまで何も変更されません。",
  manage: "カテゴリとタグを管理",
  manageTitle: "カテゴリとタグを管理",
  close: "閉じる",
  assistant: {
    title: "カテゴリについて Billie に質問",
    placeholder: "カテゴリについて質問するか、作成・名前変更・移動を Billie に依頼できます…",
    send: "質問する", thinking: "考え中…", confirm: "確定",
    actionUnavailable: "この画面では質問に答えられますが、その変更はまだここから行えません。",
    suggestions: { biggest: "今月いちばん大きいカテゴリは？", uncategorized: "未分類の取引はいくつ？", create: "「ペット」というカテゴリを作成", trend: "食料品はいつもより多い？" },
  },
  reviewBar: { label: "{count} 件の取引にカテゴリが必要です", review: "確認する", aiSuggestions: "AI の提案" },
  review: {
    title: "未分類の取引を確認", empty: "確認するものはありません。", accept: "保存", dismiss: "スキップ", later: "あとで",
    chooseCategory: "カテゴリを選択", direction: { in: "入金", out: "出金" },
    noDetail: "この取引については「未分類」以上の詳細はわかりません。", close: "閉じる",
    suggested: "Billie の提案: {category}", useSuggestion: "これを使う", rejectSuggestion: "違う",
  },
  suggestions: {
    title: "AI の提案",
    intro: "Billie がこれらの取引グループにカテゴリを提案しました。不要な行のチェックを外すか、カテゴリを変更してから、チェックが残った分だけ適用してください。まだ何も保存されていません。",
    consent: "最大 {max} 件の店舗について、整形済みの取引テキストと方向、カテゴリ名を {service} に送信することに同意します。",
    run: "提案を探す", selectAll: "すべて選択", selectNone: "選択解除", apply: "選択を適用", applying: "適用中…",
    cancel: "キャンセル", none: "現在、提案はありません。", applied: "{count} 件の取引を分類しました。",
    proposalsNote: "Billie は {count} 件の新しいサブカテゴリも提案しました — ツリーの下で確認してください。",
    undo: "元に戻す", unavailable: "AI によるカテゴリ分類はまだ接続されていません。", matches: "{count} 件の取引",
  },
  views: { donut: "ドーナツ", bar: "棒グラフ", tags: "タグ" },
  filters: {
    toggle: "フィルター", dateFrom: "開始日", dateTo: "終了日", account: "口座", type: "種類", category: "カテゴリ",
    tags: "タグ", tagModeAny: "いずれか一致", tagModeAll: "すべて一致", merchant: "店舗", project: "プロジェクト",
    currency: "通貨", reset: "リセット", expand: "階層をさらに表示", collapse: "階層を折りたたむ",
  },
  direction: { all: "すべて", income: "収入", expense: "支出", transfer: "振替" },
  detail: { eyebrow: "カテゴリの詳細", openInTransactions: "取引で開く", close: "詳細を閉じる", count: "{count} 件の取引", noTransactions: "この条件に一致する取引はありません。" },
  tags: { none: "タグはまだありません。「カテゴリとタグを管理」から作成できます。", applyToSelected: "選択に適用", selected: "{count} 件選択中" },
  manageDialog: {
    categoriesTab: "カテゴリ", tagsTab: "タグ", newName: "新しいカテゴリ", newPlaceholder: "例: 育児, ペット, ギフト",
    parentLabel: "親カテゴリ（任意）", noParent: "最上位", kindLabel: "種類（最上位のみ）", kindExpense: "支出", kindIncome: "収入",
    add: "カテゴリを追加", rename: "名前を変更", renameLabel: "新しい名前", move: "移動", moveUnder: "移動先",
    merge: "統合", mergeInto: "統合先", delete: "削除", deleteMoveTo: "取引の移動先",
    deleteConfirm: "{name} を削除しますか？ 取引は選択したカテゴリに移動します。", cancel: "キャンセル", save: "保存",
    newTagName: "新しいタグ", addTag: "タグを追加", renameTag: "タグの名前を変更", deleteTag: "タグを削除",
    deleteTagConfirm: "タグ「{name}」を削除しますか？ すべての取引から削除されます。",
  },
  empty: { heading: "まだ分類された取引がありません", description: "取引があれば Billie が整理を手伝います。または自分で最初のカテゴリを追加しましょう。", addFirst: "最初のカテゴリを追加" },
  emptyTags: { heading: "タグはまだありません", description: "タグはカテゴリとは独立しています。旅行やプロジェクト、人物などに使えます。" },
});

const ko: PageMessages = build({
  title: "카테고리",
  subtitle: "각 카테고리에 무엇이 있는지 보고, 아직 분류되지 않은 항목을 찾아 Billie의 도움을 받아보세요 — 직접 결정하기 전까지는 아무것도 바뀌지 않습니다.",
  manage: "카테고리 및 태그 관리",
  manageTitle: "카테고리 및 태그 관리",
  close: "닫기",
  assistant: {
    title: "카테고리에 대해 Billie에게 물어보기",
    placeholder: "카테고리에 대해 묻거나, Billie에게 생성·이름 변경·이동을 요청하세요…",
    send: "물어보기", thinking: "생각 중…", confirm: "확인",
    actionUnavailable: "이 패널에서는 Billie가 답변할 수 있지만, 아직 이 변경 작업은 수행할 수 없습니다.",
    suggestions: { biggest: "이번 달 가장 큰 카테고리는?", uncategorized: "카테고리가 필요한 거래는 몇 건인가요?", create: "'반려동물'이라는 카테고리 만들기", trend: "식료품비가 평소보다 많나요?" },
  },
  reviewBar: { label: "{count}건의 거래에 카테고리가 필요합니다", review: "검토", aiSuggestions: "AI 제안" },
  review: {
    title: "미분류 거래 검토", empty: "검토할 항목이 없습니다.", accept: "저장", dismiss: "건너뛰기", later: "나중에",
    chooseCategory: "카테고리 선택", direction: { in: "입금", out: "출금" },
    noDetail: "이 거래에 대해 '미분류' 이상의 구체적인 정보는 없습니다.", close: "닫기",
    suggested: "Billie의 제안: {category}", useSuggestion: "이걸 사용", rejectSuggestion: "아니오",
  },
  suggestions: {
    title: "AI 제안",
    intro: "Billie가 이 거래 그룹들에 카테고리를 제안했습니다. 원하지 않는 행은 선택을 해제하거나 카테고리를 변경한 뒤, 선택된 항목만 적용하세요. 아직 저장되지 않았습니다.",
    consent: "최대 {max}개 가맹점에 대해 정리된 거래 텍스트와 방향, 제 카테고리 이름을 {service}에 전송하는 데 동의합니다.",
    run: "제안 찾기", selectAll: "모두 선택", selectNone: "선택 해제", apply: "선택 항목 적용", applying: "적용 중…",
    cancel: "취소", none: "현재 제안이 없습니다.", applied: "{count}건의 거래를 분류했습니다.",
    proposalsNote: "Billie가 {count}개의 새 하위 카테고리도 제안했습니다 — 트리 아래에서 확인하세요.",
    undo: "실행 취소", unavailable: "AI 카테고리 분류가 아직 연결되지 않았습니다.", matches: "{count}건의 거래",
  },
  views: { donut: "도넛", bar: "막대", tags: "태그" },
  filters: {
    toggle: "필터", dateFrom: "시작일", dateTo: "종료일", account: "계좌", type: "유형", category: "카테고리",
    tags: "태그", tagModeAny: "하나라도 일치", tagModeAll: "모두 일치", merchant: "가맹점", project: "프로젝트",
    currency: "통화", reset: "초기화", expand: "더 많은 단계 보기", collapse: "단계 접기",
  },
  direction: { all: "전체", income: "수입", expense: "지출", transfer: "이체" },
  detail: { eyebrow: "카테고리 세부정보", openInTransactions: "거래에서 열기", close: "세부정보 닫기", count: "{count}건의 거래", noTransactions: "이 조건에 맞는 거래가 없습니다." },
  tags: { none: "아직 태그가 없습니다. '카테고리 및 태그 관리'에서 만들 수 있습니다.", applyToSelected: "선택 항목에 적용", selected: "{count}개 선택됨" },
  manageDialog: {
    categoriesTab: "카테고리", tagsTab: "태그", newName: "새 카테고리", newPlaceholder: "예: 보육, 반려동물, 선물",
    parentLabel: "상위 카테고리(선택)", noParent: "최상위", kindLabel: "유형(최상위만)", kindExpense: "지출", kindIncome: "수입",
    add: "카테고리 추가", rename: "이름 변경", renameLabel: "새 이름", move: "이동", moveUnder: "이동 위치",
    merge: "병합", mergeInto: "병합 대상", delete: "삭제", deleteMoveTo: "거래 이동 위치",
    deleteConfirm: "{name}을(를) 삭제할까요? 거래는 선택한 카테고리로 이동합니다.", cancel: "취소", save: "저장",
    newTagName: "새 태그", addTag: "태그 추가", renameTag: "태그 이름 변경", deleteTag: "태그 삭제",
    deleteTagConfirm: "'{name}' 태그를 삭제할까요? 모든 거래에서 제거됩니다.",
  },
  empty: { heading: "아직 분류된 거래가 없습니다", description: "거래가 생기면 Billie가 정리를 도와드릴 수 있어요 — 아니면 직접 첫 카테고리를 추가해 보세요.", addFirst: "첫 카테고리 추가" },
  emptyTags: { heading: "아직 태그가 없습니다", description: "태그는 카테고리와 별개입니다 — 여행, 프로젝트, 인물 등에 사용해 보세요." },
});

const zhCN: PageMessages = build({
  title: "类别",
  subtitle: "查看每个类别里有什么，找出还需要分类的交易，并让 Billie 帮忙——在你确认之前不会有任何改动。",
  manage: "管理类别与标签",
  manageTitle: "管理类别与标签",
  close: "关闭",
  assistant: {
    title: "向 Billie 询问你的类别",
    placeholder: "询问某个类别，或让 Billie 创建、重命名或移动一个类别…",
    send: "提问", thinking: "思考中…", confirm: "确认",
    actionUnavailable: "Billie 可以在这里回答问题，但目前还不能从这个面板执行该操作。",
    suggestions: { biggest: "这个月最大的类别是什么？", uncategorized: "有多少笔交易还没有分类？", create: "创建一个名为“宠物”的类别", trend: "食品杂货支出比平时高吗？" },
  },
  reviewBar: { label: "{count} 笔交易需要分类", review: "审核", aiSuggestions: "AI 建议" },
  review: {
    title: "审核未分类交易", empty: "没有需要审核的内容了。", accept: "保存", dismiss: "跳过", later: "稍后",
    chooseCategory: "选择类别", direction: { in: "收入", out: "支出" },
    noDetail: "关于这笔交易，除了“未分类”之外没有更具体的信息。", close: "关闭",
    suggested: "Billie 建议：{category}", useSuggestion: "使用此项", rejectSuggestion: "不是这个",
  },
  suggestions: {
    title: "AI 建议",
    intro: "Billie 为这些交易分组建议了类别。取消勾选你不想要的行，或修改其类别，然后只应用仍勾选的部分。目前还没有保存任何内容。",
    consent: "我同意向 {service} 发送最多 {max} 个商户的清理后交易文本、方向以及我的类别名称。",
    run: "查找建议", selectAll: "全选", selectNone: "取消全选", apply: "应用所选", applying: "正在应用…",
    cancel: "取消", none: "目前没有建议。", applied: "已为 {count} 笔交易分类。",
    proposalsNote: "Billie 还建议了 {count} 个新的子类别——请在类别树下方查看。",
    undo: "撤销", unavailable: "AI 分类功能尚未连接。", matches: "{count} 笔交易",
  },
  views: { donut: "环形图", bar: "条形图", tags: "标签" },
  filters: {
    toggle: "筛选", dateFrom: "起始日期", dateTo: "结束日期", account: "账户", type: "类型", category: "类别",
    tags: "标签", tagModeAny: "匹配任一", tagModeAll: "匹配全部", merchant: "商户", project: "项目",
    currency: "货币", reset: "重置", expand: "展开更多层级", collapse: "收起层级",
  },
  direction: { all: "全部", income: "收入", expense: "支出", transfer: "转账" },
  detail: { eyebrow: "类别详情", openInTransactions: "在交易中打开", close: "关闭详情", count: "{count} 笔交易", noTransactions: "没有符合该条件的交易。" },
  tags: { none: "还没有标签。可以在“管理类别与标签”中创建。", applyToSelected: "应用于所选", selected: "已选择 {count} 项" },
  manageDialog: {
    categoriesTab: "类别", tagsTab: "标签", newName: "新类别", newPlaceholder: "例如：育儿、宠物、礼物",
    parentLabel: "所属类别（可选）", noParent: "顶级类别", kindLabel: "类型（仅顶级类别）", kindExpense: "支出", kindIncome: "收入",
    add: "添加类别", rename: "重命名", renameLabel: "新名称", move: "移动", moveUnder: "移动到",
    merge: "合并", mergeInto: "合并到", delete: "删除", deleteMoveTo: "交易移动到",
    deleteConfirm: "删除“{name}”？其交易将移动到你选择的类别。", cancel: "取消", save: "保存",
    newTagName: "新标签", addTag: "添加标签", renameTag: "重命名标签", deleteTag: "删除标签",
    deleteTagConfirm: "删除标签“{name}”？将从所有交易中移除。",
  },
  empty: { heading: "还没有已分类的交易", description: "有交易之后，Billie 可以帮忙整理——你也可以先自己添加第一个类别。", addFirst: "添加你的第一个类别" },
  emptyTags: { heading: "还没有标签", description: "标签独立于类别——可用于旅行、项目或人物等。" },
});

const zhTW: PageMessages = build({
  title: "類別",
  subtitle: "查看每個類別裡有什麼，找出還需要分類的交易，並讓 Billie 幫忙——在你確認之前不會有任何變動。",
  manage: "管理類別與標籤",
  manageTitle: "管理類別與標籤",
  close: "關閉",
  assistant: {
    title: "向 Billie 詢問你的類別",
    placeholder: "詢問某個類別，或請 Billie 建立、重新命名或移動一個類別…",
    send: "提問", thinking: "思考中…", confirm: "確認",
    actionUnavailable: "Billie 可以在這裡回答問題，但目前還無法從這個面板執行該操作。",
    suggestions: { biggest: "這個月最大的類別是什麼？", uncategorized: "有多少筆交易還沒有分類？", create: "建立一個名為「寵物」的類別", trend: "食品雜貨支出比平常高嗎？" },
  },
  reviewBar: { label: "{count} 筆交易需要分類", review: "審閱", aiSuggestions: "AI 建議" },
  review: {
    title: "審閱未分類交易", empty: "沒有需要審閱的項目了。", accept: "儲存", dismiss: "略過", later: "稍後",
    chooseCategory: "選擇類別", direction: { in: "收入", out: "支出" },
    noDetail: "關於這筆交易，除了「未分類」之外沒有更具體的資訊。", close: "關閉",
    suggested: "Billie 建議：{category}", useSuggestion: "使用此項", rejectSuggestion: "不是這個",
  },
  suggestions: {
    title: "AI 建議",
    intro: "Billie 為這些交易群組建議了類別。取消勾選你不想要的項目，或修改其類別，然後只套用仍勾選的部分。目前尚未儲存任何內容。",
    consent: "我同意將最多 {max} 個商家的整理後交易文字、方向以及我的類別名稱傳送給 {service}。",
    run: "尋找建議", selectAll: "全選", selectNone: "取消全選", apply: "套用所選", applying: "套用中…",
    cancel: "取消", none: "目前沒有建議。", applied: "已將 {count} 筆交易分類。",
    proposalsNote: "Billie 也建議了 {count} 個新的子類別——請在類別樹下方查看。",
    undo: "復原", unavailable: "AI 分類功能尚未連接。", matches: "{count} 筆交易",
  },
  views: { donut: "環形圖", bar: "長條圖", tags: "標籤" },
  filters: {
    toggle: "篩選", dateFrom: "起始日期", dateTo: "結束日期", account: "帳戶", type: "類型", category: "類別",
    tags: "標籤", tagModeAny: "符合任一", tagModeAll: "符合全部", merchant: "商家", project: "專案",
    currency: "貨幣", reset: "重設", expand: "展開更多層級", collapse: "收起層級",
  },
  direction: { all: "全部", income: "收入", expense: "支出", transfer: "轉帳" },
  detail: { eyebrow: "類別詳情", openInTransactions: "在交易中開啟", close: "關閉詳情", count: "{count} 筆交易", noTransactions: "沒有符合此條件的交易。" },
  tags: { none: "還沒有標籤。可以在「管理類別與標籤」中建立。", applyToSelected: "套用於所選", selected: "已選取 {count} 項" },
  manageDialog: {
    categoriesTab: "類別", tagsTab: "標籤", newName: "新類別", newPlaceholder: "例如：育兒、寵物、禮物",
    parentLabel: "所屬類別（選填）", noParent: "頂層類別", kindLabel: "類型（僅頂層類別）", kindExpense: "支出", kindIncome: "收入",
    add: "新增類別", rename: "重新命名", renameLabel: "新名稱", move: "移動", moveUnder: "移動到",
    merge: "合併", mergeInto: "合併到", delete: "刪除", deleteMoveTo: "交易移動到",
    deleteConfirm: "刪除「{name}」？其交易將移動到你選擇的類別。", cancel: "取消", save: "儲存",
    newTagName: "新標籤", addTag: "新增標籤", renameTag: "重新命名標籤", deleteTag: "刪除標籤",
    deleteTagConfirm: "刪除標籤「{name}」？將從所有交易中移除。",
  },
  empty: { heading: "還沒有已分類的交易", description: "有交易之後，Billie 可以幫忙整理——你也可以先自己新增第一個類別。", addFirst: "新增你的第一個類別" },
  emptyTags: { heading: "還沒有標籤", description: "標籤獨立於類別——可用於旅行、專案或人物等。" },
});

const LOCALES: Record<string, PageMessages> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

export function pageCopy(locale: string): PageMessages {
  return LOCALES[locale] ?? LOCALES[locale?.split("-")[0]] ?? en;
}

/** `{name}` / `{count}` style interpolation, same convention as the rest of this module family. */
export function fill(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
}
