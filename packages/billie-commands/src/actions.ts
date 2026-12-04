// BillieWeather's typed-command capabilities, described as data for @nlae/core. This is the single
// source of truth for command definitions on every platform: the universal client (macOS, Windows,
// iOS, Android) and the Rails website both build their registry from here, and the website's
// trusted executor validates against the manifest generated from it (config/smart_command/).
// Everything finance-specific about typed commands lives here; the engine knows none of these words.

import { ActionRegistry, type ActionDefinition, type EntityCandidate, type EnumOption, type ParamSpec } from "@nlae/core";
import { CATEGORIES } from "@billie/shared-types";

/** Registry products. A plan made for one is rejected by the other's executor. */
export const UNIVERSAL_PRODUCT = "billieweather-universal";
export const WEB_PRODUCT = "billieweather-web";

/** Words that describe transactions in general, never part of a search phrase. */
export const TRANSACTION_WORDS = [
  "transactions", "transaction", "payments", "payment", "purchases", "purchase", "charges", "charge", "expenses", "expense", "items", "ones", "records", "entries",
  "交易", "记录", "交易记录", "支出", "消费", "账单", "流水", "款项", "费用", "明细", "的交易", "笔",
];

/**
 * Every page a command can open, on any platform. Each platform lists the ones it has
 * (`UNIVERSAL_PAGES`, `WEB_PAGES`); the same value means the same place everywhere.
 */
export const PAGE_ALIASES: Record<string, string[]> = {
  dashboard: ["home", "overview", "summary page", "首页", "主页", "仪表盘", "概览", "总览"],
  transactions: ["transaction list", "交易", "交易记录", "流水", "明细"],
  accounts: ["my accounts", "account assistant", "add accounts", "账户", "账户助手", "帳戶", "口座", "계좌", "cuentas"],
  categories: ["category", "category page", "类别", "分类", "类别页"],
  import: ["upload", "imports", "导入", "上传", "导入页"],
  reports: ["report", "export", "exports", "报表", "报告", "导出"],
  data: ["database", "databases", "sync", "数据", "数据库", "同步"],
  settings: ["preferences", "options", "设置", "偏好", "设定"],
  forecast: ["forecasts", "cash flow", "cash flow forecast", "projection", "预测", "现金流", "现金流预测"],
  insights: ["insight", "analysis", "advice", "洞察", "分析", "建议"],
  tax: ["taxes", "tax preparation", "tax prep", "税务", "报税", "税务准备"],
};

/** Extra names a page has only on one platform (the website calls its import page "Statements"). */
const WEB_PAGE_EXTRA_ALIASES: Record<string, string[]> = {
  import: ["statements", "statement", "bank statements", "对账单", "银行对账单"],
};

export const UNIVERSAL_PAGES = ["dashboard", "accounts", "transactions", "categories", "import", "reports", "data", "settings"] as const;
export const WEB_PAGES = ["dashboard", "accounts", "import", "transactions", "categories", "forecast", "insights", "tax", "reports", "settings"] as const;
export type UniversalPage = (typeof UNIVERSAL_PAGES)[number];
export type WebPage = (typeof WEB_PAGES)[number];

/** Display verbs that are never part of a merchant phrase in a totals question ("显示上个月的支出"). */
const SHOW_WORDS = ["show", "view", "display", "显示", "查看", "看看", "列出"];

const pageOptions = (pages: readonly string[], extra: Record<string, string[]> = {}): EnumOption[] =>
  pages.map((value) => ({ value, aliases: [...PAGE_ALIASES[value], ...(extra[value] ?? [])] }));

export const LANGUAGE_OPTIONS: EnumOption[] = [
  { value: "en", aliases: ["english", "英文", "英语"] },
  { value: "zh-CN", aliases: ["simplified chinese", "chinese", "mandarin", "简体中文", "简体", "中文", "汉语"] },
  { value: "zh-TW", aliases: ["traditional chinese", "繁体中文", "繁体", "正体中文"] },
  { value: "ja", aliases: ["japanese", "日本语", "日语", "日文", "日本語"] },
  { value: "ko", aliases: ["korean", "韩语", "韩文", "한국어"] },
  { value: "es", aliases: ["spanish", "español", "espanol", "西班牙语"] },
];

