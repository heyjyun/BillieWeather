// Strings of the website's Billie Command panel (protocol billie-command/1.0): progress stages, typed
// result cards, clarification and confirmation, and every failure code the Rails gateway can return.
// Every language has exactly the English keys (checked by test/commandPanel.test.tsx).

export const panelEn = {
  inputLabel: "Command or question",
  placeholder: "Ask a question or enter a command…",
  execute: "Run",
  close: "Close",
  running: "Running your command…",
  stages: {
    received: "Received", understanding: "Understanding the request", understood: "Understood: {intent}", checking: "Checking details",
    waiting: "Waiting for your answer", awaitingConfirmation: "Waiting for your confirmation", running: "Looking it up", executing: "Saving", saved: "Saved", completed: "Done",
  },
  routes: { system1_client: "on this device", system1_server: "BillieWeather rules", system2: "BillieWeather AI" },
  intents: {
    "transaction.create": "New entry", "transaction.batch_create": "Several entries", "transaction.query": "Find transactions", "transaction.recategorize": "Change category",
    "transaction.update": "Edit a transaction", "transaction.delete": "Delete a transaction", "transaction.exclude": "Exclude from totals", "transaction.include": "Count in totals again",
    "transfer.create": "Internal transfer", "account.query": "Accounts", "balance.query": "Balance", "net_worth.query": "Net worth", "fixed_asset.query": "Fixed assets",
    "spending.query": "Spending", "income.query": "Income", "budget.query": "Budgets", "budget.create": "New budget", "budget.update": "Change a budget",
    "forecast.run": "Cash-flow forecast", "navigation.open": "Open a page", "category.query": "Categories", "category.create": "New category", "category.rename": "Rename a category",
    "account.create": "New account", "account.update_balance": "Update a balance", "account.rename": "Rename an account", "account.archive": "Archive an account",
    "recurring.query": "Recurring bills",
  },
  types: { expense: "Expense", income: "Income" },
  card: {
    currentBudget: "Current budget", previousMonthSpending: "Last month’s spending",
    account: "Account", category: "Category", date: "Date", amount: "Amount", assumedAccount: "Your only account was used.", count: "{count} transaction(s)",
    entries: "{count} entries", total: "Total", internal: "Internal record — no money is moved.", allTime: "All time", incomplete: "Incomplete: {count} item(s) could not be valued.",
    knownSoFar: "Known so far: {amount}", details: "View details", open: "Open", destructive: "This deletes data.", before: "Before", after: "After", none: "—",
    changes: "{count} change(s)", unknown: "Unknown", saved: "Saved", spent: "Used {spent} of {amount}",
  },
  metrics: {
    spending: "Spending", income: "Income", account_balance: "Balance", available_funds: "Available funds", net_worth: "Net worth", transactions: "Transactions",
    accounts: "Accounts", fixed_assets: "Fixed assets", budgets: "Budgets", categories: "Categories", recurring: "Recurring bills",
    assets: "Assets", liabilities: "Liabilities", current_value: "Current value", equity: "Equity",
  },
  forecast: {
    title: "Cash-flow forecast · {days} days", current: "Now", projected: "Projected", lowest: "Lowest", shortfallYes: "Projected to fall below zero on {date}.",
    shortfallNo: "No shortfall projected in the next {days} days.", shortfallUnknown: "No current balance is known, so a shortfall can't be checked.",
  },
  fields: {
    account: "account", from_account: "source account", to_account: "destination account", category: "category", new_category: "new category", amount: "amount",
    new_amount: "new amount", date: "date", new_date: "new date", transaction_id: "transaction", currency: "currency", budget_period: "budget period", period: "dates",
    items: "entries", note: "note", query: "merchant or description", name: "name", page: "page", balance: "balance", from: "category", to: "new name",
    deleted: "Deleted", created: "Created", booked_on: "Date", update: "Change", create: "New", excluded: "Excluded", days: "days",
  },
  clarify: {
    title: "One more detail", continue: "Continue", rephrase: "Please type the command again with a little more detail.",
    codes: {
      account_missing: "Which account was this?", account_incompatible: "That account can't be used for this. Choose another account.", account_ambiguous: "Several accounts match. Which one?", currency_mismatch: "That account uses a different currency. Choose an account in {value}.",
      category_unknown: "Which category?", transaction_not_found: "No matching transaction was found. Choose one or rephrase.", transaction_ambiguous: "Several transactions match. Which one?",
      budget_not_found: "There is no such budget yet. Which one did you mean?", missing: "Please add the {field}.", amount_invalid: "That amount can't be used. Enter it again.",
      amount_zero: "The amount can't be zero.", amount_precision: "Use at most two decimals.", amount_too_large: "That amount is too large.", date_invalid: "That date can't be read. Use YYYY-MM-DD.",
      date_out_of_range: "That date is too far away.", period_invalid: "Those dates can't be read.", value_invalid: "That value can't be used.", same_account: "Choose two different accounts.",
      nothing_to_change: "What should change?", text_too_long: "That is too long.", items_invalid: "Those entries can't be read.", generic: "Please check the {field}.",
    },
  },
  intelligence: {"answer": "Answer", "accounts": "Accounts to create", "include": "Include", "cardOn": "Card on this credit line", "unknown": "Unknown", "derived": "Calculated: limit − available. Not the amount owed.", "keptUnknown": "Not given, kept unknown: {fields}", "settles": "{mode} settled in {currency}", "partly": "Partly", "fully": "Fully", "needsLine": "A card is saved with its credit line.", "createOrQuery": "Do you want to add these accounts, or look up the accounts you have? Say “add …” or ask a question.", "newConversation": "New conversation", "conversationReset": "Started a new conversation. Earlier answers are no longer used.", "questions": {"budget_basis_incomplete": "That total is incomplete (some foreign amounts have no exchange rate), so it can't be the budget base. Say the amount you want.", "budget_basis_currency": "That amount is in a different currency from your budgets. Say the budget amount in your book currency.", "budget_basis_filtered": "That amount covers only some merchants, not a whole category. Which category should the budget be for, and how much?", "budget_basis_period": "That amount covers a different period than the budget (monthly or yearly). Say the amount, or ask for one month's spending first."}, "fields": {"name": "Name", "institution": "Institution", "account_type": "Type", "currency": "Currency", "balance": "Balance", "credit_limit": "Credit limit", "available_credit": "Available credit", "utilized_credit": "Utilized credit", "outstanding_balance": "Amount owed", "label": "Card", "last4": "Last four digits"}, "facts": {"installment_principal": "instalment principal", "interest_rate": "interest rate", "repayment_schedule": "repayment schedule", "statement_balance": "statement balance", "card_number": "card number", "outstanding_balance": "amount owed", "balance": "balance", "last4": "last four digits", "credit_limit": "credit limit"}},
  confirm: {
    title: "Review and confirm", confirm: "Confirm", cancel: "Cancel", acknowledge: "I understand this deletes data.", high: "This is a high-risk change.",
    undoUnavailable: "This can't be undone afterwards.", stale: "Your data changed since the preview. Review it again.", saving: "Saving…",
  },
  done: { askBillie: "Continue in Ask Billie", saved: "Saved.", undo: "Undo", undone: "Undone.", cancelled: "Cancelled. Nothing was changed.", answered: "Done." },
  failed: {
    title: "That didn't work", committedYes: "Changes were saved.", committedNo: "No changes were made.", committedUnknown: "It is not known whether changes were saved. Check the page before trying again.",
    retry: "Try again", settings: "Open privacy settings",
    codes: {
      unsupported: "I can't do that yet. Try rephrasing, or use the page directly.", unsupported_command: "That command is not available.",
      ai_not_allowed: "BillieWeather AI is off for your account, so only simple commands understood on this device work. You can turn it on in Privacy settings.",
      ai_unavailable: "BillieWeather AI is not available right now. Simple commands still work.", ai_failed: "BillieWeather AI could not answer just now. Try again.",
      ai_invalid_result: "The command could not be understood reliably. Try rephrasing.", sensitive_content: "That looks like a card or account number, so it was not sent. Remove it and try again.",
      confirmation_expired: "This confirmation expired. Run the command again.", confirmation_invalid: "This confirmation is no longer valid. Run the command again.",
      acknowledgement_required: "Tick the acknowledgement first.", undo_conflict: "This changed again since, so nothing was undone.", undo_expired: "It is too late to undo this.",
      undo_unavailable: "There is nothing to undo.", not_found: "That command no longer exists.", rate_limited: "Too many commands at once. Wait a moment and try again.",
      execution_error: "The change could not be saved.", malformed: "The request could not be read.", too_large: "The command is too long.", input: "Type a command (at most 500 characters).",
      clarification_invalid: "Please answer the question shown.", stale_plan: "The command is no longer valid. Run it again.", module_unavailable: "That page is not available.",
      no_effect: "Nothing would change.", no_match: "No transactions match.", too_many: "Too many transactions match. Narrow it down.", category_exists: "That category already exists.",
      transfer_cross_currency: "Transfers between accounts in different currencies need the full transfer form.", imported_entry_fields: "Imported entries keep the bank's amount and date.",
      budget_invalid: "That budget can't be saved.", network: "Couldn't reach BillieWeather. Check your connection and try again.", unauthenticated: "Your session ended. Sign in again.",
    },
    generic: "The command could not be completed ({code}).",
  },
};

