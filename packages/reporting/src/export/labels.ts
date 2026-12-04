// Export labels for Reports 2.0 (section titles, column headers, methodology text, data-quality phrases,
// running header/footer text) in the app's locales: en, es, ja, ko, zh-CN, zh-TW
// (clients/universal/src/i18n/index.tsx LOCALES). Exporters never hardcode user-visible text; callers
// may override any label by passing a partial `labels` object (deep-merged over the locale's defaults).
import type { ComparisonKind, DimensionId, MetricId, SectionId } from "../studio/definition";
import type { Flow } from "../studio/facts";

export const EXPORT_LOCALES = ["en", "es", "ja", "ko", "zh-CN", "zh-TW"] as const;
export type ExportLocale = (typeof EXPORT_LOCALES)[number];

export interface ExportLabels {
  untitled: string;
  /** "{start} – {end}" */
  range: string;
  allTime: string;
  period: string;
  comparison: string;
  comparisonKinds: Record<ComparisonKind, string>;
  currency: string;
  /** "Generated on {date}" */
  generatedOn: string;
  /** "Page {page} of {pages}" */
  page: string;
  disclaimer: string;
  sections: Record<SectionId, string>;
  metrics: Record<MetricId, string>;
  dimensions: Record<DimensionId, string>;
  /** "{label} ({period})" style header for comparison columns. */
  comparisonColumn: string;
  change: string;
  total: string;
  other: string;
  uncategorized: string;
  value: string;
  metric: string;
  transactionColumns: Record<"date" | "description" | "merchant" | "category" | "account" | "amount" | "originalAmount" | "originalCurrency" | "flow" | "project" | "tags" | "recurring", string>;
  flows: Record<Flow, string>;
  yes: string;
  no: string;
  sectionUnavailable: string;
  chartUnavailable: string;
  aiCommentary: string;
  /** "Written by AI ({layer}) on {date} from this report's figures; it did not calculate them." */
  aiDisclosure: string;
  overlapping: string;
  incomplete: string;
  dataQuality: {
    title: string;
    complete: string;
    missingRates: string;
    uncategorized: string;
    truncated: string;
    earliestData: string;
  };
  methodology: { title: string; paragraphs: string[]; calculationVersion: string; provider: string; providers: { rails: string; local: string }; factsDigest: string };
  exchangeRates: { title: string; none: string; columns: { from: string; to: string; rate: string; on: string; source: string } };
  sheets: { summary: string; income: string; spending: string; cashFlow: string; balances: string; transactions: string; data: string; methodology: string };
  charts: { incomeSpending: string; spendingComposition: string };
  readme: { title: string; intro: string; contents: string; files: Record<"pdf" | "xlsx" | "csv" | "svg" | "definition" | "result" | "license", string> };
  /** Translations of known engine note keys; unknown keys fall back to a readable form of the key. */
  notes: Record<string, string>;
  categoryNames?: Record<string, string>;
}