const THEME_OPTIONS: EnumOption[] = [
  { value: "dark", aliases: ["dark mode", "night", "night mode", "深色", "暗色", "夜间", "深色模式", "暗黑模式", "夜间模式"] },
  { value: "light", aliases: ["light mode", "day mode", "浅色", "亮色", "白色", "浅色模式", "日间模式"] },
  { value: "system", aliases: ["automatic", "auto", "follow system", "系统", "跟随系统", "自动"] },
];

/** Extra names for the built-in categories, on top of their names in every interface language. */
export const CATEGORY_SYNONYMS: Record<string, string[]> = {
  Income: ["salary", "paycheck", "wages", "收入", "工资", "薪水", "薪资"],
  Housing: ["rent", "mortgage", "房租", "房贷", "住房", "住宿"],
  "Food & dining": ["food", "dining", "restaurants", "restaurant", "groceries", "eating out", "餐饮", "吃饭", "饮食", "餐厅", "外卖", "美食"],
  Transport: ["transportation", "taxi", "gas", "fuel", "commute", "交通", "出行", "打车", "加油"],
  Utilities: ["bills", "electricity", "internet", "phone bill", "水电", "水电费", "公用事业", "话费", "网费"],
  Shopping: ["retail", "购物", "网购"],
  Health: ["medical", "healthcare", "pharmacy", "doctor", "医疗", "健康", "看病", "药品"],
  Business: ["work expenses", "商务", "业务", "工作开支"],
  Transfers: ["transfer", "转账", "转帐"],
  Uncategorized: ["no category", "unknown", "未分类", "未归类", "无分类"],
};

/**
 * Every category the person has (their names, any depth) plus Uncategorized. A default category
 * (one of the old built-in names, or any name `translations` knows) is also found under its name in
 * every interface language and its synonyms; the person's own names exactly as typed. Older callers
 * pass only their own categories: the old built-in names are then added first, as before.
 */