type Widen<T> = T extends string ? string : { [K in keyof T]: Widen<T[K]> };
export type PanelMessages = Widen<typeof panelEn>;

export const panelZhCN: PanelMessages = {
  inputLabel: "命令或问题", placeholder: "输入问题或操作命令…", execute: "执行", close: "关闭", running: "正在执行你的命令…",
  stages: { received: "已收到", understanding: "正在识别", understood: "已识别：{intent}", checking: "正在核对细节", waiting: "等待你的回答", awaitingConfirmation: "等待你确认", running: "正在查询", executing: "正在保存", saved: "已保存", completed: "完成" },
  routes: { system1_client: "本机识别", system1_server: "BillieWeather 规则", system2: "BillieWeather AI" },
  intents: {
    "transaction.create": "新增记录", "transaction.batch_create": "多笔记录", "transaction.query": "查找交易", "transaction.recategorize": "修改分类", "transaction.update": "修改交易",
    "transaction.delete": "删除交易", "transaction.exclude": "不计入统计", "transaction.include": "重新计入统计", "transfer.create": "内部转账", "account.query": "账户", "balance.query": "余额",
    "net_worth.query": "净资产", "fixed_asset.query": "固定资产", "spending.query": "支出", "income.query": "收入", "budget.query": "预算", "budget.create": "新建预算", "budget.update": "修改预算",
    "forecast.run": "现金流预测", "navigation.open": "打开页面", "category.query": "类别", "category.create": "新建类别", "category.rename": "重命名类别", "account.create": "新建账户",
    "account.update_balance": "更新余额", "account.rename": "重命名账户", "account.archive": "归档账户", "recurring.query": "周期账单",
  },
  types: { expense: "支出", income: "收入" },
  card: {
    currentBudget: "当前预算", previousMonthSpending: "上月支出",
    account: "账户", category: "类别", date: "日期", amount: "金额", assumedAccount: "使用了你唯一的账户。", count: "{count} 笔交易", entries: "{count} 笔记录", total: "合计",
    internal: "内部记录——不会实际转移资金。", allTime: "全部时间", incomplete: "不完整：有 {count} 项无法估值。", knownSoFar: "已知部分：{amount}", details: "查看详情", open: "打开",
    destructive: "此操作会删除数据。", before: "之前", after: "之后", none: "—", changes: "{count} 处更改", unknown: "未知", saved: "已保存", spent: "已用 {spent} / {amount}",
  },
  metrics: {
    spending: "支出", income: "收入", account_balance: "余额", available_funds: "可用资金", net_worth: "净资产", transactions: "交易", accounts: "账户", fixed_assets: "固定资产",
    budgets: "预算", categories: "类别", recurring: "周期账单", assets: "资产", liabilities: "负债", current_value: "当前价值", equity: "权益",
  },
  forecast: { title: "现金流预测 · {days} 天", current: "当前", projected: "预计", lowest: "最低", shortfallYes: "预计在 {date} 降到零以下。", shortfallNo: "未来 {days} 天内预计不会出现短缺。", shortfallUnknown: "当前余额未知，无法判断是否短缺。" },
  fields: {
    account: "账户", from_account: "转出账户", to_account: "转入账户", category: "类别", new_category: "新类别", amount: "金额", new_amount: "新金额", date: "日期", new_date: "新日期",
    transaction_id: "交易", currency: "币种", budget_period: "预算周期", period: "日期范围", items: "记录", note: "备注", query: "商户或描述", name: "名称", page: "页面", balance: "余额",
    from: "类别", to: "新名称", deleted: "已删除", created: "已创建", booked_on: "日期", update: "修改", create: "新建", excluded: "不计入", days: "天数",
  },
  clarify: {
    title: "还需要一个信息", continue: "继续", rephrase: "请补充一些细节后重新输入命令。",
    codes: {
      account_missing: "这笔用的是哪个账户？", account_incompatible: "这个账户不能用于这笔记录，请选择其他账户。", account_ambiguous: "有多个账户匹配，是哪一个？", currency_mismatch: "该账户币种不同，请选择一个 {value} 账户。", category_unknown: "是哪个类别？",
      transaction_not_found: "没有找到匹配的交易。请选择一笔或换个说法。", transaction_ambiguous: "有多笔交易匹配，是哪一笔？", budget_not_found: "还没有这个预算。你指的是哪一个？",
      missing: "请补充{field}。", amount_invalid: "无法使用该金额，请重新输入。", amount_zero: "金额不能为零。", amount_precision: "最多保留两位小数。", amount_too_large: "金额过大。",
      date_invalid: "无法识别该日期，请使用 YYYY-MM-DD。", date_out_of_range: "该日期太远了。", period_invalid: "无法识别这些日期。", value_invalid: "无法使用该值。", same_account: "请选择两个不同的账户。",
      nothing_to_change: "要修改什么？", text_too_long: "内容太长。", items_invalid: "无法识别这些记录。", generic: "请检查{field}。",
    },
  },
  intelligence: {"answer": "回答", "accounts": "将创建的账户", "include": "包含", "cardOn": "使用此额度的卡", "unknown": "未知", "derived": "自动计算：总额度 − 可用额度。不等于欠款。", "keptUnknown": "未提供，保持未知：{fields}", "settles": "{mode}结算为 {currency}", "partly": "部分", "fully": "全部", "needsLine": "卡会随其信用额度账户一起保存。", "createOrQuery": "你想添加这些账户，还是查看已有账户？请说“添加……”或直接提问。", "newConversation": "新对话", "conversationReset": "已开始新对话，之前的回答不再沿用。", "questions": {"budget_basis_incomplete": "这个合计不完整（部分外币金额没有汇率），不能作为预算依据。请直接说出预算金额。", "budget_basis_currency": "这个金额的币种与预算的记账币种不同。请用记账币种说出预算金额。", "budget_basis_filtered": "这个金额只包含部分商户，不是整个类别。预算要设在哪个类别、金额多少？", "budget_basis_period": "这个金额的期间与预算（每月或每年）不一致。请直接说出金额，或先问一个月的支出。"}, "fields": {"name": "名称", "institution": "机构", "account_type": "类型", "currency": "币种", "balance": "余额", "credit_limit": "总额度", "available_credit": "可用额度", "utilized_credit": "已用额度", "outstanding_balance": "实际欠款", "label": "卡", "last4": "卡号后四位"}, "facts": {"installment_principal": "分期本金", "interest_rate": "利率", "repayment_schedule": "还款计划", "statement_balance": "账单金额", "card_number": "卡号", "outstanding_balance": "实际欠款", "balance": "余额", "last4": "卡号后四位", "credit_limit": "总额度"}},
  confirm: { title: "确认后执行", confirm: "确认", cancel: "取消", acknowledge: "我了解此操作会删除数据。", high: "这是高风险操作。", undoUnavailable: "此操作执行后无法撤销。", stale: "预览后数据已变化，请重新核对。", saving: "正在保存…" },
  done: { askBillie: "在 Ask Billie 中继续", saved: "已保存。", undo: "撤销", undone: "已撤销。", cancelled: "已取消，未做任何更改。", answered: "完成。" },
  failed: {
    title: "未能完成", committedYes: "更改已保存。", committedNo: "没有做任何更改。", committedUnknown: "无法确定更改是否已保存。请先查看页面再重试。", retry: "重试", settings: "打开隐私设置",
    codes: {
      unsupported: "暂时无法执行。请换个说法，或直接使用页面。", unsupported_command: "该命令不可用。", ai_not_allowed: "你的账户已关闭 BillieWeather AI，只有本机能识别的简单命令可用。可在隐私设置中开启。",
      ai_unavailable: "BillieWeather AI 暂时不可用，简单命令仍可使用。", ai_failed: "BillieWeather AI 暂时无法回答，请重试。", ai_invalid_result: "无法可靠地理解该命令，请换个说法。",
      sensitive_content: "内容看起来像卡号或账号，因此没有发送。请删除后重试。", confirmation_expired: "确认已过期，请重新执行命令。", confirmation_invalid: "该确认已失效，请重新执行命令。",
      acknowledgement_required: "请先勾选确认项。", undo_conflict: "之后又有更改，因此没有撤销。", undo_expired: "已超过可撤销的时间。", undo_unavailable: "没有可撤销的操作。",
      not_found: "该命令已不存在。", rate_limited: "命令太频繁，请稍后再试。", execution_error: "无法保存更改。", malformed: "无法读取请求。", too_large: "命令太长。", input: "请输入命令（最多 500 个字符）。",
      clarification_invalid: "请回答显示的问题。", stale_plan: "该命令已失效，请重新执行。", module_unavailable: "该页面不可用。", no_effect: "不会有任何变化。", no_match: "没有匹配的交易。",
      too_many: "匹配的交易太多，请缩小范围。", category_exists: "该类别已存在。", transfer_cross_currency: "不同币种账户之间的转账请使用完整的转账表单。", imported_entry_fields: "导入的记录保留银行的金额和日期。",
      budget_invalid: "无法保存该预算。", network: "无法连接 BillieWeather，请检查网络后重试。", unauthenticated: "登录已过期，请重新登录。",
    },
    generic: "无法完成该命令（{code}）。",
  },
};

