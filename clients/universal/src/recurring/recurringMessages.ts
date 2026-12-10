// Copy for the Recurring & Bills page, in every supported language. Follows the same
// `Record<string, PageMessages>` shape as src/accounts/pageMessages.ts.
import type { Frequency } from "./model";

const en = {
  merchant: "Merchant", destinationAmount: "Destination amount", transferFee: "Transfer fee", noHistory: "No recorded occurrences.",
  actionFailed: "The action could not be completed. Check the entry before trying again.",
  loading: "Loading recurring entries…", loadFailed: "Recurring entries could not be loaded.", retry: "Try again",
  title: "Recurring & Bills",
  subtitle: "Manage recurring income, expenses, and transfers. Stay ahead of your financial commitments.",
  add: "Add recurring",
  nav: { all: "All", income: "Income", expense: "Expenses", transfer: "Transfers" },
  expenseGroups: { bills: "Bills", subscriptions: "Subscriptions", insurance: "Insurance", loans: "Loans", taxes: "Taxes" },
  views: { list: "List", calendar: "Calendar", chart: "Chart" },
  a11y: { previousMonth: "Previous month", nextMonth: "Next month", period: "Period", view: "View", incomeVsExpenses: "Income vs expenses by month", expenseBreakdown: "Expense breakdown by category", expenseTrend: "Expense trend" },
  periods: { this_month: "This month", next_month: "Next month", quarter: "Quarterly", annual: "Annual estimate", custom: "Custom period" },
  summary: {
    income: "Recurring Income", expenses: "Recurring Expenses", transfers: "Recurring Transfers", netCashFlow: "Net Recurring Cash Flow",
    estimated: "Estimated", from: "From {from}", to: "to {to}",
  },
  filters: {
    toggle: "Filters", category: "Category", tag: "Tag", account: "Account", currency: "Currency", frequency: "Frequency",
    status: "Schedule status", dateFrom: "From date", dateTo: "To date", amountMin: "Min amount", amountMax: "Max amount",
    personalOrBusiness: "Personal / business", apply: "Apply filters", reset: "Reset",
  },
  list: {
    name: "Name", category: "Category", frequency: "Frequency", next: "Next", amount: "Amount", status: "Status", schedule: "Schedule", actions: "Actions",
    noneMatch: "No recurring entries match these filters.", every: "Every {count} {unit}",
  },
  status: {
    upcoming: "Upcoming", expected: "Expected", estimated: "Estimated", due: "Due", overdue: "Overdue",
    pendingConfirmation: "Pending confirmation", received: "Received", paid: "Paid", matched: "Matched", skipped: "Skipped",
    active: "Active", paused: "Paused", ended: "Ended",
  },
  detail: {
    title: "Details", edit: "Edit", pause: "Pause", resume: "Resume", skip: "Skip next occurrence",
    confirmReceipt: "Confirm receipt", markPaid: "Mark as paid", match: "Match transaction", end: "End schedule",
    delete: "Delete schedule", ask: "Ask Billie", close: "Close details", upcoming: "Upcoming occurrences", history: "Historical transactions",
    expectedAnnual: "Expected annual {kind}", accounts: "Accounts", tags: "Tags", notes: "Notes",
    deleteConfirm: "End this schedule? Past transactions are kept.",
  },
  empty: {
    heading: "Make recurring finances effortless",
    description: "Set up your regular income and payments once, and let Billie help you keep track.",
    addFirst: "Add your first recurring entry",
    detect: "Detect from existing transactions",
    noHistory: "Billie can detect recurring patterns once you import or record some transactions.",
    templates: {
      title: "Quick start",
      salary: "Salary & income", freelance: "Freelance & client payments", rent: "Rent & housing", subscriptions: "Subscriptions",
      utilities: "Utilities", insurance: "Insurance", loans: "Loan payments", savings: "Savings transfers",
    },
  },
  detection: {
    reviewBar: "{count} recurring transactions detected", reviewHint: "Review suggested schedules from your transaction history.",
    review: "Review suggestions", dismiss: "Dismiss", confirm: "Confirm", bulkConfirm: "Confirm selected", confidence: "Confidence",
    noneFound: "No new recurring patterns found.",
  },
  matching: {
    reviewBar: "{count} transactions may match your recurring bills", reviewHint: "Confirm a match to link it instead of recording a new entry.",
    review: "Review matches", dismiss: "Not a match", confirm: "Confirm match", confidence: "Confidence",
    undo: "Undo match for {date}",
    payments: "Payments {ids}",
    noneFound: "No pending matches right now.", alsoFound: "+{count} other possible match",
  },
  quickAdd: {
    title: "Add recurring", kind: { expense: "Expense", income: "Income", transfer: "Transfer" },
    name: "Name", amount: "Amount", currency: "Currency", frequency: "Recurrence", nextDate: "Next scheduled date",
    account: "Account", fromAccount: "From account", toAccount: "To account", category: "Category",
    // UI presets only — each resolves to the server's actual {frequency, interval} (or, for twice_monthly,
    // two linked monthly rules). Keep in sync with QuickAddRecurring's PRESET_SCHEDULES.
    presets: {
      daily: "Daily", weekly: "Weekly", biweekly: "Every two weeks", twice_monthly: "Twice a month",
      monthly: "Monthly", quarterly: "Every 3 months", yearly: "Yearly", custom: "Custom",
    },
    // The server's actual Finance::Domain::FREQUENCIES base units, for list/calendar display via frequencyText().
    frequencyUnits: { daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" },
    frequencyUnitPlural: { daily: "days", weekly: "weeks", monthly: "months", yearly: "years" },
    customUnit: "Unit", customInterval: "Every",
    secondOccurrenceNote: "Twice a month is created as two linked monthly entries (day {a} and day {b}).",
    more: "Additional details", amountKind: "Amount type", amountKinds: { fixed: "Fixed", variable: "Variable", estimated: "Estimated", unknown: "Unknown" },
    estimatedRange: "Estimated range", startDate: "Start date", endDate: "End date", occurrencesLimit: "Number of occurrences",
    reminders: "Reminder preferences", remindersSoon: "Coming soon", recordingMethod: "Recording method",
    recordingMethods: {
      smart_match: "Smart Match (recommended)", auto_record: "Auto Record", confirm_before_recording: "Confirm Before Recording", forecast_only: "Forecast Only",
    },
    tags: "Tags", notes: "Notes", personalOrBusiness: "Purpose", personal: "Personal", business: "Business",
    cancel: "Cancel", save: "Save", saving: "Saving…",
    errors: { name: "Enter a name.", amount: "Enter an amount, or set amount kind to Unknown.", account: "Choose an account.", toAccount: "Choose a destination account." },
  },
  assistant: {
    title: "Ask Billie", placeholder: "Add recurring income, track expenses, or plan future payments…",
    suggestions: {
      addIncome: "Add recurring income", addExpense: "Add recurring expense", scheduleTransfer: "Schedule a transfer",
      detect: "Detect recurring transactions", review: "Review upcoming bills",
    },
    send: "Send", thinking: "Thinking…", confirm: "Confirm", cancel: "Cancel",
    actionUnavailable: "The action could not be completed. Check the entry before trying again.",
  },
  contextBar: {
    reviewNeeded: "{count} recurring transactions need review.", priceIncrease: "Your {name} increased by {percent}%.",
    paymentLate: "Your expected {name} has not arrived.", renewingSoon: "{count} subscriptions are renewing this week.",
    cashRisk: "Your upcoming expenses may exceed your available balance.", later: "Later", dismiss: "Dismiss",
  },
};

export type PageMessages = typeof en;

const zhCN: PageMessages = {
  merchant: "商家", destinationAmount: "到账金额", transferFee: "转账手续费", noHistory: "尚无已入账的周期记录。",
  actionFailed: "操作未完成，请核对记录后重试。",
  loading: "正在加载周期性交易…", loadFailed: "周期性交易加载失败。", retry: "重试",
  title: "定期收支与账单",
  subtitle: "管理定期收入、支出和转账，提前掌握你的财务安排。",
  add: "添加定期项目",
  nav: { all: "全部", income: "收入", expense: "支出", transfer: "转账" },
  expenseGroups: { bills: "账单", subscriptions: "订阅", insurance: "保险", loans: "贷款", taxes: "税费" },
  views: { list: "列表", calendar: "日历", chart: "图表" },
  a11y: { previousMonth: "上个月", nextMonth: "下个月", period: "期间", view: "视图", incomeVsExpenses: "月度收入与支出", expenseBreakdown: "按分类的支出构成", expenseTrend: "支出趋势" },
  periods: { this_month: "本月", next_month: "下月", quarter: "按季度", annual: "年度预估", custom: "自定义区间" },
  summary: {
    income: "定期收入", expenses: "定期支出", transfers: "定期转账", netCashFlow: "定期净现金流",
    estimated: "预估", from: "从 {from}", to: "到 {to}",
  },
  filters: {
    toggle: "筛选", category: "分类", tag: "标签", account: "账户", currency: "币种", frequency: "频率",
    status: "计划状态", dateFrom: "起始日期", dateTo: "结束日期", amountMin: "最小金额", amountMax: "最大金额",
    personalOrBusiness: "个人 / 商业", apply: "应用筛选", reset: "重置",
  },
  list: {
    name: "名称", category: "分类", frequency: "频率", next: "下次", amount: "金额", status: "状态", schedule: "计划", actions: "操作",
    noneMatch: "没有符合这些筛选条件的定期项目。", every: "每 {count} {unit}",
  },
  status: {
    upcoming: "即将到来", expected: "预计", estimated: "预估", due: "已到期", overdue: "已逾期",
    pendingConfirmation: "待确认", received: "已收到", paid: "已支付", matched: "已匹配", skipped: "已跳过",
    active: "进行中", paused: "已暂停", ended: "已结束",
  },
  detail: {
    title: "详情", edit: "编辑", pause: "暂停", resume: "恢复", skip: "跳过下一次",
    confirmReceipt: "确认收款", markPaid: "标记为已支付", match: "匹配交易", end: "结束计划",
    delete: "删除计划", ask: "询问 Billie", close: "关闭详情", upcoming: "即将到来的发生记录", history: "历史交易",
    expectedAnnual: "预计年度{kind}", accounts: "账户", tags: "标签", notes: "备注",
    deleteConfirm: "结束此计划？过往交易会保留。",
  },
  empty: {
    heading: "让定期财务变得轻松",
    description: "一次性设置好你的定期收入和付款，让 Billie 帮你持续跟踪。",
    addFirst: "添加你的第一个定期项目",
    detect: "从现有交易中检测",
    noHistory: "导入或记录一些交易后，Billie 就能检测出定期模式。",
    templates: {
      title: "快速开始",
      salary: "工资与收入", freelance: "自由职业与客户付款", rent: "房租与住房", subscriptions: "订阅",
      utilities: "水电煤", insurance: "保险", loans: "贷款还款", savings: "储蓄转账",
    },
  },
  detection: {
    reviewBar: "检测到 {count} 笔定期交易", reviewHint: "查看从你的交易历史中建议的计划。",
    review: "查看建议", dismiss: "忽略", confirm: "确认", bulkConfirm: "确认所选", confidence: "置信度",
    noneFound: "未发现新的定期模式。",
  },
  matching: {
    reviewBar: "{count} 笔交易可能与你的定期账单匹配", reviewHint: "确认匹配以关联它，而不是记录一笔新项目。",
    review: "查看匹配", dismiss: "不是匹配", confirm: "确认匹配", confidence: "置信度",
    undo: "撤销 {date} 的匹配",
    payments: "付款记录 {ids}",
    noneFound: "目前没有待处理的匹配。", alsoFound: "+{count} 个其他可能匹配",
  },
  quickAdd: {
    title: "添加定期项目", kind: { expense: "支出", income: "收入", transfer: "转账" },
    name: "名称", amount: "金额", currency: "币种", frequency: "重复频率", nextDate: "下次计划日期",
    account: "账户", fromAccount: "转出账户", toAccount: "转入账户", category: "分类",
    presets: {
      daily: "每天", weekly: "每周", biweekly: "每两周", twice_monthly: "每月两次",
      monthly: "每月", quarterly: "每 3 个月", yearly: "每年", custom: "自定义",
    },
    frequencyUnits: { daily: "每天", weekly: "每周", monthly: "每月", yearly: "每年" },
    frequencyUnitPlural: { daily: "天", weekly: "周", monthly: "月", yearly: "年" },
    customUnit: "单位", customInterval: "每",
    secondOccurrenceNote: "每月两次会创建为两条关联的按月项目（第 {a} 天和第 {b} 天）。",
    more: "更多详情", amountKind: "金额类型", amountKinds: { fixed: "固定", variable: "浮动", estimated: "预估", unknown: "未知" },
    estimatedRange: "预估区间", startDate: "开始日期", endDate: "结束日期", occurrencesLimit: "发生次数",
    reminders: "提醒偏好", remindersSoon: "即将推出", recordingMethod: "记录方式",
    recordingMethods: {
      smart_match: "智能匹配（推荐）", auto_record: "自动记录", confirm_before_recording: "记录前确认", forecast_only: "仅预测",
    },
    tags: "标签", notes: "备注", personalOrBusiness: "用途", personal: "个人", business: "商业",
    cancel: "取消", save: "保存", saving: "正在保存…",
    errors: { name: "请输入名称。", amount: "请输入金额，或将金额类型设为未知。", account: "请选择一个账户。", toAccount: "请选择一个目标账户。" },
  },
  assistant: {
    title: "询问 Billie", placeholder: "添加定期收入、跟踪支出，或规划未来付款…",
    suggestions: {
      addIncome: "添加定期收入", addExpense: "添加定期支出", scheduleTransfer: "安排一笔转账",
      detect: "检测定期交易", review: "查看即将到来的账单",
    },
    send: "发送", thinking: "思考中…", confirm: "确认", cancel: "取消",
    actionUnavailable: "操作未完成，请核对记录后重试。",
  },
  contextBar: {
    reviewNeeded: "{count} 笔定期交易需要查看。", priceIncrease: "你的{name}上涨了 {percent}%。",
    paymentLate: "你预计的{name}尚未到账。", renewingSoon: "{count} 项订阅将在本周续订。",
    cashRisk: "你即将发生的支出可能超过可用余额。", later: "稍后", dismiss: "忽略",
  },
};

const zhTW: PageMessages = {
  merchant: "商家", destinationAmount: "入帳金額", transferFee: "轉帳手續費", noHistory: "尚無已入帳的週期紀錄。",
  actionFailed: "操作未完成，請核對紀錄後重試。",
  loading: "正在載入週期性交易…", loadFailed: "週期性交易載入失敗。", retry: "重試",
  title: "定期收支與帳單",
  subtitle: "管理定期收入、支出與轉帳，提前掌握你的財務安排。",
  add: "新增定期項目",
  nav: { all: "全部", income: "收入", expense: "支出", transfer: "轉帳" },
  expenseGroups: { bills: "帳單", subscriptions: "訂閱", insurance: "保險", loans: "貸款", taxes: "稅務" },
  views: { list: "列表", calendar: "行事曆", chart: "圖表" },
  a11y: { previousMonth: "上個月", nextMonth: "下個月", period: "期間", view: "檢視", incomeVsExpenses: "每月收入與支出", expenseBreakdown: "依分類的支出組成", expenseTrend: "支出趨勢" },
  periods: { this_month: "本月", next_month: "下月", quarter: "按季", annual: "年度預估", custom: "自訂區間" },
  summary: {
    income: "定期收入", expenses: "定期支出", transfers: "定期轉帳", netCashFlow: "定期淨現金流",
    estimated: "預估", from: "從 {from}", to: "到 {to}",
  },
  filters: {
    toggle: "篩選", category: "分類", tag: "標籤", account: "帳戶", currency: "幣別", frequency: "頻率",
    status: "排程狀態", dateFrom: "起始日期", dateTo: "結束日期", amountMin: "最小金額", amountMax: "最大金額",
    personalOrBusiness: "個人 / 商業", apply: "套用篩選", reset: "重設",
  },
  list: {
    name: "名稱", category: "分類", frequency: "頻率", next: "下次", amount: "金額", status: "狀態", schedule: "排程", actions: "操作",
    noneMatch: "沒有符合這些篩選條件的定期項目。", every: "每 {count} {unit}",
  },
  status: {
    upcoming: "即將到來", expected: "預計", estimated: "預估", due: "已到期", overdue: "已逾期",
    pendingConfirmation: "待確認", received: "已收款", paid: "已付款", matched: "已配對", skipped: "已略過",
    active: "進行中", paused: "已暫停", ended: "已結束",
  },
  detail: {
    title: "詳情", edit: "編輯", pause: "暫停", resume: "恢復", skip: "略過下一次",
    confirmReceipt: "確認收款", markPaid: "標記為已付款", match: "配對交易", end: "結束排程",
    delete: "刪除排程", ask: "詢問 Billie", close: "關閉詳情", upcoming: "即將發生的項目", history: "歷史交易",
    expectedAnnual: "預計年度{kind}", accounts: "帳戶", tags: "標籤", notes: "備註",
    deleteConfirm: "結束此排程？過去的交易會保留。",
  },
  empty: {
    heading: "讓定期財務變得輕鬆",
    description: "一次設定好你的定期收入與付款，讓 Billie 幫你持續追蹤。",
    addFirst: "新增你的第一個定期項目",
    detect: "從現有交易中偵測",
    noHistory: "匯入或記錄一些交易後，Billie 就能偵測出定期模式。",
    templates: {
      title: "快速開始",
      salary: "薪資與收入", freelance: "接案與客戶付款", rent: "房租與住房", subscriptions: "訂閱",
      utilities: "水電瓦斯", insurance: "保險", loans: "貸款還款", savings: "儲蓄轉帳",
    },
  },
  detection: {
    reviewBar: "偵測到 {count} 筆定期交易", reviewHint: "查看從你的交易紀錄中建議的排程。",
    review: "查看建議", dismiss: "忽略", confirm: "確認", bulkConfirm: "確認所選", confidence: "信心指數",
    noneFound: "未發現新的定期模式。",
  },
  matching: {
    reviewBar: "{count} 筆交易可能與你的定期帳單相符", reviewHint: "確認配對以關聯它，而不是記錄一筆新項目。",
    review: "查看配對", dismiss: "不是配對", confirm: "確認配對", confidence: "信心指數",
    undo: "撤銷 {date} 的配對",
    payments: "付款紀錄 {ids}",
    noneFound: "目前沒有待處理的配對。", alsoFound: "+{count} 個其他可能配對",
  },
  quickAdd: {
    title: "新增定期項目", kind: { expense: "支出", income: "收入", transfer: "轉帳" },
    name: "名稱", amount: "金額", currency: "幣別", frequency: "重複頻率", nextDate: "下次排程日期",
    account: "帳戶", fromAccount: "轉出帳戶", toAccount: "轉入帳戶", category: "分類",
    presets: {
      daily: "每天", weekly: "每週", biweekly: "每兩週", twice_monthly: "每月兩次",
      monthly: "每月", quarterly: "每 3 個月", yearly: "每年", custom: "自訂",
    },
    frequencyUnits: { daily: "每天", weekly: "每週", monthly: "每月", yearly: "每年" },
    frequencyUnitPlural: { daily: "天", weekly: "週", monthly: "月", yearly: "年" },
    customUnit: "單位", customInterval: "每",
    secondOccurrenceNote: "每月兩次會建立為兩筆關聯的按月項目（第 {a} 天和第 {b} 天）。",
    more: "更多詳情", amountKind: "金額類型", amountKinds: { fixed: "固定", variable: "浮動", estimated: "預估", unknown: "未知" },
    estimatedRange: "預估區間", startDate: "開始日期", endDate: "結束日期", occurrencesLimit: "發生次數",
    reminders: "提醒偏好", remindersSoon: "即將推出", recordingMethod: "記錄方式",
    recordingMethods: {
      smart_match: "智慧配對（建議）", auto_record: "自動記錄", confirm_before_recording: "記錄前確認", forecast_only: "僅預測",
    },
    tags: "標籤", notes: "備註", personalOrBusiness: "用途", personal: "個人", business: "商業",
    cancel: "取消", save: "儲存", saving: "正在儲存…",
    errors: { name: "請輸入名稱。", amount: "請輸入金額，或將金額類型設為未知。", account: "請選擇一個帳戶。", toAccount: "請選擇一個目的帳戶。" },
  },
  assistant: {
    title: "詢問 Billie", placeholder: "新增定期收入、追蹤支出，或規劃未來付款…",
    suggestions: {
      addIncome: "新增定期收入", addExpense: "新增定期支出", scheduleTransfer: "安排一筆轉帳",
      detect: "偵測定期交易", review: "查看即將到來的帳單",
    },
    send: "傳送", thinking: "思考中…", confirm: "確認", cancel: "取消",
    actionUnavailable: "操作未完成，請核對紀錄後重試。",
  },
  contextBar: {
    reviewNeeded: "{count} 筆定期交易需要查看。", priceIncrease: "你的{name}上漲了 {percent}%。",
    paymentLate: "你預計的{name}尚未入帳。", renewingSoon: "{count} 項訂閱將在本週續訂。",
    cashRisk: "你即將發生的支出可能超過可用餘額。", later: "稍後", dismiss: "忽略",
  },
};

const ja: PageMessages = {
  merchant: "取引先", destinationAmount: "振替先の金額", transferFee: "振替手数料", noHistory: "記帳済みの取引はありません。",
  actionFailed: "操作を完了できませんでした。記録を確認してください。",
  loading: "定期取引を読み込み中…", loadFailed: "定期取引を読み込めませんでした。", retry: "再試行",
  title: "定期収支・請求",
  subtitle: "定期的な収入、支出、振替を管理し、先々の支払いを把握しましょう。",
  add: "定期項目を追加",
  nav: { all: "すべて", income: "収入", expense: "支出", transfer: "振替" },
  expenseGroups: { bills: "請求", subscriptions: "サブスクリプション", insurance: "保険", loans: "ローン", taxes: "税金" },
  views: { list: "リスト", calendar: "カレンダー", chart: "グラフ" },
  a11y: { previousMonth: "前の月", nextMonth: "次の月", period: "期間", view: "表示", incomeVsExpenses: "月別の収入と支出", expenseBreakdown: "カテゴリ別の支出内訳", expenseTrend: "支出の推移" },
  periods: { this_month: "今月", next_month: "来月", quarter: "四半期ごと", annual: "年間見積もり", custom: "期間を指定" },
  summary: {
    income: "定期収入", expenses: "定期支出", transfers: "定期振替", netCashFlow: "定期純キャッシュフロー",
    estimated: "見積もり", from: "{from} から", to: "{to} まで",
  },
  filters: {
    toggle: "絞り込み", category: "カテゴリ", tag: "タグ", account: "口座", currency: "通貨", frequency: "頻度",
    status: "スケジュールの状態", dateFrom: "開始日", dateTo: "終了日", amountMin: "最小金額", amountMax: "最大金額",
    personalOrBusiness: "個人 / 事業", apply: "絞り込みを適用", reset: "リセット",
  },
  list: {
    name: "名前", category: "カテゴリ", frequency: "頻度", next: "次回", amount: "金額", status: "状態", schedule: "スケジュール", actions: "操作",
    noneMatch: "この条件に一致する定期項目はありません。", every: "{count}{unit}ごと",
  },
  status: {
    upcoming: "予定", expected: "予定額", estimated: "見積もり", due: "期限", overdue: "期限超過",
    pendingConfirmation: "確認待ち", received: "受領済み", paid: "支払い済み", matched: "照合済み", skipped: "スキップ済み",
    active: "有効", paused: "一時停止中", ended: "終了",
  },
  detail: {
    title: "詳細", edit: "編集", pause: "一時停止", resume: "再開", skip: "次回をスキップ",
    confirmReceipt: "受領を確認", markPaid: "支払い済みにする", match: "取引と照合", end: "スケジュールを終了",
    delete: "スケジュールを削除", ask: "Billie に聞く", close: "詳細を閉じる", upcoming: "今後の予定", history: "過去の取引",
    expectedAnnual: "年間見込み{kind}", accounts: "口座", tags: "タグ", notes: "メモ",
    deleteConfirm: "このスケジュールを終了しますか？過去の取引は残ります。",
  },
  empty: {
    heading: "定期的なお金のやりくりを手間なく",
    description: "定期的な収入や支払いを一度設定すれば、あとは Billie が把握を手伝います。",
    addFirst: "最初の定期項目を追加",
    detect: "既存の取引から検出",
    noHistory: "取引を取り込むか記録すると、Billie が定期パターンを検出できるようになります。",
    templates: {
      title: "クイックスタート",
      salary: "給与・収入", freelance: "フリーランス・クライアント報酬", rent: "家賃・住居費", subscriptions: "サブスクリプション",
      utilities: "公共料金", insurance: "保険", loans: "ローンの返済", savings: "貯蓄への振替",
    },
  },
  detection: {
    reviewBar: "{count} 件の定期的な取引を検出しました", reviewHint: "取引履歴から提案されたスケジュールを確認してください。",
    review: "提案を確認", dismiss: "却下", confirm: "確認", bulkConfirm: "選択した項目を確認", confidence: "信頼度",
    noneFound: "新しい定期パターンは見つかりませんでした。",
  },
  matching: {
    reviewBar: "{count} 件の取引が定期請求と一致する可能性があります", reviewHint: "一致を確認すると、新規項目として記録する代わりに紐付けられます。",
    review: "一致候補を確認", dismiss: "一致しない", confirm: "一致を確認", confidence: "信頼度",
    undo: "{date} の照合を解除",
    payments: "支払い {ids}",
    noneFound: "現在、保留中の一致候補はありません。", alsoFound: "ほかに {count} 件の一致候補",
  },
  quickAdd: {
    title: "定期項目を追加", kind: { expense: "支出", income: "収入", transfer: "振替" },
    name: "名前", amount: "金額", currency: "通貨", frequency: "繰り返し", nextDate: "次回の予定日",
    account: "口座", fromAccount: "振替元口座", toAccount: "振替先口座", category: "カテゴリ",
    presets: {
      daily: "毎日", weekly: "毎週", biweekly: "2週間ごと", twice_monthly: "月2回",
      monthly: "毎月", quarterly: "3か月ごと", yearly: "毎年", custom: "カスタム",
    },
    frequencyUnits: { daily: "毎日", weekly: "毎週", monthly: "毎月", yearly: "毎年" },
    frequencyUnitPlural: { daily: "日", weekly: "週", monthly: "か月", yearly: "年" },
    customUnit: "単位", customInterval: "間隔",
    secondOccurrenceNote: "月2回は、連動する2つの毎月項目（{a} 日目と {b} 日目）として作成されます。",
    more: "詳細設定", amountKind: "金額の種類", amountKinds: { fixed: "固定", variable: "変動", estimated: "見積もり", unknown: "不明" },
    estimatedRange: "見積もり範囲", startDate: "開始日", endDate: "終了日", occurrencesLimit: "発生回数",
    reminders: "リマインダー設定", remindersSoon: "近日公開", recordingMethod: "記録方法",
    recordingMethods: {
      smart_match: "スマート照合（推奨）", auto_record: "自動記録", confirm_before_recording: "記録前に確認", forecast_only: "予測のみ",
    },
    tags: "タグ", notes: "メモ", personalOrBusiness: "用途", personal: "個人", business: "事業",
    cancel: "キャンセル", save: "保存", saving: "保存中…",
    errors: { name: "名前を入力してください。", amount: "金額を入力するか、金額の種類を「不明」にしてください。", account: "口座を選択してください。", toAccount: "振替先口座を選択してください。" },
  },
  assistant: {
    title: "Billie に聞く", placeholder: "定期収入の追加、支出の記録、今後の支払いの計画などができます…",
    suggestions: {
      addIncome: "定期収入を追加", addExpense: "定期支出を追加", scheduleTransfer: "振替を予定する",
      detect: "定期的な取引を検出", review: "今後の請求を確認",
    },
    send: "送信", thinking: "考え中…", confirm: "確認", cancel: "キャンセル",
    actionUnavailable: "操作を完了できませんでした。記録を確認してください。",
  },
  contextBar: {
    reviewNeeded: "{count} 件の定期取引を確認してください。", priceIncrease: "{name} が {percent}% 値上がりしました。",
    paymentLate: "予定していた {name} がまだ届いていません。", renewingSoon: "{count} 件のサブスクリプションが今週更新されます。",
    cashRisk: "今後の支出が利用可能残高を超える可能性があります。", later: "あとで", dismiss: "閉じる",
  },
};

const ko: PageMessages = {
  merchant: "거래처", destinationAmount: "입금액", transferFee: "이체 수수료", noHistory: "기록된 거래가 없습니다.",
  actionFailed: "작업을 완료할 수 없습니다. 기록을 확인하세요.",
  loading: "정기 거래를 불러오는 중…", loadFailed: "정기 거래를 불러올 수 없습니다.", retry: "다시 시도",
  title: "정기 수입/지출 및 청구",
  subtitle: "정기 수입, 지출, 이체를 관리하고 재정 약속을 미리 파악하세요.",
  add: "정기 항목 추가",
  nav: { all: "전체", income: "수입", expense: "지출", transfer: "이체" },
  expenseGroups: { bills: "청구서", subscriptions: "구독", insurance: "보험", loans: "대출", taxes: "세금" },
  views: { list: "목록", calendar: "달력", chart: "차트" },
  a11y: { previousMonth: "이전 달", nextMonth: "다음 달", period: "기간", view: "보기", incomeVsExpenses: "월별 수입 및 지출", expenseBreakdown: "카테고리별 지출 구성", expenseTrend: "지출 추이" },
  periods: { this_month: "이번 달", next_month: "다음 달", quarter: "분기별", annual: "연간 추정", custom: "사용자 지정 기간" },
  summary: {
    income: "정기 수입", expenses: "정기 지출", transfers: "정기 이체", netCashFlow: "정기 순현금흐름",
    estimated: "추정", from: "{from}부터", to: "{to}까지",
  },
  filters: {
    toggle: "필터", category: "분류", tag: "태그", account: "계좌", currency: "통화", frequency: "주기",
    status: "일정 상태", dateFrom: "시작일", dateTo: "종료일", amountMin: "최소 금액", amountMax: "최대 금액",
    personalOrBusiness: "개인 / 사업", apply: "필터 적용", reset: "초기화",
  },
  list: {
    name: "이름", category: "분류", frequency: "주기", next: "다음", amount: "금액", status: "상태", schedule: "일정", actions: "작업",
    noneMatch: "이 필터와 일치하는 정기 항목이 없습니다.", every: "{count}{unit}마다",
  },
  status: {
    upcoming: "예정", expected: "예상", estimated: "추정", due: "도래", overdue: "연체",
    pendingConfirmation: "확인 대기 중", received: "입금됨", paid: "지급됨", matched: "일치됨", skipped: "건너뜀",
    active: "진행 중", paused: "일시 중지됨", ended: "종료됨",
  },
  detail: {
    title: "세부 정보", edit: "편집", pause: "일시 중지", resume: "재개", skip: "다음 건너뛰기",
    confirmReceipt: "입금 확인", markPaid: "지급 완료로 표시", match: "거래와 일치시키기", end: "일정 종료",
    delete: "일정 삭제", ask: "Billie에게 물어보기", close: "세부 정보 닫기", upcoming: "예정된 발생 건", history: "과거 거래",
    expectedAnnual: "예상 연간 {kind}", accounts: "계좌", tags: "태그", notes: "메모",
    deleteConfirm: "이 일정을 종료할까요? 과거 거래는 유지됩니다.",
  },
  empty: {
    heading: "정기 재정 관리를 더 쉽게",
    description: "정기 수입과 지출을 한 번만 설정하면 Billie가 계속 추적하도록 도와줍니다.",
    addFirst: "첫 정기 항목 추가하기",
    detect: "기존 거래에서 감지하기",
    noHistory: "거래를 가져오거나 기록하면 Billie가 정기 패턴을 감지할 수 있습니다.",
    templates: {
      title: "빠른 시작",
      salary: "급여 및 수입", freelance: "프리랜스 및 고객 지급", rent: "임대료 및 주거비", subscriptions: "구독",
      utilities: "공과금", insurance: "보험", loans: "대출 상환", savings: "저축 이체",
    },
  },
  detection: {
    reviewBar: "{count}건의 정기 거래가 감지되었습니다", reviewHint: "거래 내역에서 제안된 일정을 검토하세요.",
    review: "제안 검토", dismiss: "무시", confirm: "확인", bulkConfirm: "선택 항목 확인", confidence: "신뢰도",
    noneFound: "새로운 정기 패턴을 찾지 못했습니다.",
  },
  matching: {
    reviewBar: "{count}건의 거래가 정기 청구와 일치할 수 있습니다", reviewHint: "일치를 확인하면 새 항목을 기록하는 대신 연결됩니다.",
    review: "일치 항목 검토", dismiss: "일치 아님", confirm: "일치 확인", confidence: "신뢰도",
    undo: "{date} 매칭 취소",
    payments: "결제 {ids}",
    noneFound: "현재 대기 중인 일치 항목이 없습니다.", alsoFound: "그 외 가능한 일치 {count}건",
  },
  quickAdd: {
    title: "정기 항목 추가", kind: { expense: "지출", income: "수입", transfer: "이체" },
    name: "이름", amount: "금액", currency: "통화", frequency: "반복", nextDate: "다음 예정일",
    account: "계좌", fromAccount: "출금 계좌", toAccount: "입금 계좌", category: "분류",
    presets: {
      daily: "매일", weekly: "매주", biweekly: "격주", twice_monthly: "월 2회",
      monthly: "매월", quarterly: "3개월마다", yearly: "매년", custom: "사용자 지정",
    },
    frequencyUnits: { daily: "매일", weekly: "매주", monthly: "매월", yearly: "매년" },
    frequencyUnitPlural: { daily: "일", weekly: "주", monthly: "개월", yearly: "년" },
    customUnit: "단위", customInterval: "주기",
    secondOccurrenceNote: "월 2회는 연결된 두 개의 월간 항목({a}일, {b}일)으로 생성됩니다.",
    more: "추가 정보", amountKind: "금액 유형", amountKinds: { fixed: "고정", variable: "변동", estimated: "추정", unknown: "알 수 없음" },
    estimatedRange: "추정 범위", startDate: "시작일", endDate: "종료일", occurrencesLimit: "발생 횟수",
    reminders: "알림 설정", remindersSoon: "출시 예정", recordingMethod: "기록 방식",
    recordingMethods: {
      smart_match: "스마트 매칭(권장)", auto_record: "자동 기록", confirm_before_recording: "기록 전 확인", forecast_only: "예측만",
    },
    tags: "태그", notes: "메모", personalOrBusiness: "용도", personal: "개인", business: "사업",
    cancel: "취소", save: "저장", saving: "저장 중…",
    errors: { name: "이름을 입력하세요.", amount: "금액을 입력하거나 금액 유형을 '알 수 없음'으로 설정하세요.", account: "계좌를 선택하세요.", toAccount: "입금 계좌를 선택하세요." },
  },
  assistant: {
    title: "Billie에게 물어보기", placeholder: "정기 수입 추가, 지출 추적, 향후 지급 계획 등을 입력하세요…",
    suggestions: {
      addIncome: "정기 수입 추가", addExpense: "정기 지출 추가", scheduleTransfer: "이체 예약",
      detect: "정기 거래 감지", review: "다가오는 청구 검토",
    },
    send: "보내기", thinking: "생각 중…", confirm: "확인", cancel: "취소",
    actionUnavailable: "작업을 완료할 수 없습니다. 기록을 확인하세요.",
  },
  contextBar: {
    reviewNeeded: "{count}건의 정기 거래를 검토해야 합니다.", priceIncrease: "{name}이(가) {percent}% 인상되었습니다.",
    paymentLate: "예상했던 {name}이(가) 아직 들어오지 않았습니다.", renewingSoon: "{count}개의 구독이 이번 주에 갱신됩니다.",
    cashRisk: "앞으로의 지출이 사용 가능한 잔액을 초과할 수 있습니다.", later: "나중에", dismiss: "무시",
  },
};

const es: PageMessages = {
  merchant: "Comercio", destinationAmount: "Importe de destino", transferFee: "Comisión de transferencia", noHistory: "No hay movimientos registrados.",
  actionFailed: "No se pudo completar la acción. Revisa el movimiento antes de reintentar.",
  loading: "Cargando movimientos recurrentes…", loadFailed: "No se pudieron cargar los movimientos recurrentes.", retry: "Reintentar",
  title: "Recurrentes y facturas",
  subtitle: "Gestiona ingresos, gastos y transferencias recurrentes. Adelántate a tus compromisos financieros.",
  add: "Añadir recurrente",
  nav: { all: "Todos", income: "Ingresos", expense: "Gastos", transfer: "Transferencias" },
  expenseGroups: { bills: "Facturas", subscriptions: "Suscripciones", insurance: "Seguros", loans: "Préstamos", taxes: "Impuestos" },
  views: { list: "Lista", calendar: "Calendario", chart: "Gráfico" },
  a11y: { previousMonth: "Mes anterior", nextMonth: "Mes siguiente", period: "Periodo", view: "Vista", incomeVsExpenses: "Ingresos y gastos por mes", expenseBreakdown: "Desglose de gastos por categoría", expenseTrend: "Tendencia de gastos" },
  periods: { this_month: "Este mes", next_month: "Próximo mes", quarter: "Trimestral", annual: "Estimación anual", custom: "Período personalizado" },
  summary: {
    income: "Ingresos recurrentes", expenses: "Gastos recurrentes", transfers: "Transferencias recurrentes", netCashFlow: "Flujo de caja recurrente neto",
    estimated: "Estimado", from: "Desde {from}", to: "hasta {to}",
  },
  filters: {
    toggle: "Filtros", category: "Categoría", tag: "Etiqueta", account: "Cuenta", currency: "Moneda", frequency: "Frecuencia",
    status: "Estado del calendario", dateFrom: "Desde", dateTo: "Hasta", amountMin: "Importe mínimo", amountMax: "Importe máximo",
    personalOrBusiness: "Personal / negocio", apply: "Aplicar filtros", reset: "Restablecer",
  },
  list: {
    name: "Nombre", category: "Categoría", frequency: "Frecuencia", next: "Próximo", amount: "Importe", status: "Estado", schedule: "Calendario", actions: "Acciones",
    noneMatch: "Ningún elemento recurrente coincide con estos filtros.", every: "Cada {count} {unit}",
  },
  status: {
    upcoming: "Próximo", expected: "Previsto", estimated: "Estimado", due: "Vence", overdue: "Vencido",
    pendingConfirmation: "Pendiente de confirmación", received: "Recibido", paid: "Pagado", matched: "Vinculado", skipped: "Omitido",
    active: "Activo", paused: "Pausado", ended: "Finalizado",
  },
  detail: {
    title: "Detalles", edit: "Editar", pause: "Pausar", resume: "Reanudar", skip: "Omitir el próximo",
    confirmReceipt: "Confirmar recepción", markPaid: "Marcar como pagado", match: "Vincular transacción", end: "Finalizar calendario",
    delete: "Eliminar calendario", ask: "Preguntar a Billie", close: "Cerrar detalles", upcoming: "Próximas repeticiones", history: "Transacciones históricas",
    expectedAnnual: "{kind} anual previsto", accounts: "Cuentas", tags: "Etiquetas", notes: "Notas",
    deleteConfirm: "¿Finalizar este calendario? Las transacciones pasadas se conservan.",
  },
  empty: {
    heading: "Simplifica tus finanzas recurrentes",
    description: "Configura una vez tus ingresos y pagos habituales, y deja que Billie te ayude a hacerles seguimiento.",
    addFirst: "Añade tu primer elemento recurrente",
    detect: "Detectar a partir de transacciones existentes",
    noHistory: "Billie puede detectar patrones recurrentes en cuanto importes o registres algunas transacciones.",
    templates: {
      title: "Inicio rápido",
      salary: "Nómina e ingresos", freelance: "Autónomos y pagos de clientes", rent: "Alquiler y vivienda", subscriptions: "Suscripciones",
      utilities: "Suministros", insurance: "Seguros", loans: "Pagos de préstamos", savings: "Transferencias de ahorro",
    },
  },
  detection: {
    reviewBar: "{count} transacciones recurrentes detectadas", reviewHint: "Revisa los calendarios sugeridos a partir de tu historial de transacciones.",
    review: "Revisar sugerencias", dismiss: "Descartar", confirm: "Confirmar", bulkConfirm: "Confirmar selección", confidence: "Confianza",
    noneFound: "No se encontraron patrones recurrentes nuevos.",
  },
  matching: {
    reviewBar: "{count} transacciones podrían coincidir con tus facturas recurrentes", reviewHint: "Confirma una coincidencia para vincularla en lugar de registrar un elemento nuevo.",
    review: "Revisar coincidencias", dismiss: "No coincide", confirm: "Confirmar coincidencia", confidence: "Confianza",
    undo: "Deshacer coincidencia del {date}",
    payments: "Pagos {ids}",
    noneFound: "No hay coincidencias pendientes por ahora.", alsoFound: "+{count} otra posible coincidencia",
  },
  quickAdd: {
    title: "Añadir recurrente", kind: { expense: "Gasto", income: "Ingreso", transfer: "Transferencia" },
    name: "Nombre", amount: "Importe", currency: "Moneda", frequency: "Recurrencia", nextDate: "Próxima fecha programada",
    account: "Cuenta", fromAccount: "Cuenta de origen", toAccount: "Cuenta de destino", category: "Categoría",
    presets: {
      daily: "Diario", weekly: "Semanal", biweekly: "Cada dos semanas", twice_monthly: "Dos veces al mes",
      monthly: "Mensual", quarterly: "Cada 3 meses", yearly: "Anual", custom: "Personalizado",
    },
    frequencyUnits: { daily: "Diario", weekly: "Semanal", monthly: "Mensual", yearly: "Anual" },
    frequencyUnitPlural: { daily: "días", weekly: "semanas", monthly: "meses", yearly: "años" },
    customUnit: "Unidad", customInterval: "Cada",
    secondOccurrenceNote: "Dos veces al mes se crea como dos entradas mensuales vinculadas (día {a} y día {b}).",
    more: "Detalles adicionales", amountKind: "Tipo de importe", amountKinds: { fixed: "Fijo", variable: "Variable", estimated: "Estimado", unknown: "Desconocido" },
    estimatedRange: "Rango estimado", startDate: "Fecha de inicio", endDate: "Fecha de fin", occurrencesLimit: "Número de repeticiones",
    reminders: "Preferencias de recordatorio", remindersSoon: "Próximamente", recordingMethod: "Método de registro",
    recordingMethods: {
      smart_match: "Coincidencia inteligente (recomendado)", auto_record: "Registro automático", confirm_before_recording: "Confirmar antes de registrar", forecast_only: "Solo previsión",
    },
    tags: "Etiquetas", notes: "Notas", personalOrBusiness: "Finalidad", personal: "Personal", business: "Negocio",
    cancel: "Cancelar", save: "Guardar", saving: "Guardando…",
    errors: { name: "Introduce un nombre.", amount: "Introduce un importe, o establece el tipo de importe en Desconocido.", account: "Elige una cuenta.", toAccount: "Elige una cuenta de destino." },
  },
  assistant: {
    title: "Preguntar a Billie", placeholder: "Añade ingresos recurrentes, haz seguimiento de gastos o planifica pagos futuros…",
    suggestions: {
      addIncome: "Añadir ingreso recurrente", addExpense: "Añadir gasto recurrente", scheduleTransfer: "Programar una transferencia",
      detect: "Detectar transacciones recurrentes", review: "Revisar próximas facturas",
    },
    send: "Enviar", thinking: "Pensando…", confirm: "Confirmar", cancel: "Cancelar",
    actionUnavailable: "No se pudo completar la acción. Revisa el movimiento antes de reintentar.",
  },
  contextBar: {
    reviewNeeded: "{count} transacciones recurrentes necesitan revisión.", priceIncrease: "Tu {name} subió un {percent}%.",
    paymentLate: "Tu {name} previsto todavía no ha llegado.", renewingSoon: "{count} suscripciones se renuevan esta semana.",
    cashRisk: "Tus próximos gastos podrían superar tu saldo disponible.", later: "Más tarde", dismiss: "Descartar",
  },
};

const pageMessages: Record<string, PageMessages> = { en, "zh-CN": zhCN, "zh-TW": zhTW, ja, ko, es };
export const pageCopy = (locale: string): PageMessages => pageMessages[locale] ?? en;

/** "Weekly" for interval 1, "Every 2 weeks" for interval > 1 — the server's frequency+interval, in words. */
export function frequencyText(c: PageMessages, frequency: Frequency, interval: number): string {
  if (interval <= 1) return c.quickAdd.frequencyUnits[frequency];
  return c.list.every.replace("{count}", String(interval)).replace("{unit}", c.quickAdd.frequencyUnitPlural[frequency]);
}