const EN: ExportLabels = {
  untitled: "Report",
  range: "{start} – {end}",
  allTime: "All time",
  period: "Period",
  comparison: "Comparison",
  comparisonKinds: { none: "None", previous_period: "Previous period", previous_year: "Same period last year" },
  currency: "Currency",
  generatedOn: "Generated on {date}",
  page: "Page {page} of {pages}",
  disclaimer: "BillieWeather provides financial organization and estimates only. It is not individualized financial, legal, or tax advice.",
  sections: {
    executive_summary: "Executive summary", income_expense: "Income and spending", income_sources: "Income sources",
    spending_composition: "Spending composition", cash_flow_history: "Cash flow history", net_worth_history: "Net worth history",
    assets_liabilities: "Assets and liabilities", budget_vs_actual: "Budget vs. actual", recurring_expenses: "Recurring expenses",
    major_changes: "Major changes", merchant_analysis: "Merchant analysis", transaction_register: "Transaction register", data_quality: "Data quality",
  },
  metrics: {
    total_income: "Income", total_spending: "Spending", surplus: "Surplus", cash_inflows: "Cash inflows", cash_outflows: "Cash outflows",
    net_cash_flow: "Net cash flow", savings_rate: "Savings rate", transaction_count: "Transactions", average_transaction: "Average transaction",
    recurring_spending: "Recurring spending", budget_amount: "Budgeted", budget_actual: "Actual", budget_variance: "Variance",
    assets: "Assets", liabilities: "Liabilities", net_worth: "Net worth", project_revenue: "Project revenue", project_expenses: "Project expenses", project_profit: "Project profit",
  },
  dimensions: {
    date: "Date", category: "Category", merchant: "Merchant", account: "Account", institution: "Institution", project: "Project",
    tag: "Tag", currency: "Currency", transaction_type: "Type", recurring: "Recurring", workspace: "Workspace",
  },
  comparisonColumn: "{label} (comparison)",
  change: "Change",
  total: "Total",
  other: "Other",
  uncategorized: "Uncategorized",
  value: "Value",
  metric: "Metric",
  transactionColumns: {
    date: "Date", description: "Description", merchant: "Merchant", category: "Category", account: "Account", amount: "Amount",
    originalAmount: "Original amount", originalCurrency: "Original currency", flow: "Type", project: "Project", tags: "Tags", recurring: "Recurring",
  },
  flows: { income: "Income", expense: "Spending", transfer: "Transfer", excluded: "Excluded" },
  yes: "Yes",
  no: "No",
  sectionUnavailable: "This section is not available for the selected data.",
  chartUnavailable: "Chart image not available in this export; the data is shown as a table.",
  aiCommentary: "AI commentary",
  aiDisclosure: "Written by AI ({layer}) on {date} from this report's figures; it did not calculate them.",
  overlapping: "Rows overlap (an entry can have several values), so they do not add up to the total.",
  incomplete: "Some figures are incomplete; unknown values are shown as — and are not counted as zero.",
  dataQuality: {
    title: "Data quality",
    complete: "No data quality issues were found for this report.",
    missingRates: "{count} entries had no exchange rate on their date; their amounts are unknown and are not counted as zero.",
    uncategorized: "{count} entries are uncategorized.",
    truncated: "The transaction list reached its limit; some entries are not listed.",
    earliestData: "Data is available from {date}; earlier history does not exist.",
  },
  methodology: {
    title: "Methodology",
    paragraphs: [
      "Figures come from your ledger as BillieWeather's financial services classify and value each entry. The report groups and sums those figures; it never reclassifies an entry or converts currency itself.",
      "Transfers between your own accounts are never counted as income or spending. Refunds reduce spending in their category.",
      "Foreign-currency entries are converted at the exchange rate of the entry's date. When no rate is available the amount is unknown and is shown as —, never as zero.",
      "Balances are valued at the end of each month. A credit limit is not a liability; only the amount owed is.",
    ],
    calculationVersion: "Calculation version: {version}",
    provider: "Data source: {provider}",
    providers: { rails: "BillieWeather cloud", local: "this device" },
    factsDigest: "Data fingerprint (SHA-256): {digest}",
  },
  exchangeRates: { title: "Exchange rates", none: "No currency conversion was needed.", columns: { from: "From", to: "To", rate: "Rate", on: "Date", source: "Source" } },
  sheets: { summary: "Summary", income: "Income", spending: "Spending", cashFlow: "Cash flow", balances: "Assets & liabilities", transactions: "Transactions", data: "Data", methodology: "Data quality & methodology" },
  charts: { incomeSpending: "Monthly income and spending", spendingComposition: "Spending composition" },
  readme: {
    title: "Report package",
    intro: "This package was exported from BillieWeather Reports.",
    contents: "Contents",
    files: {
      pdf: "The report, formatted for reading and printing.", xlsx: "Workbook with the report's figures, formulas and charts.",
      csv: "One table of the report as comma-separated values.", svg: "One chart as a scalable image.",
      definition: "The report definition (what was asked for); it can be opened in Reports again.", result: "The calculated figures.", license: "Font license.",
    },
  },
  notes: {
    missing_rates: "{count} entries had no exchange rate and are not counted.",
    missing_balances: "{count} accounts had an unknown balance and are not counted.",
    truncated: "The list was shortened to its limit.",
    no_budgets: "No budgets are set up.",
    no_balances: "Balance history is not available.",
    no_recurring: "No recurring items were found.",
    overlapping: "Rows overlap and do not add up to the total.",
    conceptual: "Conceptual view, not actual money flows.",
  },
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends string[] ? string[] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type ExportLabelOverrides = DeepPartial<ExportLabels>;

const ES: ExportLabelOverrides = {
  untitled: "Informe", allTime: "Todo el período", period: "Período", comparison: "Comparación",
  comparisonKinds: { none: "Ninguna", previous_period: "Período anterior", previous_year: "Mismo período del año anterior" },
  currency: "Moneda", generatedOn: "Generado el {date}", page: "Página {page} de {pages}",
  disclaimer: "BillieWeather ofrece solo organización y estimaciones financieras. No es asesoramiento financiero, legal ni fiscal personalizado.",
  sections: {
    executive_summary: "Resumen ejecutivo", income_expense: "Ingresos y gastos", income_sources: "Fuentes de ingresos",
    spending_composition: "Composición del gasto", cash_flow_history: "Historial de flujo de caja", net_worth_history: "Historial del patrimonio neto",
    assets_liabilities: "Activos y pasivos", budget_vs_actual: "Presupuesto frente a real", recurring_expenses: "Gastos recurrentes",
    major_changes: "Cambios principales", merchant_analysis: "Análisis de comercios", transaction_register: "Registro de transacciones", data_quality: "Calidad de los datos",
  },
  metrics: {
    total_income: "Ingresos", total_spending: "Gastos", surplus: "Superávit", cash_inflows: "Entradas de efectivo", cash_outflows: "Salidas de efectivo",
    net_cash_flow: "Flujo de caja neto", savings_rate: "Tasa de ahorro", transaction_count: "Transacciones", average_transaction: "Transacción media",
    recurring_spending: "Gasto recurrente", budget_amount: "Presupuestado", budget_actual: "Real", budget_variance: "Diferencia",
    assets: "Activos", liabilities: "Pasivos", net_worth: "Patrimonio neto", project_revenue: "Ingresos del proyecto", project_expenses: "Gastos del proyecto", project_profit: "Beneficio del proyecto",
  },
  dimensions: { date: "Fecha", category: "Categoría", merchant: "Comercio", account: "Cuenta", institution: "Institución", project: "Proyecto", tag: "Etiqueta", currency: "Moneda", transaction_type: "Tipo", recurring: "Recurrente", workspace: "Espacio" },
  comparisonColumn: "{label} (comparación)", change: "Cambio", total: "Total", other: "Otros", uncategorized: "Sin categoría", value: "Valor", metric: "Métrica",
  transactionColumns: { date: "Fecha", description: "Descripción", merchant: "Comercio", category: "Categoría", account: "Cuenta", amount: "Importe", originalAmount: "Importe original", originalCurrency: "Moneda original", flow: "Tipo", project: "Proyecto", tags: "Etiquetas", recurring: "Recurrente" },
  flows: { income: "Ingreso", expense: "Gasto", transfer: "Transferencia", excluded: "Excluido" },
  yes: "Sí", no: "No",
  sectionUnavailable: "Esta sección no está disponible para los datos seleccionados.",
  chartUnavailable: "La imagen del gráfico no está disponible en esta exportación; los datos se muestran como tabla.",
  aiCommentary: "Comentario de IA", aiDisclosure: "Escrito por IA ({layer}) el {date} a partir de las cifras del informe; la IA no las calculó.",
  overlapping: "Las filas se solapan (una entrada puede tener varios valores), por lo que no suman el total.",
  incomplete: "Algunas cifras están incompletas; los valores desconocidos se muestran como — y no cuentan como cero.",
  dataQuality: {
    title: "Calidad de los datos", complete: "No se encontraron problemas de calidad de datos en este informe.",
    missingRates: "{count} entradas no tenían tipo de cambio en su fecha; sus importes son desconocidos y no cuentan como cero.",
    uncategorized: "{count} entradas no tienen categoría.", truncated: "La lista de transacciones alcanzó su límite; algunas entradas no aparecen.",
    earliestData: "Hay datos desde el {date}; no existe historial anterior.",
  },
  methodology: {
    title: "Metodología",
    paragraphs: [
      "Las cifras provienen de su libro contable, tal como los servicios financieros de BillieWeather clasifican y valoran cada entrada. El informe agrupa y suma esas cifras; nunca reclasifica una entrada ni convierte divisas por sí mismo.",
      "Las transferencias entre sus propias cuentas nunca cuentan como ingresos ni gastos. Los reembolsos reducen el gasto de su categoría.",
      "Las entradas en moneda extranjera se convierten al tipo de cambio de la fecha de la entrada. Si no hay tipo disponible, el importe es desconocido y se muestra como —, nunca como cero.",
      "Los saldos se valoran al final de cada mes. Un límite de crédito no es un pasivo; solo lo es el importe adeudado.",
    ],
    calculationVersion: "Versión de cálculo: {version}", provider: "Origen de los datos: {provider}",
    providers: { rails: "nube de BillieWeather", local: "este dispositivo" }, factsDigest: "Huella de los datos (SHA-256): {digest}",
  },
  exchangeRates: { title: "Tipos de cambio", none: "No fue necesaria ninguna conversión de moneda.", columns: { from: "De", to: "A", rate: "Tipo", on: "Fecha", source: "Fuente" } },
  sheets: { summary: "Resumen", income: "Ingresos", spending: "Gastos", cashFlow: "Flujo de caja", balances: "Activos y pasivos", transactions: "Transacciones", data: "Datos", methodology: "Calidad y metodología" },
  charts: { incomeSpending: "Ingresos y gastos mensuales", spendingComposition: "Composición del gasto" },
  readme: {
    title: "Paquete del informe", intro: "Este paquete se exportó desde Informes de BillieWeather.", contents: "Contenido",
    files: { pdf: "El informe, listo para leer e imprimir.", xlsx: "Libro con las cifras, fórmulas y gráficos del informe.", csv: "Una tabla del informe en valores separados por comas.", svg: "Un gráfico como imagen escalable.", definition: "La definición del informe; puede abrirse de nuevo en Informes.", result: "Las cifras calculadas.", license: "Licencia de la fuente." },
  },
  notes: { missing_rates: "{count} entradas sin tipo de cambio no se cuentan.", missing_balances: "{count} cuentas con saldo desconocido no se cuentan.", truncated: "La lista se acortó a su límite.", no_budgets: "No hay presupuestos configurados.", no_balances: "El historial de saldos no está disponible.", no_recurring: "No se encontraron elementos recurrentes.", overlapping: "Las filas se solapan y no suman el total.", conceptual: "Vista conceptual, no flujos reales de dinero." },
};

const JA: ExportLabelOverrides = {
  untitled: "レポート", allTime: "全期間", period: "期間", comparison: "比較",
  comparisonKinds: { none: "なし", previous_period: "前期間", previous_year: "前年同期間" },
  currency: "通貨", generatedOn: "作成日 {date}", page: "{page} / {pages} ページ",
  disclaimer: "BillieWeather は家計の整理と概算のみを提供します。個別の金融・法律・税務アドバイスではありません。",
  sections: {
    executive_summary: "概要", income_expense: "収入と支出", income_sources: "収入源", spending_composition: "支出の内訳",
    cash_flow_history: "キャッシュフロー推移", net_worth_history: "純資産推移", assets_liabilities: "資産と負債", budget_vs_actual: "予算と実績",
    recurring_expenses: "定期的な支出", major_changes: "主な変化", merchant_analysis: "加盟店分析", transaction_register: "取引一覧", data_quality: "データ品質",
  },
  metrics: {
    total_income: "収入", total_spending: "支出", surplus: "黒字", cash_inflows: "現金流入", cash_outflows: "現金流出", net_cash_flow: "純キャッシュフロー",
    savings_rate: "貯蓄率", transaction_count: "取引数", average_transaction: "平均取引額", recurring_spending: "定期支出", budget_amount: "予算",
    budget_actual: "実績", budget_variance: "差異", assets: "資産", liabilities: "負債", net_worth: "純資産", project_revenue: "プロジェクト収益",
    project_expenses: "プロジェクト費用", project_profit: "プロジェクト利益",
  },
  dimensions: { date: "日付", category: "カテゴリ", merchant: "加盟店", account: "口座", institution: "金融機関", project: "プロジェクト", tag: "タグ", currency: "通貨", transaction_type: "種類", recurring: "定期", workspace: "ワークスペース" },
  comparisonColumn: "{label}（比較）", change: "増減", total: "合計", other: "その他", uncategorized: "未分類", value: "値", metric: "指標",
  transactionColumns: { date: "日付", description: "内容", merchant: "加盟店", category: "カテゴリ", account: "口座", amount: "金額", originalAmount: "元の金額", originalCurrency: "元の通貨", flow: "種類", project: "プロジェクト", tags: "タグ", recurring: "定期" },
  flows: { income: "収入", expense: "支出", transfer: "振替", excluded: "除外" },
  yes: "はい", no: "いいえ",
  sectionUnavailable: "選択したデータではこのセクションを表示できません。",
  chartUnavailable: "このエクスポートではグラフ画像を利用できないため、データを表で示します。",
  aiCommentary: "AI コメント", aiDisclosure: "{date} に AI（{layer}）がこのレポートの数値をもとに作成しました。数値の計算は AI が行っていません。",
  overlapping: "行が重複しているため（1 件に複数の値がある場合）、合計と一致しません。",
  incomplete: "一部の数値が不完全です。不明な値は — で示し、ゼロとしては数えません。",
  dataQuality: {
    title: "データ品質", complete: "このレポートにデータ品質の問題は見つかりませんでした。",
    missingRates: "{count} 件はその日付の為替レートがないため金額が不明で、ゼロとしては数えていません。",
    uncategorized: "{count} 件が未分類です。", truncated: "取引一覧が上限に達したため、一部の取引は表示されていません。",
    earliestData: "データは {date} から存在します。それ以前の履歴はありません。",
  },
  methodology: {
    title: "算出方法",
    paragraphs: [
      "数値は、BillieWeather の財務サービスが各取引を分類・評価した台帳のデータに基づきます。レポートはそれらを集計するだけで、取引の再分類や通貨換算は行いません。",
      "ご自身の口座間の振替は、収入にも支出にも数えません。返金はそのカテゴリの支出を減らします。",
      "外貨建ての取引は取引日の為替レートで換算します。レートがない場合は金額不明として — で示し、ゼロとはしません。",
      "残高は各月末時点で評価します。クレジットの利用限度額は負債ではなく、負債となるのは未払額のみです。",
    ],
    calculationVersion: "計算バージョン: {version}", provider: "データの取得元: {provider}",
    providers: { rails: "BillieWeather クラウド", local: "このデバイス" }, factsDigest: "データの指紋（SHA-256）: {digest}",
  },
  exchangeRates: { title: "為替レート", none: "通貨換算は必要ありませんでした。", columns: { from: "換算元", to: "換算先", rate: "レート", on: "日付", source: "出典" } },
  sheets: { summary: "概要", income: "収入", spending: "支出", cashFlow: "キャッシュフロー", balances: "資産と負債", transactions: "取引", data: "データ", methodology: "データ品質と算出方法" },
  charts: { incomeSpending: "月別の収入と支出", spendingComposition: "支出の内訳" },
  readme: {
    title: "レポートパッケージ", intro: "このパッケージは BillieWeather のレポートからエクスポートされました。", contents: "内容",
    files: { pdf: "閲覧・印刷用に整えたレポート。", xlsx: "レポートの数値・数式・グラフを含むブック。", csv: "レポートの表（CSV 形式）。", svg: "グラフ（拡大縮小可能な画像）。", definition: "レポート定義。レポートで再度開けます。", result: "計算された数値。", license: "フォントのライセンス。" },
  },
  notes: { missing_rates: "為替レートのない {count} 件は数えていません。", missing_balances: "残高不明の {count} 口座は数えていません。", truncated: "一覧は上限で打ち切られています。", no_budgets: "予算が設定されていません。", no_balances: "残高の履歴はありません。", no_recurring: "定期的な項目は見つかりませんでした。", overlapping: "行が重複しており、合計と一致しません。", conceptual: "概念的な表示で、実際の資金の流れではありません。" },
};

const KO: ExportLabelOverrides = {
  untitled: "보고서", allTime: "전체 기간", period: "기간", comparison: "비교",
  comparisonKinds: { none: "없음", previous_period: "이전 기간", previous_year: "전년 동기" },
  currency: "통화", generatedOn: "생성일 {date}", page: "{pages}쪽 중 {page}쪽",
  disclaimer: "BillieWeather는 재무 정리와 추정치만 제공합니다. 개인별 금융·법률·세무 자문이 아닙니다.",
  sections: {
    executive_summary: "요약", income_expense: "수입과 지출", income_sources: "수입원", spending_composition: "지출 구성",
    cash_flow_history: "현금 흐름 추이", net_worth_history: "순자산 추이", assets_liabilities: "자산과 부채", budget_vs_actual: "예산 대비 실적",
    recurring_expenses: "정기 지출", major_changes: "주요 변화", merchant_analysis: "가맹점 분석", transaction_register: "거래 내역", data_quality: "데이터 품질",
  },
  metrics: {
    total_income: "수입", total_spending: "지출", surplus: "흑자", cash_inflows: "현금 유입", cash_outflows: "현금 유출", net_cash_flow: "순현금흐름",
    savings_rate: "저축률", transaction_count: "거래 수", average_transaction: "평균 거래액", recurring_spending: "정기 지출", budget_amount: "예산",
    budget_actual: "실적", budget_variance: "차이", assets: "자산", liabilities: "부채", net_worth: "순자산", project_revenue: "프로젝트 수익",
    project_expenses: "프로젝트 비용", project_profit: "프로젝트 이익",
  },
  dimensions: { date: "날짜", category: "카테고리", merchant: "가맹점", account: "계좌", institution: "금융기관", project: "프로젝트", tag: "태그", currency: "통화", transaction_type: "유형", recurring: "정기", workspace: "워크스페이스" },
  comparisonColumn: "{label} (비교)", change: "변화", total: "합계", other: "기타", uncategorized: "미분류", value: "값", metric: "지표",
  transactionColumns: { date: "날짜", description: "내용", merchant: "가맹점", category: "카테고리", account: "계좌", amount: "금액", originalAmount: "원래 금액", originalCurrency: "원래 통화", flow: "유형", project: "프로젝트", tags: "태그", recurring: "정기" },
  flows: { income: "수입", expense: "지출", transfer: "이체", excluded: "제외" },
  yes: "예", no: "아니요",
  sectionUnavailable: "선택한 데이터로는 이 섹션을 표시할 수 없습니다.",
  chartUnavailable: "이 내보내기에서는 차트 이미지를 사용할 수 없어 데이터를 표로 표시합니다.",
  aiCommentary: "AI 코멘트", aiDisclosure: "{date}에 AI({layer})가 이 보고서의 수치를 바탕으로 작성했습니다. 수치는 AI가 계산하지 않았습니다.",
  overlapping: "행이 겹치므로(한 항목에 여러 값이 있을 수 있음) 합계와 일치하지 않습니다.",
  incomplete: "일부 수치가 불완전합니다. 알 수 없는 값은 —로 표시하며 0으로 계산하지 않습니다.",
  dataQuality: {
    title: "데이터 품질", complete: "이 보고서에서 데이터 품질 문제가 발견되지 않았습니다.",
    missingRates: "{count}건은 해당 날짜의 환율이 없어 금액을 알 수 없으며 0으로 계산하지 않았습니다.",
    uncategorized: "{count}건이 미분류입니다.", truncated: "거래 목록이 한도에 도달하여 일부 거래가 표시되지 않습니다.",
    earliestData: "데이터는 {date}부터 있습니다. 그 이전 기록은 없습니다.",
  },
  methodology: {
    title: "산출 방법",
    paragraphs: [
      "수치는 BillieWeather 재무 서비스가 각 거래를 분류하고 평가한 장부 데이터에서 나옵니다. 보고서는 이를 묶고 합산할 뿐 거래를 다시 분류하거나 통화를 직접 환산하지 않습니다.",
      "본인 계좌 간 이체는 수입이나 지출로 계산하지 않습니다. 환불은 해당 카테고리의 지출을 줄입니다.",
      "외화 거래는 거래일의 환율로 환산합니다. 환율이 없으면 금액을 알 수 없으므로 —로 표시하며 0으로 처리하지 않습니다.",
      "잔액은 매월 말 기준으로 평가합니다. 신용 한도는 부채가 아니며 갚아야 할 금액만 부채입니다.",
    ],
    calculationVersion: "계산 버전: {version}", provider: "데이터 출처: {provider}",
    providers: { rails: "BillieWeather 클라우드", local: "이 기기" }, factsDigest: "데이터 지문(SHA-256): {digest}",
  },
  exchangeRates: { title: "환율", none: "통화 환산이 필요하지 않았습니다.", columns: { from: "기준", to: "대상", rate: "환율", on: "날짜", source: "출처" } },
  sheets: { summary: "요약", income: "수입", spending: "지출", cashFlow: "현금 흐름", balances: "자산과 부채", transactions: "거래", data: "데이터", methodology: "데이터 품질과 산출 방법" },
  charts: { incomeSpending: "월별 수입과 지출", spendingComposition: "지출 구성" },
  readme: {
    title: "보고서 패키지", intro: "이 패키지는 BillieWeather 보고서에서 내보냈습니다.", contents: "구성",
    files: { pdf: "읽기와 인쇄용 보고서.", xlsx: "보고서 수치, 수식, 차트가 담긴 통합 문서.", csv: "보고서의 표(CSV).", svg: "차트(확장 가능한 이미지).", definition: "보고서 정의. 보고서에서 다시 열 수 있습니다.", result: "계산된 수치.", license: "글꼴 라이선스." },
  },
  notes: { missing_rates: "환율이 없는 {count}건은 계산하지 않았습니다.", missing_balances: "잔액을 알 수 없는 {count}개 계좌는 계산하지 않았습니다.", truncated: "목록이 한도에서 잘렸습니다.", no_budgets: "설정된 예산이 없습니다.", no_balances: "잔액 기록이 없습니다.", no_recurring: "정기 항목이 없습니다.", overlapping: "행이 겹쳐 합계와 일치하지 않습니다.", conceptual: "실제 자금 흐름이 아닌 개념적 보기입니다." },
};

const ZH_CN: ExportLabelOverrides = {
  untitled: "报告", allTime: "全部时间", period: "期间", comparison: "对比",
  comparisonKinds: { none: "无", previous_period: "上一期间", previous_year: "去年同期" },
  currency: "货币", generatedOn: "生成于 {date}", page: "第 {page} 页，共 {pages} 页",
  disclaimer: "BillieWeather 仅提供财务整理与估算，不构成个性化的财务、法律或税务建议。",
  sections: {
    executive_summary: "执行摘要", income_expense: "收入与支出", income_sources: "收入来源", spending_composition: "支出构成",
    cash_flow_history: "现金流历史", net_worth_history: "净资产历史", assets_liabilities: "资产与负债", budget_vs_actual: "预算与实际",
    recurring_expenses: "周期性支出", major_changes: "主要变化", merchant_analysis: "商户分析", transaction_register: "交易明细", data_quality: "数据质量",
  },
  metrics: {
    total_income: "收入", total_spending: "支出", surplus: "结余", cash_inflows: "现金流入", cash_outflows: "现金流出", net_cash_flow: "净现金流",
    savings_rate: "储蓄率", transaction_count: "交易笔数", average_transaction: "平均交易额", recurring_spending: "周期性支出", budget_amount: "预算",
    budget_actual: "实际", budget_variance: "差异", assets: "资产", liabilities: "负债", net_worth: "净资产", project_revenue: "项目收入",
    project_expenses: "项目费用", project_profit: "项目利润",
  },
  dimensions: { date: "日期", category: "类别", merchant: "商户", account: "账户", institution: "机构", project: "项目", tag: "标签", currency: "货币", transaction_type: "类型", recurring: "周期性", workspace: "工作区" },
  comparisonColumn: "{label}（对比）", change: "变化", total: "合计", other: "其他", uncategorized: "未分类", value: "数值", metric: "指标",
  transactionColumns: { date: "日期", description: "描述", merchant: "商户", category: "类别", account: "账户", amount: "金额", originalAmount: "原始金额", originalCurrency: "原始货币", flow: "类型", project: "项目", tags: "标签", recurring: "周期性" },
  flows: { income: "收入", expense: "支出", transfer: "转账", excluded: "已排除" },
  yes: "是", no: "否",
  sectionUnavailable: "所选数据无法生成此部分。",
  chartUnavailable: "此导出中没有图表图像，数据以表格形式显示。",
  aiCommentary: "AI 评述", aiDisclosure: "由 AI（{layer}）于 {date} 根据本报告的数字撰写；数字并非由 AI 计算。",
  overlapping: "各行存在重叠（一笔记录可有多个取值），因此相加不等于合计。",
  incomplete: "部分数字不完整；未知值显示为 —，不计为零。",
  dataQuality: {
    title: "数据质量", complete: "本报告未发现数据质量问题。",
    missingRates: "{count} 笔记录在其日期没有汇率，金额未知，不计为零。",
    uncategorized: "{count} 笔记录未分类。", truncated: "交易列表已达上限，部分记录未列出。",
    earliestData: "数据自 {date} 起可用，此前没有历史记录。",
  },
  methodology: {
    title: "计算方法",
    paragraphs: [
      "数字来自您的账本，由 BillieWeather 财务服务对每笔记录进行分类和估值。报告只对这些数字进行分组和汇总，从不重新分类记录，也不自行换算货币。",
      "您自己账户之间的转账从不计入收入或支出。退款会减少其所属类别的支出。",
      "外币记录按记录当日的汇率换算。没有可用汇率时金额为未知，显示为 —，从不视为零。",
      "余额按每月月末估值。信用额度不是负债，只有欠款才是负债。",
    ],
    calculationVersion: "计算版本：{version}", provider: "数据来源：{provider}",
    providers: { rails: "BillieWeather 云端", local: "本设备" }, factsDigest: "数据指纹（SHA-256）：{digest}",
  },
  exchangeRates: { title: "汇率", none: "无需货币换算。", columns: { from: "原币", to: "目标币", rate: "汇率", on: "日期", source: "来源" } },
  sheets: { summary: "摘要", income: "收入", spending: "支出", cashFlow: "现金流", balances: "资产与负债", transactions: "交易", data: "数据", methodology: "数据质量与计算方法" },
  charts: { incomeSpending: "月度收入与支出", spendingComposition: "支出构成" },
  readme: {
    title: "报告文件包", intro: "此文件包导出自 BillieWeather 报告。", contents: "内容",
    files: { pdf: "适合阅读和打印的报告。", xlsx: "包含报告数字、公式和图表的工作簿。", csv: "报告中的一张表（逗号分隔值）。", svg: "一张图表（可缩放图像）。", definition: "报告定义，可在报告中再次打开。", result: "计算出的数字。", license: "字体许可证。" },
  },
  notes: { missing_rates: "{count} 笔没有汇率的记录未计入。", missing_balances: "{count} 个余额未知的账户未计入。", truncated: "列表已截断至上限。", no_budgets: "尚未设置预算。", no_balances: "没有余额历史。", no_recurring: "未找到周期性项目。", overlapping: "各行存在重叠，相加不等于合计。", conceptual: "概念视图，并非实际资金流动。" },
};

const ZH_TW: ExportLabelOverrides = {
  untitled: "報告", allTime: "全部時間", period: "期間", comparison: "比較",
  comparisonKinds: { none: "無", previous_period: "上一期間", previous_year: "去年同期" },
  currency: "貨幣", generatedOn: "產生於 {date}", page: "第 {page} 頁，共 {pages} 頁",
  disclaimer: "BillieWeather 僅提供財務整理與估算，不構成個人化的財務、法律或稅務建議。",
  sections: {
    executive_summary: "摘要", income_expense: "收入與支出", income_sources: "收入來源", spending_composition: "支出組成",
    cash_flow_history: "現金流歷史", net_worth_history: "淨資產歷史", assets_liabilities: "資產與負債", budget_vs_actual: "預算與實際",
    recurring_expenses: "定期支出", major_changes: "主要變化", merchant_analysis: "商家分析", transaction_register: "交易明細", data_quality: "資料品質",
  },
  metrics: {
    total_income: "收入", total_spending: "支出", surplus: "結餘", cash_inflows: "現金流入", cash_outflows: "現金流出", net_cash_flow: "淨現金流",
    savings_rate: "儲蓄率", transaction_count: "交易筆數", average_transaction: "平均交易額", recurring_spending: "定期支出", budget_amount: "預算",
    budget_actual: "實際", budget_variance: "差異", assets: "資產", liabilities: "負債", net_worth: "淨資產", project_revenue: "專案收入",
    project_expenses: "專案費用", project_profit: "專案利潤",
  },
  dimensions: { date: "日期", category: "類別", merchant: "商家", account: "帳戶", institution: "機構", project: "專案", tag: "標籤", currency: "貨幣", transaction_type: "類型", recurring: "定期", workspace: "工作區" },
  comparisonColumn: "{label}（比較）", change: "變化", total: "合計", other: "其他", uncategorized: "未分類", value: "數值", metric: "指標",
  transactionColumns: { date: "日期", description: "描述", merchant: "商家", category: "類別", account: "帳戶", amount: "金額", originalAmount: "原始金額", originalCurrency: "原始貨幣", flow: "類型", project: "專案", tags: "標籤", recurring: "定期" },
  flows: { income: "收入", expense: "支出", transfer: "轉帳", excluded: "已排除" },
  yes: "是", no: "否",
  sectionUnavailable: "所選資料無法產生此部分。",
  chartUnavailable: "此匯出中沒有圖表影像，資料以表格顯示。",
  aiCommentary: "AI 評述", aiDisclosure: "由 AI（{layer}）於 {date} 根據本報告的數字撰寫；數字並非由 AI 計算。",
  overlapping: "各列有重疊（一筆紀錄可有多個值），因此相加不等於合計。",
  incomplete: "部分數字不完整；未知值顯示為 —，不計為零。",
  dataQuality: {
    title: "資料品質", complete: "本報告未發現資料品質問題。",
    missingRates: "{count} 筆紀錄在其日期沒有匯率，金額未知，不計為零。",
    uncategorized: "{count} 筆紀錄未分類。", truncated: "交易清單已達上限，部分紀錄未列出。",
    earliestData: "資料自 {date} 起可用，此前沒有歷史紀錄。",
  },
  methodology: {
    title: "計算方法",
    paragraphs: [
      "數字來自您的帳本，由 BillieWeather 財務服務對每筆紀錄進行分類與估值。報告只對這些數字分組與加總，從不重新分類紀錄，也不自行換算貨幣。",
      "您自己帳戶之間的轉帳從不計入收入或支出。退款會減少其所屬類別的支出。",
      "外幣紀錄按紀錄當日的匯率換算。沒有可用匯率時金額為未知，顯示為 —，從不視為零。",
      "餘額按每月月底估值。信用額度不是負債，只有欠款才是負債。",
    ],
    calculationVersion: "計算版本：{version}", provider: "資料來源：{provider}",
    providers: { rails: "BillieWeather 雲端", local: "本裝置" }, factsDigest: "資料指紋（SHA-256）：{digest}",
  },
  exchangeRates: { title: "匯率", none: "無需貨幣換算。", columns: { from: "原幣", to: "目標幣", rate: "匯率", on: "日期", source: "來源" } },
  sheets: { summary: "摘要", income: "收入", spending: "支出", cashFlow: "現金流", balances: "資產與負債", transactions: "交易", data: "資料", methodology: "資料品質與計算方法" },
  charts: { incomeSpending: "每月收入與支出", spendingComposition: "支出組成" },
  readme: {
    title: "報告檔案包", intro: "此檔案包匯出自 BillieWeather 報告。", contents: "內容",
    files: { pdf: "適合閱讀與列印的報告。", xlsx: "包含報告數字、公式與圖表的活頁簿。", csv: "報告中的一張表（逗號分隔值）。", svg: "一張圖表（可縮放影像）。", definition: "報告定義，可在報告中再次開啟。", result: "計算出的數字。", license: "字型授權。" },
  },
  notes: { missing_rates: "{count} 筆沒有匯率的紀錄未計入。", missing_balances: "{count} 個餘額未知的帳戶未計入。", truncated: "清單已截斷至上限。", no_budgets: "尚未設定預算。", no_balances: "沒有餘額歷史。", no_recurring: "未找到定期項目。", overlapping: "各列有重疊，相加不等於合計。", conceptual: "概念檢視，並非實際資金流動。" },
};

const OVERRIDES: Record<ExportLocale, ExportLabelOverrides> = { en: {}, es: ES, ja: JA, ko: KO, "zh-CN": ZH_CN, "zh-TW": ZH_TW };

function merge<T>(base: T, over: unknown): T {
  if (over === undefined || over === null) return base;
  if (Array.isArray(base) || typeof base !== "object" || base === null) return over as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(over as Record<string, unknown>)) out[key] = value === undefined ? out[key] : merge(out[key], value);
  return out as T;
}

/** The closest export locale for a BCP 47 tag ("zh-Hant-TW" → zh-TW, "zh" → zh-CN, "es-MX" → es, else en). */
export function exportLocale(tag: string | undefined | null): ExportLocale {
  const value = (tag ?? "en").replace("_", "-");
  if ((EXPORT_LOCALES as readonly string[]).includes(value)) return value as ExportLocale;
  const lower = value.toLowerCase();
  if (lower.startsWith("zh")) return /hant|tw|hk|mo/.test(lower) ? "zh-TW" : "zh-CN";
  const base = lower.split("-")[0];
  return (EXPORT_LOCALES as readonly string[]).includes(base) ? (base as ExportLocale) : "en";
}

export function exportLabels(locale: string, overrides?: ExportLabelOverrides): ExportLabels {
  return merge(merge(EN, OVERRIDES[exportLocale(locale)]), overrides);
}

/** "{name}" placeholders → values. Missing params stay visible rather than silently vanishing. */
export function fill(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in params ? String(params[key]) : match));
}