export const panelZhTW: PanelMessages = {
  inputLabel: "指令或問題", placeholder: "輸入問題或操作指令…", execute: "執行", close: "關閉", running: "正在執行你的指令…",
  stages: { received: "已收到", understanding: "正在辨識", understood: "已辨識：{intent}", checking: "正在核對細節", waiting: "等待你的回答", awaitingConfirmation: "等待你確認", running: "正在查詢", executing: "正在儲存", saved: "已儲存", completed: "完成" },
  routes: { system1_client: "本機辨識", system1_server: "BillieWeather 規則", system2: "BillieWeather AI" },
  intents: {
    "transaction.create": "新增紀錄", "transaction.batch_create": "多筆紀錄", "transaction.query": "尋找交易", "transaction.recategorize": "修改分類", "transaction.update": "修改交易",
    "transaction.delete": "刪除交易", "transaction.exclude": "不計入統計", "transaction.include": "重新計入統計", "transfer.create": "內部轉帳", "account.query": "帳戶", "balance.query": "餘額",
    "net_worth.query": "淨資產", "fixed_asset.query": "固定資產", "spending.query": "支出", "income.query": "收入", "budget.query": "預算", "budget.create": "新建預算", "budget.update": "修改預算",
    "forecast.run": "現金流預測", "navigation.open": "開啟頁面", "category.query": "類別", "category.create": "新建類別", "category.rename": "重新命名類別", "account.create": "新建帳戶",
    "account.update_balance": "更新餘額", "account.rename": "重新命名帳戶", "account.archive": "封存帳戶", "recurring.query": "週期帳單",
  },
  types: { expense: "支出", income: "收入" },
  card: {
    currentBudget: "目前預算", previousMonthSpending: "上月支出",
    account: "帳戶", category: "類別", date: "日期", amount: "金額", assumedAccount: "使用了你唯一的帳戶。", count: "{count} 筆交易", entries: "{count} 筆紀錄", total: "合計",
    internal: "內部紀錄——不會實際轉移資金。", allTime: "全部時間", incomplete: "不完整：有 {count} 項無法估值。", knownSoFar: "已知部分：{amount}", details: "查看詳情", open: "開啟",
    destructive: "此操作會刪除資料。", before: "之前", after: "之後", none: "—", changes: "{count} 處變更", unknown: "未知", saved: "已儲存", spent: "已用 {spent} / {amount}",
  },
  metrics: {
    spending: "支出", income: "收入", account_balance: "餘額", available_funds: "可用資金", net_worth: "淨資產", transactions: "交易", accounts: "帳戶", fixed_assets: "固定資產",
    budgets: "預算", categories: "類別", recurring: "週期帳單", assets: "資產", liabilities: "負債", current_value: "目前價值", equity: "權益",
  },
  forecast: { title: "現金流預測 · {days} 天", current: "目前", projected: "預計", lowest: "最低", shortfallYes: "預計在 {date} 降到零以下。", shortfallNo: "未來 {days} 天內預計不會出現短缺。", shortfallUnknown: "目前餘額未知，無法判斷是否短缺。" },
  fields: {
    account: "帳戶", from_account: "轉出帳戶", to_account: "轉入帳戶", category: "類別", new_category: "新類別", amount: "金額", new_amount: "新金額", date: "日期", new_date: "新日期",
    transaction_id: "交易", currency: "幣別", budget_period: "預算週期", period: "日期範圍", items: "紀錄", note: "備註", query: "商家或描述", name: "名稱", page: "頁面", balance: "餘額",
    from: "類別", to: "新名稱", deleted: "已刪除", created: "已建立", booked_on: "日期", update: "修改", create: "新建", excluded: "不計入", days: "天數",
  },
  clarify: {
    title: "還需要一項資訊", continue: "繼續", rephrase: "請補充一些細節後重新輸入指令。",
    codes: {
      account_missing: "這筆用的是哪個帳戶？", account_incompatible: "這個帳戶不能用於這筆紀錄，請選擇其他帳戶。", account_ambiguous: "有多個帳戶符合，是哪一個？", currency_mismatch: "該帳戶幣別不同，請選擇一個 {value} 帳戶。", category_unknown: "是哪個類別？",
      transaction_not_found: "找不到符合的交易。請選擇一筆或換個說法。", transaction_ambiguous: "有多筆交易符合，是哪一筆？", budget_not_found: "還沒有這個預算。你指的是哪一個？",
      missing: "請補充{field}。", amount_invalid: "無法使用該金額，請重新輸入。", amount_zero: "金額不能為零。", amount_precision: "最多保留兩位小數。", amount_too_large: "金額過大。",
      date_invalid: "無法辨識該日期，請使用 YYYY-MM-DD。", date_out_of_range: "該日期太遠了。", period_invalid: "無法辨識這些日期。", value_invalid: "無法使用該值。", same_account: "請選擇兩個不同的帳戶。",
      nothing_to_change: "要修改什麼？", text_too_long: "內容太長。", items_invalid: "無法辨識這些紀錄。", generic: "請檢查{field}。",
    },
  },
  intelligence: {"answer": "回答", "accounts": "將建立的帳戶", "include": "包含", "cardOn": "使用此額度的卡", "unknown": "未知", "derived": "自動計算：總額度 − 可用額度。不等於欠款。", "keptUnknown": "未提供，保持未知：{fields}", "settles": "{mode}結算為 {currency}", "partly": "部分", "fully": "全部", "needsLine": "卡會與其信用額度帳戶一起儲存。", "createOrQuery": "你想新增這些帳戶，還是查看已有帳戶？請說「新增……」或直接提問。", "newConversation": "新對話", "conversationReset": "已開始新對話，先前的回答不再沿用。", "questions": {"budget_basis_incomplete": "這個合計不完整（部分外幣金額沒有匯率），不能作為預算依據。請直接說出預算金額。", "budget_basis_currency": "這個金額的幣別與預算的記帳幣別不同。請用記帳幣別說出預算金額。", "budget_basis_filtered": "這個金額只包含部分商家，不是整個類別。預算要設在哪個類別、金額多少？", "budget_basis_period": "這個金額的期間與預算（每月或每年）不一致。請直接說出金額，或先問一個月的支出。"}, "fields": {"name": "名稱", "institution": "機構", "account_type": "類型", "currency": "幣別", "balance": "餘額", "credit_limit": "總額度", "available_credit": "可用額度", "utilized_credit": "已用額度", "outstanding_balance": "實際欠款", "label": "卡", "last4": "卡號末四碼"}, "facts": {"installment_principal": "分期本金", "interest_rate": "利率", "repayment_schedule": "還款計畫", "statement_balance": "帳單金額", "card_number": "卡號", "outstanding_balance": "實際欠款", "balance": "餘額", "last4": "卡號末四碼", "credit_limit": "總額度"}},
  confirm: { title: "確認後執行", confirm: "確認", cancel: "取消", acknowledge: "我了解此操作會刪除資料。", high: "這是高風險操作。", undoUnavailable: "此操作執行後無法復原。", stale: "預覽後資料已變更，請重新核對。", saving: "正在儲存…" },
  done: { askBillie: "在 Ask Billie 中繼續", saved: "已儲存。", undo: "復原", undone: "已復原。", cancelled: "已取消，未做任何變更。", answered: "完成。" },
  failed: {
    title: "未能完成", committedYes: "變更已儲存。", committedNo: "沒有做任何變更。", committedUnknown: "無法確定變更是否已儲存。請先查看頁面再重試。", retry: "重試", settings: "開啟隱私設定",
    codes: {
      unsupported: "暫時無法執行。請換個說法，或直接使用頁面。", unsupported_command: "該指令無法使用。", ai_not_allowed: "你的帳戶已關閉 BillieWeather AI，只有本機能辨識的簡單指令可用。可在隱私設定中開啟。",
      ai_unavailable: "BillieWeather AI 暫時無法使用，簡單指令仍可使用。", ai_failed: "BillieWeather AI 暫時無法回答，請重試。", ai_invalid_result: "無法可靠地理解該指令，請換個說法。",
      sensitive_content: "內容看起來像卡號或帳號，因此沒有傳送。請刪除後重試。", confirmation_expired: "確認已過期，請重新執行指令。", confirmation_invalid: "該確認已失效，請重新執行指令。",
      acknowledgement_required: "請先勾選確認項。", undo_conflict: "之後又有變更，因此沒有復原。", undo_expired: "已超過可復原的時間。", undo_unavailable: "沒有可復原的操作。",
      not_found: "該指令已不存在。", rate_limited: "指令太頻繁，請稍後再試。", execution_error: "無法儲存變更。", malformed: "無法讀取請求。", too_large: "指令太長。", input: "請輸入指令（最多 500 個字元）。",
      clarification_invalid: "請回答顯示的問題。", stale_plan: "該指令已失效，請重新執行。", module_unavailable: "該頁面無法使用。", no_effect: "不會有任何變化。", no_match: "沒有符合的交易。",
      too_many: "符合的交易太多，請縮小範圍。", category_exists: "該類別已存在。", transfer_cross_currency: "不同幣別帳戶之間的轉帳請使用完整的轉帳表單。", imported_entry_fields: "匯入的紀錄保留銀行的金額和日期。",
      budget_invalid: "無法儲存該預算。", network: "無法連線至 BillieWeather，請檢查網路後重試。", unauthenticated: "登入已過期，請重新登入。",
    },
    generic: "無法完成該指令（{code}）。",
  },
};