export function categoryEntities(categories: readonly string[], label: (name: string) => string, translations: (name: string) => readonly string[]): EntityCandidate[] {
  const seen = new Set<string>();
  const ordered = [...(categories.some((name) => (CATEGORIES as readonly string[]).includes(name)) ? [] : CATEGORIES.filter((name) => name !== "Uncategorized")), ...categories, "Uncategorized"];
  return ordered.flatMap((name) => {
    if (seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    const aliases = [...new Set([name, ...translations(name).filter(Boolean), ...(CATEGORY_SYNONYMS[name] ?? [])])];
    return [aliases.length > 1 ? { id: name, label: label(name), aliases } : { id: name, label: label(name) }];
  });
}

const queryParam = { name: "query", type: "text" as const, capture: "remainder" as const, contextKey: "transactionQuery", maxLength: 80, description: "Which transactions (merchant or description)" };
const periodParam = { name: "period", type: "dateRange" as const, contextKey: "transactionPeriod", markers: ["in", "during", "for", "from", "since", "在", "期间"] };
const categoryFilter = { name: "category", type: "entity" as const, entityKind: "category", contextKey: "transactionCategory", markers: ["in", "on", "for", "under", "category", "类别", "分类"] };

/** Every BillieWeather command. `pages` are the navigate options of the platform building it. */
export function billieActions(pages: EnumOption[]): ActionDefinition[] {
  const navigatePage: ParamSpec = { name: "page", type: "enum", required: true, options: pages, description: "Which page" };
  // Only ever filled as a direct answer by a BillieCommand navigation.open deep link (desktopController.ts),
  // to open the Reports Studio at a tab and optionally run a Build-with-AI request immediately. The marker is
  // a sentinel nobody types; without it, "marker" capture never matches, so ordinary typed phrases (and their
  // own trailing free text, e.g. "打开报表，看看每月的餐饮支出") can never populate these from local parsing.
  const navigateTab: ParamSpec = { name: "reportsTab", type: "text", required: false, capture: "marker", markers: ["\u0000reports_tab\u0000"], description: "Reports Studio tab (deep link only)" };
  const navigateRequest: ParamSpec = { name: "reportsRequest", type: "text", required: false, maxLength: 200, capture: "marker", markers: ["\u0000reports_request\u0000"], description: "Build-with-AI request (deep link only)" };
  return [
    {
      id: "app.navigate", description: "Open a page", risk: "none",
      expressions: ["go to", "open", "navigate to", "take me to", "show page", "switch page", "打开", "进入", "跳转到", "前往", "转到", "去"],
      examples: ["open reports", "go to settings", "打开导入", "去设置"],
      params: [navigatePage, navigateTab, navigateRequest],
    },
    {
      id: "transactions.find", description: "Find transactions", risk: "none",
      expressions: ["show transactions", "find transactions", "search transactions", "list transactions", "show", "find", "search", "search for", "look up", "查找", "搜索", "搜寻", "寻找", "查看", "显示", "找", "查询", "列出"],
      examples: ["show starbucks transactions last month", "find payments over $100", "查找上个月的星巴克", "显示 交通 类别 本月"],
      fillers: TRANSACTION_WORDS,
      params: [queryParam, categoryFilter, periodParam, { name: "amount", type: "money", contextKey: "transactionAmount" }],
    },
    {
      id: "finance.spending", description: "Total spending", risk: "none",
      expressions: ["how much did i spend", "how much have i spent", "how much i spent", "total spending", "spending total", "how much spent", "spent on", "花了多少", "花了多少钱", "支出多少", "消费多少", "总支出", "花费多少", "一共花了",
        // "Show my expenses this month" asks for the total, not a list (the gap-tolerant match lets "my" sit in between).
        "show expenses", "show my expenses", "show spending", "show my spending", "显示支出", "查看支出", "我的支出", "的支出", "的花费"],
      examples: ["how much did I spend on food last month", "上个月餐饮花了多少钱", "total spending this year"],
      fillers: [...TRANSACTION_WORDS, ...SHOW_WORDS],
      params: [{ ...categoryFilter, markers: ["on", "for", "in", "在", "用于"] }, periodParam, { ...queryParam, description: "Merchant or description" }],
    },
    {
      id: "finance.income", description: "Total income", risk: "none",
      expressions: ["how much did i earn", "how much did i make", "how much income", "total income", "income total", "收入多少", "赚了多少", "总收入", "挣了多少",
        "show income", "show my income", "显示收入", "查看收入", "我的收入", "的收入"],
      examples: ["how much did I earn this year", "今年总收入"],
      fillers: [...TRANSACTION_WORDS, ...SHOW_WORDS],
      params: [periodParam, { ...queryParam, description: "Payer or description" }],
    },
    {
      id: "finance.balance", description: "Account balances", risk: "none",
      expressions: ["account balance", "account balances", "show balance", "show balances", "show account balance", "show account balances", "show my account balance", "show my account balances", "show my balance", "show my balances", "my balance", "my balances", "what is my balance", "current balance", "how much money do i have", "账户余额", "余额", "查看余额", "显示余额", "我有多少钱", "还有多少钱"],
      examples: ["show my account balances", "账户余额"],
      params: [],
    },
    {
      id: "categories.list", description: "List categories", risk: "none",
      expressions: ["list categories", "show categories", "show my categories", "all categories", "available categories", "which categories", "what categories", "category list", "列出类别", "所有类别", "有哪些类别", "类别列表", "列出分类", "所有分类", "有哪些分类", "分类列表"],
      examples: ["list categories", "有哪些类别"],
      params: [],
    },
    {
      id: "transactions.categorize", description: "Change the category of matching transactions", risk: "medium", undoable: true,
      expressions: ["categorize", "categorise", "recategorize", "set category", "change category", "change the category of", "move", "file under", "classify", "mark as", "归为", "归到", "归类为", "分类为", "改成", "改为", "设为", "分到", "设置类别", "改类别", "改分类"],
      examples: ["move starbucks to Food & dining", "categorize uber as transport", "把星巴克改成餐饮", "把 Netflix 归为购物"],
      fillers: TRANSACTION_WORDS,
      context: [{ param: "query", requirement: "optional" }],
      params: [
        { ...queryParam, required: true },
        { name: "category", type: "entity", entityKind: "category", required: true, description: "New category", markers: ["to", "as", "into", "under", "为", "成", "到"] },
        periodParam,
      ],
    },
    {
      id: "transactions.exclude", description: "Exclude matching transactions from totals", risk: "medium", undoable: true,
      expressions: ["exclude", "exclude from totals", "leave out", "ignore", "hide from totals", "排除", "不计入", "剔除", "忽略", "不统计"],
      examples: ["exclude venmo transfers", "把 Venmo 排除", "排除上个月的 PayPal"],
      fillers: TRANSACTION_WORDS,
      params: [{ ...queryParam, required: true }, periodParam],
    },
    {
      id: "transactions.include", description: "Count matching transactions in totals again", risk: "medium", undoable: true,
      expressions: ["include", "include again", "count again", "include in totals", "put back", "重新计入", "恢复计入", "计入", "包含", "重新统计"],
      examples: ["include venmo again", "把 Venmo 重新计入"],
      fillers: TRANSACTION_WORDS,
      params: [{ ...queryParam, required: true }, periodParam],
    },
    {
      id: "categories.create", description: "Create a category", risk: "low", undoable: true,
      expressions: ["create category", "add category", "new category", "make category", "add a category", "create a category", "新建类别", "添加类别", "创建类别", "新增类别", "新建分类", "添加分类", "创建分类", "新增分类"],
      examples: ["create category \"Pets\"", "新建类别 宠物"],
      params: [{ name: "name", type: "text", required: true, capture: "remainder", markers: ["called", "named", "叫", "叫做", "名为", "名叫"], maxLength: 40, description: "Category name" }],
    },
    {
      id: "categories.rename", description: "Rename one of your categories", risk: "medium", undoable: true,
      expressions: ["rename category", "rename", "rename the category", "重命名类别", "重命名分类", "类别改名", "分类改名", "改名", "重命名"],
      examples: ["rename category Pets to \"Pet care\"", "把类别 宠物 改名为 宠物护理"],
      params: [
        { name: "from", type: "entity", entityKind: "customCategory", required: true, contextKey: "customCategory", description: "Which of your categories" },
        { name: "to", type: "text", required: true, capture: "marker", markers: ["to", "as", "into", "改成", "改为", "为", "叫", "成"], maxLength: 40, description: "New name" },
      ],
    },
    {
      id: "categories.delete", description: "Delete one of your categories", risk: "high", undoable: true, typedConfirmationParam: "target",
      expressions: ["delete category", "remove category", "delete the category", "删除类别", "删除分类", "删掉类别", "删掉分类", "移除类别", "移除分类"],
      examples: ["delete category Pets", "删除类别 宠物"],
      context: [{ param: "target", requirement: "reference" }],
      params: [{ name: "target", type: "entity", entityKind: "customCategory", required: true, contextKey: "customCategory", description: "Which of your categories" }],
    },
    {
      id: "app.language", description: "Change the interface language", risk: "none",
      expressions: ["change language", "switch language", "set language", "language", "switch to", "use", "切换语言", "更改语言", "语言", "切换到", "换成"],
      examples: ["switch language to Japanese", "语言 繁体中文"],
      params: [{ name: "language", type: "enum", required: true, options: LANGUAGE_OPTIONS, description: "Which language" }],
    },
    {
      id: "app.theme", description: "Change the appearance", risk: "none",
      expressions: ["theme", "appearance", "change theme", "switch to", "use", "主题", "外观", "切换到", "换成"],
      examples: ["switch to dark mode", "切换到深色模式"],
      params: [{ name: "theme", type: "enum", required: true, options: THEME_OPTIONS, description: "Which appearance" }],
    },
  ];
}

/** Currencies a command can name ("my USD accounts", "人民币账户"). Codes are always accepted as typed. */
export const CURRENCY_OPTIONS: EnumOption[] = [
  { value: "USD", aliases: ["us dollar", "us dollars", "dollar", "dollars", "美元", "美金", "ドル", "米ドル", "달러", "dólar", "dólares"] },
  { value: "CNY", aliases: ["rmb", "yuan", "renminbi", "chinese yuan", "人民币", "人民幣", "元", "人民元", "위안"] },
  { value: "EUR", aliases: ["euro", "euros", "欧元", "歐元", "ユーロ", "유로"] },
  { value: "JPY", aliases: ["yen", "japanese yen", "日元", "日圓", "円", "엔"] },
  { value: "GBP", aliases: ["pound", "pounds", "sterling", "英镑", "英鎊", "ポンド", "파운드", "libra", "libras"] },
  { value: "KRW", aliases: ["won", "korean won", "韩元", "韓元", "ウォン", "원"] },
  { value: "HKD", aliases: ["hong kong dollar", "港币", "港幣", "港元", "香港ドル", "홍콩달러"] },
  { value: "TWD", aliases: ["new taiwan dollar", "ntd", "新台币", "新台幣", "台币", "台幣", "台湾ドル", "대만달러"] },
  { value: "CAD", aliases: ["canadian dollar", "canadian dollars", "加元", "加币", "加幣", "カナダドル", "캐나다달러"] },
  { value: "AUD", aliases: ["australian dollar", "australian dollars", "澳元", "澳币", "豪ドル", "호주달러"] },
  { value: "SGD", aliases: ["singapore dollar", "新加坡元", "新币", "シンガポールドル", "싱가포르달러"] },
  { value: "MXN", aliases: ["mexican peso", "pesos", "peso", "墨西哥比索", "メキシコペソ", "멕시코페소"] },
  { value: "CHF", aliases: ["swiss franc", "francs", "瑞士法郎", "スイスフラン", "스위스프랑"] },
];

/** Account types a command can name, with words in every interface language (display types). */
export const ACCOUNT_TYPE_OPTIONS: EnumOption[] = [
  { value: "checking", aliases: ["checking account", "chequing", "current account", "debit account", "支票账户", "活期", "活期账户", "支票帳戶", "普通口座", "当座", "입출금", "cuenta corriente"] },
  { value: "savings", aliases: ["savings account", "saving", "savings", "储蓄", "储蓄账户", "儲蓄", "貯蓄", "普通預金", "저축", "저축예금", "cuenta de ahorro", "ahorros"] },
  { value: "cash", aliases: ["cash", "cash on hand", "现金", "現金", "현금", "efectivo"] },
  { value: "payment_app", aliases: ["wallet", "digital wallet", "payment app", "e-wallet", "钱包", "電子錢包", "电子钱包", "ウォレット", "지갑", "billetera"] },
  { value: "term_deposit", aliases: ["term deposit", "certificate of deposit", "cd", "fixed deposit", "定期存款", "定期", "定期預金", "정기예금", "depósito a plazo"] },
  { value: "investment", aliases: ["investment", "investments", "brokerage", "investment account", "投资", "投資", "投资账户", "証券口座", "투자", "inversión"] },
  { value: "retirement", aliases: ["retirement", "401k", "ira", "pension", "养老金", "養老金", "退休", "年金", "퇴직연금", "jubilación"] },
  { value: "receivable", aliases: ["receivable", "money owed to me", "应收", "應收", "売掛金", "미수금", "por cobrar"] },
  { value: "credit_card", aliases: ["credit card", "credit cards", "card", "cards", "信用卡", "クレジットカード", "신용카드", "tarjeta de crédito"] },
  { value: "mortgage", aliases: ["mortgage", "home loan", "房贷", "房貸", "住宅ローン", "주택담보대출", "hipoteca"] },
  { value: "auto_loan", aliases: ["auto loan", "car loan", "车贷", "車貸", "自動車ローン", "자동차대출", "préstamo de auto"] },
  { value: "personal_loan", aliases: ["personal loan", "个人贷款", "個人貸款", "個人ローン", "개인대출", "préstamo personal"] },
  { value: "loan", aliases: ["loan", "loans", "debt", "贷款", "貸款", "ローン", "대출", "préstamo"] },
  { value: "other", aliases: ["other", "other account", "其他", "その他", "기타", "otro"] },
];

/** The primary groups of Accounts & Assets. */
export const ACCOUNT_GROUP_OPTIONS: EnumOption[] = [
  { value: "liquid", aliases: ["liquid", "liquid assets", "cash accounts", "流动资产", "流動資產", "流动", "流動資産", "유동자산", "activos líquidos"] },
  { value: "financial", aliases: ["financial assets", "investments group", "金融资产", "金融資產", "金融資産", "금융자산", "activos financieros"] },
  { value: "liabilities", aliases: ["liabilities", "debts", "负债", "負債", "부채", "pasivos"] },
  { value: "other", aliases: ["other accounts", "其他账户", "其他帳戶", "その他の口座", "기타 계좌", "otras cuentas"] },
];

const ACCOUNT_WORDS = ["account", "accounts", "my", "the", "账户", "帳戶", "账号", "口座", "계좌", "cuenta", "cuentas", "我的", "的"];
const accountParam = { name: "account", type: "entity" as const, entityKind: "account", required: true, contextKey: "account", description: "Which account" };

/**
 * Accounts & Assets commands (the page's contextual assistant; docs/architecture/accounts-contextual-ai.md).
 * Reads run immediately; every change is previewed by the trusted side and confirmed by the person.
 * Creating several accounts from one sentence goes through the reviewed batch (Finance::AccountCapture);
 * `accounts.create` is the single-account form Billie AI proposes.
 */
export function accountActions(): ActionDefinition[] {
  return [
    {
      id: "accounts.find", description: "Find accounts by currency, type or group", risk: "none",
      expressions: ["show accounts", "show my accounts", "list accounts", "list my accounts", "which accounts", "find accounts", "accounts in", "show", "list",
        "显示账户", "查看账户", "列出账户", "我的账户", "哪些账户", "顯示帳戶", "口座を表示", "口座一覧", "계좌 보기", "계좌 목록", "mostrar cuentas", "mis cuentas"],
      examples: ["show my USD accounts", "list my credit cards", "显示我的人民币账户"],
      fillers: ACCOUNT_WORDS,
      params: [
        { name: "currency", type: "enum", options: CURRENCY_OPTIONS, description: "Currency" },
        { name: "type", type: "enum", options: ACCOUNT_TYPE_OPTIONS, description: "Account type" },
        { name: "group", type: "enum", options: ACCOUNT_GROUP_OPTIONS, description: "Group" },
      ],
    },
    {
      id: "accounts.liabilities", description: "How much is owed on liability accounts", risk: "none",
      expressions: ["how much debt", "how much do i owe", "how much credit card debt", "credit card debt", "total debt", "my debt", "what do i owe", "liabilities total",
        "我欠多少", "欠了多少", "负债多少", "信用卡欠款", "信用卡欠多少", "总负债", "欠款", "負債はいくら", "借金はいくら", "빚이 얼마", "부채 합계", "cuánto debo", "deuda total"],
      examples: ["How much credit card debt do I have?", "我欠了多少钱"],
      fillers: ACCOUNT_WORDS,
      params: [{ name: "type", type: "enum", options: ACCOUNT_TYPE_OPTIONS.filter((o) => ["credit_card", "mortgage", "auto_loan", "personal_loan", "loan"].includes(o.value)), description: "Liability type" }],
    },
    {
      id: "accounts.stale", description: "Accounts whose balance has not been updated recently", risk: "none",
      expressions: ["not updated recently", "haven't been updated", "have not been updated", "out of date", "outdated", "stale", "need updating", "need an update", "not updated",
        "最近没更新", "没有更新", "需要更新", "过期", "很久没更新", "未更新", "最近未更新", "更新されていない", "업데이트되지 않은", "sin actualizar", "desactualizadas"],
      examples: ["Which accounts have not been updated recently?", "哪些账户最近没更新"],
      fillers: ACCOUNT_WORDS,
      params: [],
    },
    {
      id: "accounts.duplicates", description: "Find possible duplicate accounts", risk: "none",
      expressions: ["duplicate accounts", "duplicates", "duplicate", "check duplicates", "do i have duplicate", "重复账户", "重复", "重複", "重複口座", "중복", "중복 계좌", "cuentas duplicadas", "duplicadas"],
      examples: ["Check whether I have duplicate accounts", "检查重复账户"],
      fillers: ACCOUNT_WORDS,
      params: [],
    },
    {
      id: "accounts.update_balance", description: "Set an account's current balance (amount owed for a liability)", risk: "medium", undoable: true,
      expressions: ["balance is now", "balance is", "balance now", "now has", "update balance", "set balance", "set the balance", "has a balance of", "now at", "is now",
        "余额是", "余额为", "余额改为", "余额变成", "余额现在是", "现在有", "更新余额", "餘額是", "餘額為", "残高は", "残高を", "잔액은", "잔액이", "el saldo es", "saldo es", "saldo ahora"],
      examples: ["My BoA balance is now $8,000", "招商银行余额是 12000 元"],
      fillers: ACCOUNT_WORDS,
      context: [{ param: "account", requirement: "optional" }],
      params: [
        accountParam,
        { name: "balance", type: "money", required: true, description: "Current balance, or the amount owed for a liability" },
        { name: "date", type: "date", description: "As of" },
      ],
    },
    {
      id: "accounts.rename", description: "Rename an account", risk: "medium", undoable: true,
      expressions: ["rename", "rename account", "change the name of", "call it", "重命名", "改名", "名前を変更", "이름 변경", "renombrar", "cambiar nombre"],
      examples: ["Rename my Chase account to \"Everyday Card\"", "把招商银行账户改名为 日常卡"],
      fillers: ACCOUNT_WORDS,
      params: [
        accountParam,
        { name: "name", type: "text", required: true, capture: "marker", markers: ["to", "as", "into", "改为", "改成", "改名为", "为", "叫", "a llamar"], maxLength: 60, description: "New name" },
      ],
    },
    {
      id: "accounts.set_type", description: "Change an account's type (and so its group)", risk: "medium", undoable: true,
      expressions: ["change type", "change the type of", "set type", "classify", "reclassify", "mark as", "is a", "is actually", "move to", "move into",
        "类型改为", "改为", "归类为", "设为", "類型改為", "種類を変更", "유형 변경", "cambiar tipo", "clasificar como"],
      examples: ["Change the type of Rainy day savings to term deposit", "把 招商银行 类型改为 储蓄"],
      fillers: ACCOUNT_WORDS,
      params: [accountParam, { name: "type", type: "enum", required: true, options: ACCOUNT_TYPE_OPTIONS, description: "New type", markers: ["to", "as", "into", "为", "成"] }],
    },
    {
      id: "accounts.archive", description: "Archive an account that was closed (its history is kept)", risk: "medium", undoable: true,
      expressions: ["has been closed", "was closed", "is closed", "closed", "close account", "archive", "archive account", "no longer use",
        "已经关闭", "已关闭", "关掉", "注销了", "已注销", "销户", "归档", "已關閉", "歸檔", "解約した", "アーカイブ", "해지", "보관", "cerrada", "archivar"],
      examples: ["This credit card has been closed", "Chase 信用卡已经注销了"],
      fillers: ACCOUNT_WORDS,
      context: [{ param: "account", requirement: "reference" }],
      params: [accountParam],
    },
    {
      id: "accounts.create", description: "Create one account (name, institution, type, currency, balance)", risk: "low", undoable: true,
      expressions: ["create account", "add account", "new account", "open account", "新建账户", "添加账户", "新增账户", "口座を追加", "계좌 추가", "crear cuenta"],
      examples: ["add account Travel cash"],
      params: [
        { name: "name", type: "text", capture: "remainder", maxLength: 60, description: "Account name" },
        { name: "type", type: "enum", required: true, options: ACCOUNT_TYPE_OPTIONS, description: "Account type" },
        { name: "institution", type: "text", maxLength: 60, description: "Financial institution, only if the person named one" },
        { name: "currency", type: "enum", options: CURRENCY_OPTIONS, description: "Account currency (ISO code), only if known" },
        { name: "balance", type: "money", description: "Current balance (amount owed for a liability), only if the person gave one" },
        { name: "last4", type: "text", maxLength: 4, description: "Last four digits, only if the person gave them" },
      ],
    },
  ];
}

/**
 * Recording entries on a local-first device (the universal client). Same families, risk and confirmation as the
 * server registry (transaction.create low, transaction.batch_create medium; config/billie_command and
 * app/services/billie_command/registry.rb). Bare quick entries ("午饭25刀") are read by the client's quick-entry
 * parser (clients/universal/src/commands/quickEntry.ts) and handed to these actions with the values it found; the
 * trusted handler reads `entries` again itself, so nothing hidden travels inside a plan.
 */
export const ENTRY_KIND_OPTIONS: EnumOption[] = [
  { value: "expense", aliases: ["expense", "spent", "spend", "paid", "支出", "花了", "花", "消费", "支出了", "gasto", "支出する", "지출"] },
  { value: "income", aliases: ["income", "received", "earned", "salary", "收入", "收到", "工资", "進帳", "ingreso", "収入", "수입"] },
];

export function entryActions(): ActionDefinition[] {
  return [
    {
      id: "transactions.add", description: "Record one expense or income on this device", risk: "low", undoable: true,
      expressions: ["add expense", "add an expense", "record expense", "log expense", "add income", "record income", "新增支出", "新增收入", "记一笔支出", "记一笔收入", "記一筆"],
      examples: ["午饭25刀", "Add a $25 lunch expense", "今天收到工资5000美元"],
      fillers: ["a", "an", "the", "for", "on", "of", "my", "记", "一笔", "笔"],
      params: [
        { name: "amount", type: "money", required: true, description: "Amount as typed (positive)" },
        { name: "kind", type: "enum", options: ENTRY_KIND_OPTIONS, default: "expense", description: "Expense or income" },
        { name: "account", type: "entity", entityKind: "account", required: true, markers: ["with", "on", "using", "from", "用", "刷", "从"], description: "Which account" },
        { name: "description", type: "text", capture: "remainder", maxLength: 80, description: "What it was for" },
        { name: "date", type: "date", description: "When" },
      ],
    },
    {
      id: "transactions.add_many", description: "Record several expenses typed in one line on this device", risk: "medium", undoable: true,
      expressions: ["add expenses", "record expenses", "记几笔", "記幾筆"],
      examples: ["早餐8刀，午饭15刀，打车22刀"],
      params: [
        { name: "entries", type: "text", required: true, capture: "remainder", maxLength: 400, description: "The entries as typed: description and amount, separated by commas" },
        { name: "account", type: "entity", entityKind: "account", required: true, markers: ["with", "on", "using", "用", "刷"], description: "Which account" },
        { name: "date", type: "date", description: "When" },
      ],
    },
  ];
}

/** What each platform's trusted side implements. A command outside its list is never parsed there. */
export const UNIVERSAL_ACTION_IDS = [
  "app.navigate", "transactions.find", "finance.spending", "finance.income", "transactions.categorize", "transactions.exclude", "transactions.include",
  "categories.create", "categories.rename", "categories.delete", "app.language", "app.theme",
] as const;

/**
 * The website: reads (pages, search, totals, balances, categories) and the reversible writes its
 * Rails executor supports. Deleting categories, language and theme stay on the website's own pages.
 */
export const WEB_ACTION_IDS = [
  "app.navigate", "transactions.find", "finance.spending", "finance.income", "finance.balance", "categories.list",
  "transactions.categorize", "transactions.exclude", "transactions.include", "categories.create", "categories.rename",
] as const;

const pick = (definitions: ActionDefinition[], ids: readonly string[]) => ids.map((id) => {
  const definition = definitions.find((d) => d.id === id);
  if (!definition) throw new Error(`unknown action ${id}`);
  return definition;
});

export const universalActions = (): ActionDefinition[] => [...pick(billieActions(pageOptions(UNIVERSAL_PAGES)), UNIVERSAL_ACTION_IDS), ...entryActions()];
export const webActions = (): ActionDefinition[] => pick(billieActions(pageOptions(WEB_PAGES, WEB_PAGE_EXTRA_ALIASES)), WEB_ACTION_IDS);

/** The Accounts & Assets contextual assistant (both platforms): account commands plus the balance total. */
export const ACCOUNT_ACTION_IDS = ["accounts.find", "accounts.liabilities", "accounts.stale", "accounts.duplicates", "accounts.update_balance", "accounts.rename",
  "accounts.set_type", "accounts.archive", "accounts.create"] as const;

export const accountsActions = (): ActionDefinition[] => [...accountActions(), ...pick(billieActions(pageOptions(WEB_PAGES, WEB_PAGE_EXTRA_ALIASES)), ["finance.balance"])];

export const universalRegistry = () => new ActionRegistry(UNIVERSAL_PRODUCT, "1", universalActions());
export const webRegistry = () => new ActionRegistry(WEB_PRODUCT, "1", webActions());
/** The page's contextual assistant parses with this registry; plans are for the website's product. */
export const accountsRegistry = (product: string = WEB_PRODUCT) => new ActionRegistry(product, "1", accountsActions());
/**
 * What the website's trusted executor accepts (config/smart_command/web-manifest.json): the command bar's
 * actions plus the account actions. The command bar itself still parses only `webActions()`.
 */
export const webTrustedRegistry = () => new ActionRegistry(WEB_PRODUCT, "1", [...webActions(), ...accountActions()]);