export const panelJa: PanelMessages = {
  inputLabel: "コマンドまたは質問", placeholder: "質問やコマンドを入力…", execute: "実行", close: "閉じる", running: "コマンドを実行しています…",
  stages: { received: "受け付けました", understanding: "内容を解析中", understood: "解析結果：{intent}", checking: "詳細を確認中", waiting: "回答を待っています", awaitingConfirmation: "承認を待っています", running: "照会しています", executing: "保存中", saved: "保存しました", completed: "完了" },
  routes: { system1_client: "この端末で解析", system1_server: "BillieWeather のルール", system2: "BillieWeather AI" },
  intents: {
    "transaction.create": "新しい記録", "transaction.batch_create": "複数の記録", "transaction.query": "取引を検索", "transaction.recategorize": "カテゴリーを変更", "transaction.update": "取引を編集",
    "transaction.delete": "取引を削除", "transaction.exclude": "集計から除外", "transaction.include": "集計に戻す", "transfer.create": "口座間振替", "account.query": "口座", "balance.query": "残高",
    "net_worth.query": "純資産", "fixed_asset.query": "固定資産", "spending.query": "支出", "income.query": "収入", "budget.query": "予算", "budget.create": "予算を作成", "budget.update": "予算を変更",
    "forecast.run": "キャッシュフロー予測", "navigation.open": "ページを開く", "category.query": "カテゴリー", "category.create": "カテゴリーを作成", "category.rename": "カテゴリー名を変更", "account.create": "口座を作成",
    "account.update_balance": "残高を更新", "account.rename": "口座名を変更", "account.archive": "口座をアーカイブ", "recurring.query": "定期的な請求",
  },
  types: { expense: "支出", income: "収入" },
  card: {
    currentBudget: "現在の予算", previousMonthSpending: "先月の支出",
    account: "口座", category: "カテゴリー", date: "日付", amount: "金額", assumedAccount: "唯一の口座を使用しました。", count: "{count} 件の取引", entries: "{count} 件の記録", total: "合計",
    internal: "内部記録です。実際にお金は移動しません。", allTime: "全期間", incomplete: "不完全：{count} 件を評価できませんでした。", knownSoFar: "判明分：{amount}", details: "詳細を見る", open: "開く",
    destructive: "この操作はデータを削除します。", before: "変更前", after: "変更後", none: "—", changes: "{count} 件の変更", unknown: "不明", saved: "保存済み", spent: "{amount} のうち {spent} を使用",
  },
  metrics: {
    spending: "支出", income: "収入", account_balance: "残高", available_funds: "利用可能資金", net_worth: "純資産", transactions: "取引", accounts: "口座", fixed_assets: "固定資産",
    budgets: "予算", categories: "カテゴリー", recurring: "定期的な請求", assets: "資産", liabilities: "負債", current_value: "現在価値", equity: "純資産額",
  },
  forecast: { title: "キャッシュフロー予測 · {days} 日", current: "現在", projected: "予測", lowest: "最低", shortfallYes: "{date} にマイナスになる見込みです。", shortfallNo: "今後 {days} 日間に不足は見込まれません。", shortfallUnknown: "現在の残高が不明なため、不足を判断できません。" },
  fields: {
    account: "口座", from_account: "振替元口座", to_account: "振替先口座", category: "カテゴリー", new_category: "新しいカテゴリー", amount: "金額", new_amount: "新しい金額", date: "日付", new_date: "新しい日付",
    transaction_id: "取引", currency: "通貨", budget_period: "予算期間", period: "期間", items: "記録", note: "メモ", query: "店舗名または説明", name: "名前", page: "ページ", balance: "残高",
    from: "カテゴリー", to: "新しい名前", deleted: "削除", created: "作成", booked_on: "日付", update: "変更", create: "新規", excluded: "除外", days: "日数",
  },
  clarify: {
    title: "もう少し教えてください", continue: "続ける", rephrase: "もう少し詳しくコマンドを入力し直してください。",
    codes: {
      account_missing: "どの口座でしたか？", account_incompatible: "この口座はこの記録には使えません。別の口座を選んでください。", account_ambiguous: "複数の口座が該当します。どれですか？", currency_mismatch: "その口座は通貨が異なります。{value} の口座を選んでください。", category_unknown: "どのカテゴリーですか？",
      transaction_not_found: "該当する取引が見つかりません。選択するか言い換えてください。", transaction_ambiguous: "複数の取引が該当します。どれですか？", budget_not_found: "その予算はまだありません。どれのことですか？",
      missing: "{field}を追加してください。", amount_invalid: "その金額は使えません。もう一度入力してください。", amount_zero: "金額は 0 にできません。", amount_precision: "小数点以下は 2 桁までです。", amount_too_large: "金額が大きすぎます。",
      date_invalid: "日付を読み取れません。YYYY-MM-DD で入力してください。", date_out_of_range: "日付が離れすぎています。", period_invalid: "期間を読み取れません。", value_invalid: "その値は使えません。", same_account: "異なる 2 つの口座を選んでください。",
      nothing_to_change: "何を変更しますか？", text_too_long: "長すぎます。", items_invalid: "記録を読み取れません。", generic: "{field}を確認してください。",
    },
  },
  intelligence: {"answer": "回答", "accounts": "作成する口座", "include": "含める", "cardOn": "この枠を使うカード", "unknown": "不明", "derived": "自動計算：限度額 − 利用可能額。未払い額ではありません。", "keptUnknown": "未入力のため不明のまま：{fields}", "settles": "{currency} で{mode}決済", "partly": "一部", "fully": "全額", "needsLine": "カードはクレジット枠と一緒に保存されます。", "createOrQuery": "これらの口座を追加しますか？それとも既存の口座を確認しますか？「追加…」と入力するか、質問してください。", "newConversation": "新しい会話", "conversationReset": "新しい会話を始めました。以前の回答は使われません。", "questions": {"budget_basis_incomplete": "この合計は不完全です（為替レートのない外貨金額があります）。予算の基準にはできません。金額を指定してください。", "budget_basis_currency": "この金額は予算の帳簿通貨と異なる通貨です。帳簿通貨で予算額を指定してください。", "budget_basis_filtered": "この金額は一部の加盟店のみで、カテゴリ全体ではありません。どのカテゴリにいくらの予算を設定しますか？", "budget_basis_period": "この金額の期間は予算（毎月または毎年）と一致しません。金額を指定するか、先に1か月の支出を確認してください。"}, "fields": {"name": "名前", "institution": "金融機関", "account_type": "種類", "currency": "通貨", "balance": "残高", "credit_limit": "利用限度額", "available_credit": "利用可能額", "utilized_credit": "利用中の枠", "outstanding_balance": "未払い額", "label": "カード", "last4": "下4桁"}, "facts": {"installment_principal": "分割元本", "interest_rate": "金利", "repayment_schedule": "返済計画", "statement_balance": "請求額", "card_number": "カード番号", "outstanding_balance": "未払い額", "balance": "残高", "last4": "下4桁", "credit_limit": "限度額"}},
  confirm: { title: "確認して実行", confirm: "承認", cancel: "キャンセル", acknowledge: "この操作でデータが削除されることを理解しました。", high: "リスクの高い変更です。", undoUnavailable: "この操作は後から取り消せません。", stale: "プレビュー後にデータが変わりました。もう一度確認してください。", saving: "保存中…" },
  done: { askBillie: "Ask Billie で続ける", saved: "保存しました。", undo: "取り消す", undone: "取り消しました。", cancelled: "キャンセルしました。何も変更されていません。", answered: "完了しました。" },
  failed: {
    title: "完了できませんでした", committedYes: "変更は保存されました。", committedNo: "変更はありません。", committedUnknown: "変更が保存されたか不明です。再試行の前にページを確認してください。", retry: "再試行", settings: "プライバシー設定を開く",
    codes: {
      unsupported: "まだ対応していません。言い換えるか、ページを直接使ってください。", unsupported_command: "そのコマンドは利用できません。", ai_not_allowed: "アカウントで BillieWeather AI がオフのため、この端末で解析できる簡単なコマンドのみ使えます。プライバシー設定でオンにできます。",
      ai_unavailable: "BillieWeather AI は現在利用できません。簡単なコマンドは引き続き使えます。", ai_failed: "BillieWeather AI が応答できませんでした。もう一度お試しください。", ai_invalid_result: "コマンドを確実に解析できませんでした。言い換えてください。",
      sensitive_content: "カード番号や口座番号のようなので送信しませんでした。削除してからもう一度お試しください。", confirmation_expired: "承認の有効期限が切れました。もう一度実行してください。", confirmation_invalid: "この承認は無効です。もう一度実行してください。",
      acknowledgement_required: "先に確認項目にチェックしてください。", undo_conflict: "その後に変更があったため、取り消しませんでした。", undo_expired: "取り消せる時間を過ぎました。", undo_unavailable: "取り消せる操作はありません。",
      not_found: "そのコマンドはもう存在しません。", rate_limited: "コマンドが多すぎます。少し待ってから再試行してください。", execution_error: "変更を保存できませんでした。", malformed: "リクエストを読み取れません。", too_large: "コマンドが長すぎます。", input: "コマンドを入力してください（500 文字以内）。",
      clarification_invalid: "表示された質問に答えてください。", stale_plan: "このコマンドは無効になりました。もう一度実行してください。", module_unavailable: "そのページは利用できません。", no_effect: "変更されるものはありません。", no_match: "該当する取引はありません。",
      too_many: "該当する取引が多すぎます。条件を絞ってください。", category_exists: "そのカテゴリーは既にあります。", transfer_cross_currency: "通貨の異なる口座間の振替は、通常の振替フォームを使ってください。", imported_entry_fields: "取り込んだ記録は銀行の金額と日付を保持します。",
      budget_invalid: "その予算は保存できません。", network: "BillieWeather に接続できません。接続を確認して再試行してください。", unauthenticated: "セッションが終了しました。もう一度サインインしてください。",
    },
    generic: "コマンドを完了できませんでした（{code}）。",
  },
};

export const panelKo: PanelMessages = {
  inputLabel: "명령 또는 질문", placeholder: "질문이나 명령을 입력하세요…", execute: "실행", close: "닫기", running: "명령을 실행하는 중…",
  stages: { received: "받음", understanding: "요청 해석 중", understood: "해석 결과: {intent}", checking: "세부 정보 확인 중", waiting: "답변을 기다리는 중", awaitingConfirmation: "확인을 기다리는 중", running: "조회 중", executing: "저장 중", saved: "저장됨", completed: "완료" },
  routes: { system1_client: "이 기기에서 해석", system1_server: "BillieWeather 규칙", system2: "BillieWeather AI" },
  intents: {
    "transaction.create": "새 기록", "transaction.batch_create": "여러 기록", "transaction.query": "거래 찾기", "transaction.recategorize": "카테고리 변경", "transaction.update": "거래 수정",
    "transaction.delete": "거래 삭제", "transaction.exclude": "합계에서 제외", "transaction.include": "합계에 다시 포함", "transfer.create": "계좌 간 이체", "account.query": "계좌", "balance.query": "잔액",
    "net_worth.query": "순자산", "fixed_asset.query": "고정 자산", "spending.query": "지출", "income.query": "수입", "budget.query": "예산", "budget.create": "새 예산", "budget.update": "예산 변경",
    "forecast.run": "현금 흐름 예측", "navigation.open": "페이지 열기", "category.query": "카테고리", "category.create": "새 카테고리", "category.rename": "카테고리 이름 변경", "account.create": "새 계좌",
    "account.update_balance": "잔액 업데이트", "account.rename": "계좌 이름 변경", "account.archive": "계좌 보관", "recurring.query": "정기 청구",
  },
  types: { expense: "지출", income: "수입" },
  card: {
    currentBudget: "현재 예산", previousMonthSpending: "지난달 지출",
    account: "계좌", category: "카테고리", date: "날짜", amount: "금액", assumedAccount: "유일한 계좌를 사용했습니다.", count: "거래 {count}건", entries: "기록 {count}건", total: "합계",
    internal: "내부 기록입니다. 실제로 돈이 이동하지 않습니다.", allTime: "전체 기간", incomplete: "불완전: {count}개 항목을 평가할 수 없습니다.", knownSoFar: "확인된 금액: {amount}", details: "자세히 보기", open: "열기",
    destructive: "이 작업은 데이터를 삭제합니다.", before: "이전", after: "이후", none: "—", changes: "변경 {count}건", unknown: "알 수 없음", saved: "저장됨", spent: "{amount} 중 {spent} 사용",
  },
  metrics: {
    spending: "지출", income: "수입", account_balance: "잔액", available_funds: "가용 자금", net_worth: "순자산", transactions: "거래", accounts: "계좌", fixed_assets: "고정 자산",
    budgets: "예산", categories: "카테고리", recurring: "정기 청구", assets: "자산", liabilities: "부채", current_value: "현재 가치", equity: "지분",
  },
  forecast: { title: "현금 흐름 예측 · {days}일", current: "현재", projected: "예상", lowest: "최저", shortfallYes: "{date}에 0 아래로 내려갈 것으로 예상됩니다.", shortfallNo: "향후 {days}일 동안 부족이 예상되지 않습니다.", shortfallUnknown: "현재 잔액을 알 수 없어 부족 여부를 확인할 수 없습니다." },
  fields: {
    account: "계좌", from_account: "출금 계좌", to_account: "입금 계좌", category: "카테고리", new_category: "새 카테고리", amount: "금액", new_amount: "새 금액", date: "날짜", new_date: "새 날짜",
    transaction_id: "거래", currency: "통화", budget_period: "예산 기간", period: "기간", items: "기록", note: "메모", query: "가맹점 또는 설명", name: "이름", page: "페이지", balance: "잔액",
    from: "카테고리", to: "새 이름", deleted: "삭제됨", created: "생성됨", booked_on: "날짜", update: "변경", create: "새로 만들기", excluded: "제외", days: "일수",
  },
  clarify: {
    title: "한 가지만 더 알려 주세요", continue: "계속", rephrase: "조금 더 자세히 명령을 다시 입력해 주세요.",
    codes: {
      account_missing: "어느 계좌였나요?", account_incompatible: "이 계좌는 이 기록에 사용할 수 없습니다. 다른 계좌를 선택하세요.", account_ambiguous: "여러 계좌가 일치합니다. 어느 계좌인가요?", currency_mismatch: "그 계좌는 통화가 다릅니다. {value} 계좌를 선택하세요.", category_unknown: "어느 카테고리인가요?",
      transaction_not_found: "일치하는 거래가 없습니다. 하나를 선택하거나 다르게 표현해 주세요.", transaction_ambiguous: "여러 거래가 일치합니다. 어느 거래인가요?", budget_not_found: "그런 예산이 아직 없습니다. 어느 예산을 말씀하시나요?",
      missing: "{field}을(를) 추가해 주세요.", amount_invalid: "그 금액은 사용할 수 없습니다. 다시 입력하세요.", amount_zero: "금액은 0일 수 없습니다.", amount_precision: "소수점은 두 자리까지 사용하세요.", amount_too_large: "금액이 너무 큽니다.",
      date_invalid: "날짜를 읽을 수 없습니다. YYYY-MM-DD 형식을 사용하세요.", date_out_of_range: "날짜가 너무 멉니다.", period_invalid: "기간을 읽을 수 없습니다.", value_invalid: "그 값은 사용할 수 없습니다.", same_account: "서로 다른 두 계좌를 선택하세요.",
      nothing_to_change: "무엇을 변경할까요?", text_too_long: "너무 깁니다.", items_invalid: "기록을 읽을 수 없습니다.", generic: "{field}을(를) 확인해 주세요.",
    },
  },
  intelligence: {"answer": "답변", "accounts": "만들 계좌", "include": "포함", "cardOn": "이 한도를 쓰는 카드", "unknown": "알 수 없음", "derived": "자동 계산: 총 한도 − 사용 가능 한도. 미결제 금액이 아닙니다.", "keptUnknown": "입력되지 않아 알 수 없음: {fields}", "settles": "{currency}(으)로 {mode} 결제", "partly": "일부", "fully": "전액", "needsLine": "카드는 신용 한도 계좌와 함께 저장됩니다.", "createOrQuery": "이 계좌를 추가할까요, 아니면 기존 계좌를 볼까요? “추가 …”라고 하거나 질문해 주세요.", "newConversation": "새 대화", "conversationReset": "새 대화를 시작했습니다. 이전 답변은 더 이상 사용되지 않습니다.", "questions": {"budget_basis_incomplete": "이 합계는 불완전합니다(환율이 없는 외화 금액이 있음). 예산 기준으로 쓸 수 없습니다. 금액을 말씀해 주세요.", "budget_basis_currency": "이 금액은 예산의 장부 통화와 다른 통화입니다. 장부 통화로 예산 금액을 말씀해 주세요.", "budget_basis_filtered": "이 금액은 일부 가맹점만 포함하며 카테고리 전체가 아닙니다. 어느 카테고리에 얼마의 예산을 설정할까요?", "budget_basis_period": "이 금액의 기간이 예산(매월 또는 매년)과 다릅니다. 금액을 말씀하시거나 먼저 한 달 지출을 물어보세요."}, "fields": {"name": "이름", "institution": "기관", "account_type": "유형", "currency": "통화", "balance": "잔액", "credit_limit": "총 한도", "available_credit": "사용 가능 한도", "utilized_credit": "사용 중인 한도", "outstanding_balance": "미결제 금액", "label": "카드", "last4": "끝 네 자리"}, "facts": {"installment_principal": "할부 원금", "interest_rate": "이자율", "repayment_schedule": "상환 일정", "statement_balance": "청구 금액", "card_number": "카드 번호", "outstanding_balance": "미결제 금액", "balance": "잔액", "last4": "끝 네 자리", "credit_limit": "총 한도"}},
  confirm: { title: "확인 후 실행", confirm: "확인", cancel: "취소", acknowledge: "이 작업이 데이터를 삭제한다는 것을 이해합니다.", high: "위험도가 높은 변경입니다.", undoUnavailable: "이 작업은 나중에 실행 취소할 수 없습니다.", stale: "미리 보기 이후 데이터가 바뀌었습니다. 다시 확인하세요.", saving: "저장 중…" },
  done: { askBillie: "Ask Billie에서 계속하기", saved: "저장했습니다.", undo: "실행 취소", undone: "실행 취소했습니다.", cancelled: "취소했습니다. 변경된 내용이 없습니다.", answered: "완료했습니다." },
  failed: {
    title: "완료하지 못했습니다", committedYes: "변경 사항이 저장되었습니다.", committedNo: "변경된 내용이 없습니다.", committedUnknown: "변경 사항이 저장되었는지 알 수 없습니다. 다시 시도하기 전에 페이지를 확인하세요.", retry: "다시 시도", settings: "개인정보 설정 열기",
    codes: {
      unsupported: "아직 할 수 없는 작업입니다. 다르게 표현하거나 페이지를 직접 사용하세요.", unsupported_command: "그 명령은 사용할 수 없습니다.", ai_not_allowed: "계정에서 BillieWeather AI가 꺼져 있어 이 기기에서 해석할 수 있는 간단한 명령만 사용할 수 있습니다. 개인정보 설정에서 켤 수 있습니다.",
      ai_unavailable: "지금은 BillieWeather AI를 사용할 수 없습니다. 간단한 명령은 계속 사용할 수 있습니다.", ai_failed: "BillieWeather AI가 지금 응답하지 못했습니다. 다시 시도하세요.", ai_invalid_result: "명령을 확실하게 해석하지 못했습니다. 다르게 표현해 주세요.",
      sensitive_content: "카드 번호나 계좌 번호로 보여 전송하지 않았습니다. 삭제한 후 다시 시도하세요.", confirmation_expired: "확인이 만료되었습니다. 명령을 다시 실행하세요.", confirmation_invalid: "이 확인은 더 이상 유효하지 않습니다. 명령을 다시 실행하세요.",
      acknowledgement_required: "먼저 확인 항목에 체크하세요.", undo_conflict: "그 이후 다시 변경되어 실행 취소하지 않았습니다.", undo_expired: "실행 취소할 수 있는 시간이 지났습니다.", undo_unavailable: "실행 취소할 작업이 없습니다.",
      not_found: "그 명령은 더 이상 없습니다.", rate_limited: "명령이 너무 많습니다. 잠시 후 다시 시도하세요.", execution_error: "변경 사항을 저장할 수 없습니다.", malformed: "요청을 읽을 수 없습니다.", too_large: "명령이 너무 깁니다.", input: "명령을 입력하세요(최대 500자).",
      clarification_invalid: "표시된 질문에 답해 주세요.", stale_plan: "명령이 더 이상 유효하지 않습니다. 다시 실행하세요.", module_unavailable: "그 페이지는 사용할 수 없습니다.", no_effect: "변경될 내용이 없습니다.", no_match: "일치하는 거래가 없습니다.",
      too_many: "일치하는 거래가 너무 많습니다. 범위를 좁혀 주세요.", category_exists: "그 카테고리는 이미 있습니다.", transfer_cross_currency: "통화가 다른 계좌 간 이체는 전체 이체 양식을 사용하세요.", imported_entry_fields: "가져온 기록은 은행의 금액과 날짜를 유지합니다.",
      budget_invalid: "그 예산은 저장할 수 없습니다.", network: "BillieWeather에 연결할 수 없습니다. 연결을 확인하고 다시 시도하세요.", unauthenticated: "세션이 종료되었습니다. 다시 로그인하세요.",
    },
    generic: "명령을 완료하지 못했습니다({code}).",
  },
};

export const panelEs: PanelMessages = {
  inputLabel: "Comando o pregunta", placeholder: "Haz una pregunta o escribe un comando…", execute: "Ejecutar", close: "Cerrar", running: "Ejecutando tu comando…",
  stages: { received: "Recibido", understanding: "Interpretando la solicitud", understood: "Entendido: {intent}", checking: "Comprobando detalles", waiting: "Esperando tu respuesta", awaitingConfirmation: "Esperando tu confirmación", running: "Consultando", executing: "Guardando", saved: "Guardado", completed: "Listo" },
  routes: { system1_client: "en este dispositivo", system1_server: "reglas de BillieWeather", system2: "BillieWeather AI" },
  intents: {
    "transaction.create": "Nuevo movimiento", "transaction.batch_create": "Varios movimientos", "transaction.query": "Buscar transacciones", "transaction.recategorize": "Cambiar categoría", "transaction.update": "Editar una transacción",
    "transaction.delete": "Eliminar una transacción", "transaction.exclude": "Excluir de los totales", "transaction.include": "Volver a contar en los totales", "transfer.create": "Transferencia interna", "account.query": "Cuentas", "balance.query": "Saldo",
    "net_worth.query": "Patrimonio neto", "fixed_asset.query": "Activos fijos", "spending.query": "Gastos", "income.query": "Ingresos", "budget.query": "Presupuestos", "budget.create": "Nuevo presupuesto", "budget.update": "Cambiar un presupuesto",
    "forecast.run": "Previsión de flujo de caja", "navigation.open": "Abrir una página", "category.query": "Categorías", "category.create": "Nueva categoría", "category.rename": "Renombrar una categoría", "account.create": "Nueva cuenta",
    "account.update_balance": "Actualizar un saldo", "account.rename": "Renombrar una cuenta", "account.archive": "Archivar una cuenta", "recurring.query": "Facturas recurrentes",
  },
  types: { expense: "Gasto", income: "Ingreso" },
  card: {
    currentBudget: "Presupuesto actual", previousMonthSpending: "Gastos del mes pasado",
    account: "Cuenta", category: "Categoría", date: "Fecha", amount: "Importe", assumedAccount: "Se usó tu única cuenta.", count: "{count} transacción(es)", entries: "{count} movimientos", total: "Total",
    internal: "Registro interno: no se mueve dinero.", allTime: "Todo el periodo", incomplete: "Incompleto: no se pudieron valorar {count} elemento(s).", knownSoFar: "Conocido hasta ahora: {amount}", details: "Ver detalles", open: "Abrir",
    destructive: "Esto elimina datos.", before: "Antes", after: "Después", none: "—", changes: "{count} cambio(s)", unknown: "Desconocido", saved: "Guardado", spent: "Usado {spent} de {amount}",
  },
  metrics: {
    spending: "Gastos", income: "Ingresos", account_balance: "Saldo", available_funds: "Fondos disponibles", net_worth: "Patrimonio neto", transactions: "Transacciones", accounts: "Cuentas", fixed_assets: "Activos fijos",
    budgets: "Presupuestos", categories: "Categorías", recurring: "Facturas recurrentes", assets: "Activos", liabilities: "Pasivos", current_value: "Valor actual", equity: "Capital propio",
  },
  forecast: { title: "Previsión de flujo de caja · {days} días", current: "Ahora", projected: "Previsto", lowest: "Mínimo", shortfallYes: "Se prevé que baje de cero el {date}.", shortfallNo: "No se prevé déficit en los próximos {days} días.", shortfallUnknown: "No se conoce el saldo actual, así que no se puede comprobar un déficit." },
  fields: {
    account: "cuenta", from_account: "cuenta de origen", to_account: "cuenta de destino", category: "categoría", new_category: "nueva categoría", amount: "importe", new_amount: "nuevo importe", date: "fecha", new_date: "nueva fecha",
    transaction_id: "transacción", currency: "moneda", budget_period: "periodo del presupuesto", period: "fechas", items: "movimientos", note: "nota", query: "comercio o descripción", name: "nombre", page: "página", balance: "saldo",
    from: "categoría", to: "nuevo nombre", deleted: "Eliminado", created: "Creado", booked_on: "Fecha", update: "Cambio", create: "Nuevo", excluded: "Excluido", days: "días",
  },
  clarify: {
    title: "Falta un detalle", continue: "Continuar", rephrase: "Vuelve a escribir el comando con un poco más de detalle.",
    codes: {
      account_missing: "¿Con qué cuenta fue?", account_incompatible: "Esa cuenta no sirve para esto. Elige otra cuenta.", account_ambiguous: "Coinciden varias cuentas. ¿Cuál?", currency_mismatch: "Esa cuenta usa otra moneda. Elige una cuenta en {value}.", category_unknown: "¿Qué categoría?",
      transaction_not_found: "No se encontró ninguna transacción. Elige una o reformula.", transaction_ambiguous: "Coinciden varias transacciones. ¿Cuál?", budget_not_found: "Ese presupuesto aún no existe. ¿A cuál te refieres?",
      missing: "Añade el dato: {field}.", amount_invalid: "Ese importe no se puede usar. Escríbelo de nuevo.", amount_zero: "El importe no puede ser cero.", amount_precision: "Usa como máximo dos decimales.", amount_too_large: "El importe es demasiado grande.",
      date_invalid: "No se puede leer la fecha. Usa AAAA-MM-DD.", date_out_of_range: "Esa fecha está demasiado lejos.", period_invalid: "No se pueden leer esas fechas.", value_invalid: "Ese valor no se puede usar.", same_account: "Elige dos cuentas distintas.",
      nothing_to_change: "¿Qué debe cambiar?", text_too_long: "Es demasiado largo.", items_invalid: "No se pueden leer esos movimientos.", generic: "Revisa el dato: {field}.",
    },
  },
  intelligence: {"answer": "Respuesta", "accounts": "Cuentas que se crearán", "include": "Incluir", "cardOn": "Tarjeta de esta línea", "unknown": "Desconocido", "derived": "Calculado: límite − disponible. No es lo que debes.", "keptUnknown": "No indicado, se mantiene desconocido: {fields}", "settles": "{mode} se liquida en {currency}", "partly": "En parte", "fully": "Totalmente", "needsLine": "La tarjeta se guarda con su línea de crédito.", "createOrQuery": "¿Quieres añadir estas cuentas o ver las que ya tienes? Di “añadir …” o haz una pregunta.", "newConversation": "Nueva conversación", "conversationReset": "Se inició una nueva conversación. Las respuestas anteriores ya no se usan.", "questions": {"budget_basis_incomplete": "Ese total está incompleto (algunos importes en otra moneda no tienen tipo de cambio), así que no puede ser la base del presupuesto. Indica el importe que quieres.", "budget_basis_currency": "Ese importe está en otra moneda distinta de tus presupuestos. Indica el importe en la moneda de tus libros.", "budget_basis_filtered": "Ese importe solo cubre algunos comercios, no una categoría completa. ¿Para qué categoría es el presupuesto y de cuánto?", "budget_basis_period": "Ese importe cubre un periodo distinto al del presupuesto (mensual o anual). Indica el importe o pregunta primero por el gasto de un mes."}, "fields": {"name": "Nombre", "institution": "Entidad", "account_type": "Tipo", "currency": "Moneda", "balance": "Saldo", "credit_limit": "Límite de crédito", "available_credit": "Crédito disponible", "utilized_credit": "Crédito utilizado", "outstanding_balance": "Saldo adeudado", "label": "Tarjeta", "last4": "Últimos cuatro dígitos"}, "facts": {"installment_principal": "capital a plazos", "interest_rate": "tipo de interés", "repayment_schedule": "calendario de pagos", "statement_balance": "saldo del extracto", "card_number": "número de tarjeta", "outstanding_balance": "saldo adeudado", "balance": "saldo", "last4": "últimos cuatro dígitos", "credit_limit": "límite de crédito"}},
  confirm: { title: "Revisar y confirmar", confirm: "Confirmar", cancel: "Cancelar", acknowledge: "Entiendo que esto elimina datos.", high: "Es un cambio de alto riesgo.", undoUnavailable: "Esto no se podrá deshacer después.", stale: "Tus datos cambiaron desde la vista previa. Revísala de nuevo.", saving: "Guardando…" },
  done: { askBillie: "Continuar en Ask Billie", saved: "Guardado.", undo: "Deshacer", undone: "Deshecho.", cancelled: "Cancelado. No se cambió nada.", answered: "Listo." },
  failed: {
    title: "No se pudo completar", committedYes: "Los cambios se guardaron.", committedNo: "No se hizo ningún cambio.", committedUnknown: "No se sabe si los cambios se guardaron. Revisa la página antes de volver a intentarlo.", retry: "Reintentar", settings: "Abrir la configuración de privacidad",
    codes: {
      unsupported: "Todavía no puedo hacer eso. Reformula o usa la página directamente.", unsupported_command: "Ese comando no está disponible.", ai_not_allowed: "BillieWeather AI está desactivado en tu cuenta, así que solo funcionan los comandos sencillos que se entienden en este dispositivo. Puedes activarlo en la configuración de privacidad.",
      ai_unavailable: "BillieWeather AI no está disponible ahora. Los comandos sencillos siguen funcionando.", ai_failed: "BillieWeather AI no pudo responder ahora. Inténtalo de nuevo.", ai_invalid_result: "No se pudo entender el comando con fiabilidad. Reformúlalo.",
      sensitive_content: "Parece un número de tarjeta o de cuenta, así que no se envió. Quítalo e inténtalo de nuevo.", confirmation_expired: "La confirmación caducó. Ejecuta el comando de nuevo.", confirmation_invalid: "Esta confirmación ya no es válida. Ejecuta el comando de nuevo.",
      acknowledgement_required: "Marca primero la casilla de confirmación.", undo_conflict: "Cambió de nuevo desde entonces, así que no se deshizo nada.", undo_expired: "Ya es tarde para deshacerlo.", undo_unavailable: "No hay nada que deshacer.",
      not_found: "Ese comando ya no existe.", rate_limited: "Demasiados comandos a la vez. Espera un momento e inténtalo de nuevo.", execution_error: "No se pudo guardar el cambio.", malformed: "No se pudo leer la solicitud.", too_large: "El comando es demasiado largo.", input: "Escribe un comando (máximo 500 caracteres).",
      clarification_invalid: "Responde a la pregunta mostrada.", stale_plan: "El comando ya no es válido. Ejecútalo de nuevo.", module_unavailable: "Esa página no está disponible.", no_effect: "No cambiaría nada.", no_match: "No hay transacciones que coincidan.",
      too_many: "Coinciden demasiadas transacciones. Acota la búsqueda.", category_exists: "Esa categoría ya existe.", transfer_cross_currency: "Las transferencias entre cuentas en monedas distintas necesitan el formulario completo.", imported_entry_fields: "Los movimientos importados conservan el importe y la fecha del banco.",
      budget_invalid: "Ese presupuesto no se puede guardar.", network: "No se pudo conectar con BillieWeather. Revisa la conexión e inténtalo de nuevo.", unauthenticated: "Tu sesión terminó. Inicia sesión de nuevo.",
    },
    generic: "No se pudo completar el comando ({code}).",
  },
};

export const PANEL_STRINGS: Record<string, PanelMessages> = { en: panelEn, "zh-CN": panelZhCN, "zh-TW": panelZhTW, ja: panelJa, ko: panelKo, es: panelEs };

/** Replaces {name} placeholders. */
export function fill(template: string, vars: Record<string, string | number | null | undefined> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (vars[key] === undefined || vars[key] === null ? match : String(vars[key])));
}
