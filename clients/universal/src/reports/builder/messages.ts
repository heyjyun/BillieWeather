// Report Builder strings in the six app locales (en, es, ja, ko, zh-CN, zh-TW). Kept beside the Builder so
// they do not collide with the Studio's shared i18n. Every locale has every key (the type enforces it).
import type { studio } from "@billie/reporting";

type Labels<K extends string> = Record<K, string>;

export interface BuilderMessages {
  ui: Labels<
    | "title" | "modeManual" | "modeAi" | "modes" | "start" | "fromTemplate" | "fromScratch" | "template" | "useTemplate" | "untitled"
    | "settings" | "reportTitle" | "reportDescription" | "period" | "start_date" | "end_date" | "comparison" | "currency" | "currencyBase"
    | "advanced" | "filters" | "addFilter" | "removeFilter" | "filterDimension" | "filterOp" | "include" | "exclude" | "filterValues"
    | "canvas" | "emptyCanvas" | "addBlock" | "blockType" | "add" | "moveUp" | "moveDown" | "duplicate" | "delete" | "edit" | "dragHandle"
    | "width" | "moved" | "added" | "deleted" | "duplicated" | "resized" | "inspector" | "showInspector" | "hideInspector" | "noSelection"
    | "blockTitle" | "blockDescription" | "text" | "headingLevel" | "metrics" | "dimension" | "secondDimension" | "none" | "granularity"
    | "categoryLevel" | "levelTop" | "levelSecond" | "levelLeaf" | "visualization" | "unavailableBecause" | "sortBy" | "sortValue" | "sortLabel"
    | "sortDesc" | "sortAsc" | "topN" | "foldOther" | "showComparison" | "rows" | "section" | "aiPlaceholderBlock" | "legend" | "dataLabels"
    | "normalize" | "normalizeNone" | "normalizePercent" | "normalizeIndex" | "conceptual" | "editMode" | "previewMode" | "view"
    | "previewUnavailable" | "computing" | "previewError" | "save" | "saveTemplate" | "saving" | "saved" | "conflict" | "saveCopy"
    | "invalid" | "saveFailed" | "export" | "exportFormat" | "exportBlock" | "exportUnavailable" | "exportFailed" | "exportSaved"
    | "exportCancelled" | "exportNeedsResult" | "aiPrompt" | "aiPlaceholder" | "aiBuild" | "aiWorking" | "aiWhy" | "aiLoaded"
    | "aiNoMatch" | "aiInvalid" | "aiDiscard" | "aiFailed" | "explorer" | "explorerHelp" | "addToReport" | "issue" | "actions" | "blockIssues"
    | "chartType" | "blockActions" | "position"
  >;
  levels: Labels<"0" | "1" | "2" | "3">;
  reasons: Labels<string>;
  metrics: Labels<studio.MetricId>;
  dimensions: Labels<studio.DimensionId>;
  visualizations: Labels<studio.VisualizationId>;
  blocks: Labels<studio.BlockType>;
  sections: Labels<studio.SectionId>;
  presets: Labels<studio.PeriodPresetId>;
  comparisons: Labels<studio.ComparisonKind>;
  granularities: Labels<studio.Granularity>;
  widths: Labels<studio.BlockWidth>;
}

const en: BuilderMessages = {
  ui: {
    title: "Report Builder", modeManual: "Manual Builder", modeAi: "Build with AI", modes: "Creation mode", start: "Start a report",
    fromTemplate: "Start from a template", fromScratch: "Start from scratch", template: "Template", useTemplate: "Use template", untitled: "Untitled report",
    settings: "Report settings", reportTitle: "Title", reportDescription: "Description", period: "Date range", start_date: "Start", end_date: "End",
    comparison: "Comparison", currency: "Currency", currencyBase: "Reporting currency", advanced: "Advanced settings", filters: "Report filters",
    addFilter: "Add filter", removeFilter: "Remove filter", filterDimension: "Filter by", filterOp: "Rule", include: "Include only", exclude: "Exclude",
    filterValues: "Values (comma-separated)", canvas: "Report canvas", emptyCanvas: "This report has no blocks yet. Add one to begin.",
    addBlock: "Add block", blockType: "Block type", add: "Add", moveUp: "Move up", moveDown: "Move down", duplicate: "Duplicate", delete: "Delete",
    edit: "Edit", dragHandle: "Drag to reorder", width: "Width", moved: "{title} moved to position {position} of {count}.", added: "{title} added.",
    deleted: "{title} deleted.", duplicated: "{title} duplicated.", resized: "{title} width: {width}.", inspector: "Block inspector",
    showInspector: "Show inspector", hideInspector: "Hide inspector", noSelection: "Select a block to edit it.", blockTitle: "Block title",
    blockDescription: "Description or annotation", text: "Text", headingLevel: "Heading level", metrics: "Metrics", dimension: "Group by",
    secondDimension: "Split by", none: "None", granularity: "Time grouping", categoryLevel: "Category level", levelTop: "Top level",
    levelSecond: "Second level", levelLeaf: "As booked", visualization: "Visualization", unavailableBecause: "Unavailable: {reason}",
    sortBy: "Sort", sortValue: "By value", sortLabel: "By label", sortDesc: "Descending", sortAsc: "Ascending", topN: "Show top",
    foldOther: "Group the rest as Other", showComparison: "Show comparison", rows: "Rows", section: "Section",
    aiPlaceholderBlock: "AI commentary is written from the finished result only when you ask for it in the report view.",
    legend: "Legend", dataLabels: "Data labels", normalize: "Normalize", normalizeNone: "None", normalizePercent: "Percent of total",
    normalizeIndex: "Index to maximum", conceptual: "Conceptual allocation view", editMode: "Edit", previewMode: "Print preview", view: "View",
    previewUnavailable: "Figures appear here once the report has been computed.", computing: "Computing…", previewError: "The preview could not be computed.",
    save: "Save report", saveTemplate: "Save as template", saving: "Saving…", saved: "Saved.",
    conflict: "This report was changed elsewhere since you opened it. Your changes were not saved. Save them as a copy, or reopen the report.",
    saveCopy: "Save as copy", invalid: "Fix the problems marked in the report before saving.", saveFailed: "The report could not be saved.",
    export: "Export", exportFormat: "Format", exportBlock: "Export block", exportUnavailable: "Export is not available here yet.",
    exportFailed: "The export failed.", exportSaved: "Exported.", exportCancelled: "Export cancelled.", exportNeedsResult: "Preview the report before exporting it.",
    aiPrompt: "Describe the report you want", aiPlaceholder: "For example: spending by category for the last 6 months as a donut chart",
    aiBuild: "Build report", aiWorking: "Building…", aiWhy: "Why: {reason}", aiLoaded: "Loaded into the Manual Builder. Everything is editable.",
    aiNoMatch: "No existing template or composition matches, and AI generation is not available here.",
    aiInvalid: "The generated definition did not pass validation, so it was not used.", aiDiscard: "Discard", aiFailed: "AI generation failed. Nothing was changed.",
    explorer: "Visual Explorer", explorerHelp: "Pick a metric and a dimension, then switch chart types live.", addToReport: "Add to report",
    issue: "{code} ({path})", actions: "Report actions", blockIssues: "Problems in this block", chartType: "Chart type", blockActions: "Actions for {title}",
    position: "Position {position} of {count}",
  },
  levels: {
    "0": "Level 0 — matched an existing template or command", "1": "Level 1 — composed from registered metrics and dimensions",
    "2": "Level 2 — generated by Billie AI, then validated", "3": "Level 3 — not supported yet",
  },
  reasons: {
    unknown_visualization: "unknown chart type", dimension_count: "needs a different number of dimensions", metric_count: "needs a different number of metrics",
    needs_ordered_dimension: "needs an ordered dimension such as date", needs_daily_granularity: "needs daily time grouping",
    mixed_units: "cannot mix money, percentages and counts", mixed_units_need_normalization: "mixed units need normalization",
    composition_needs_nonnegative_parts: "parts of a whole must be nonnegative flows", composition_overlapping_dimension: "overlapping groups (tags) cannot be parts of a whole",
    composition_over_time: "parts of a whole cannot be spread over time", stack_needs_additive_metric: "stacking needs additive metrics",
    stack_overlapping_dimension: "cannot stack overlapping groups (tags)", waterfall_needs_flow_metric: "a waterfall must reconcile flows, not balances",
    scatter_needs_numeric_metrics: "needs numeric metrics", sankey_needs_category_or_account: "flows need categories or accounts",
  },
  metrics: {
    total_income: "Total income", total_spending: "Total spending", surplus: "Surplus", cash_inflows: "Cash inflows", cash_outflows: "Cash outflows",
    net_cash_flow: "Net cash flow", savings_rate: "Savings rate", transaction_count: "Transaction count", average_transaction: "Average transaction",
    recurring_spending: "Recurring spending", budget_amount: "Budgeted", budget_actual: "Budget actual", budget_variance: "Budget variance",
    assets: "Assets", liabilities: "Liabilities", net_worth: "Net worth", project_revenue: "Project revenue", project_expenses: "Project expenses",
    project_profit: "Project profit",
  },
  dimensions: {
    date: "Date", category: "Category", merchant: "Merchant", account: "Account", institution: "Institution", project: "Project", tag: "Tag",
    currency: "Currency", transaction_type: "Transaction type", recurring: "Recurring", workspace: "Workspace",
  },
  visualizations: {
    bar: "Bar", bar_horizontal: "Horizontal bar", bar_grouped: "Grouped bar", bar_stacked: "Stacked bar", bar_stacked_100: "100% stacked bar",
    line: "Line", area: "Area", area_stacked: "Stacked area", pie: "Pie", donut: "Donut", treemap: "Treemap", waterfall: "Waterfall",
    calendar_heatmap: "Calendar heatmap", matrix_heatmap: "Matrix heatmap", sankey: "Sankey", scatter: "Scatter", radar: "Radar", table: "Table",
    pivot: "Pivot table", kpi: "KPI",
  },
  blocks: {
    heading: "Heading", text: "Text", divider: "Divider", metric: "Metrics", chart: "Chart", table: "Table", pivot: "Pivot table",
    transactions: "Transactions", section: "Standard section", ai_commentary: "AI commentary",
  },
  sections: {
    executive_summary: "Executive summary", income_expense: "Income and expenses", income_sources: "Income sources", spending_composition: "Spending composition",
    cash_flow_history: "Cash flow history", net_worth_history: "Net worth history", assets_liabilities: "Assets and liabilities",
    budget_vs_actual: "Budget versus actual", recurring_expenses: "Recurring expenses", major_changes: "Major changes", merchant_analysis: "Merchant analysis",
    transaction_register: "Transaction register", data_quality: "Data quality",
  },
  presets: {
    this_month: "This month", last_month: "Last month", last_3_months: "Last 3 months", last_6_months: "Last 6 months", last_12_months: "Last 12 months",
    year_to_date: "Year to date", last_year: "Last year", all_time: "All time", custom: "Custom range",
  },
  comparisons: { none: "No comparison", previous_period: "Previous period", previous_year: "Same period last year" },
  granularities: { day: "Day", week: "Week", month: "Month", quarter: "Quarter", year: "Year" },
  widths: { full: "Full", half: "Half", third: "Third" },
};

const es: BuilderMessages = {
  ui: {
    title: "Generador de informes", modeManual: "Generador manual", modeAi: "Crear con IA", modes: "Modo de creación", start: "Empezar un informe",
    fromTemplate: "Empezar desde una plantilla", fromScratch: "Empezar desde cero", template: "Plantilla", useTemplate: "Usar plantilla", untitled: "Informe sin título",
    settings: "Ajustes del informe", reportTitle: "Título", reportDescription: "Descripción", period: "Periodo", start_date: "Inicio", end_date: "Fin",
    comparison: "Comparación", currency: "Moneda", currencyBase: "Moneda de informes", advanced: "Ajustes avanzados", filters: "Filtros del informe",
    addFilter: "Añadir filtro", removeFilter: "Quitar filtro", filterDimension: "Filtrar por", filterOp: "Regla", include: "Incluir solo", exclude: "Excluir",
    filterValues: "Valores (separados por comas)", canvas: "Lienzo del informe", emptyCanvas: "Este informe aún no tiene bloques. Añade uno para empezar.",
    addBlock: "Añadir bloque", blockType: "Tipo de bloque", add: "Añadir", moveUp: "Subir", moveDown: "Bajar", duplicate: "Duplicar", delete: "Eliminar",
    edit: "Editar", dragHandle: "Arrastra para reordenar", width: "Ancho", moved: "{title} movido a la posición {position} de {count}.", added: "{title} añadido.",
    deleted: "{title} eliminado.", duplicated: "{title} duplicado.", resized: "Ancho de {title}: {width}.", inspector: "Inspector de bloque",
    showInspector: "Mostrar inspector", hideInspector: "Ocultar inspector", noSelection: "Selecciona un bloque para editarlo.", blockTitle: "Título del bloque",
    blockDescription: "Descripción o anotación", text: "Texto", headingLevel: "Nivel de encabezado", metrics: "Métricas", dimension: "Agrupar por",
    secondDimension: "Dividir por", none: "Ninguno", granularity: "Agrupación temporal", categoryLevel: "Nivel de categoría", levelTop: "Nivel superior",
    levelSecond: "Segundo nivel", levelLeaf: "Como se registró", visualization: "Visualización", unavailableBecause: "No disponible: {reason}",
    sortBy: "Orden", sortValue: "Por valor", sortLabel: "Por etiqueta", sortDesc: "Descendente", sortAsc: "Ascendente", topN: "Mostrar los primeros",
    foldOther: "Agrupar el resto como Otros", showComparison: "Mostrar comparación", rows: "Filas", section: "Sección",
    aiPlaceholderBlock: "El comentario de IA se redacta a partir del resultado final solo cuando lo pides en la vista del informe.",
    legend: "Leyenda", dataLabels: "Etiquetas de datos", normalize: "Normalizar", normalizeNone: "Ninguna", normalizePercent: "Porcentaje del total",
    normalizeIndex: "Índice respecto al máximo", conceptual: "Vista conceptual de asignación", editMode: "Editar", previewMode: "Vista de impresión", view: "Vista",
    previewUnavailable: "Las cifras aparecerán aquí cuando se haya calculado el informe.", computing: "Calculando…", previewError: "No se pudo calcular la vista previa.",
    save: "Guardar informe", saveTemplate: "Guardar como plantilla", saving: "Guardando…", saved: "Guardado.",
    conflict: "Este informe cambió en otro lugar desde que lo abriste. Tus cambios no se guardaron. Guárdalos como copia o vuelve a abrir el informe.",
    saveCopy: "Guardar como copia", invalid: "Corrige los problemas marcados en el informe antes de guardar.", saveFailed: "No se pudo guardar el informe.",
    export: "Exportar", exportFormat: "Formato", exportBlock: "Exportar bloque", exportUnavailable: "La exportación aún no está disponible aquí.",
    exportFailed: "La exportación falló.", exportSaved: "Exportado.", exportCancelled: "Exportación cancelada.", exportNeedsResult: "Previsualiza el informe antes de exportarlo.",
    aiPrompt: "Describe el informe que quieres", aiPlaceholder: "Por ejemplo: gastos por categoría de los últimos 6 meses en gráfico de anillo",
    aiBuild: "Crear informe", aiWorking: "Creando…", aiWhy: "Motivo: {reason}", aiLoaded: "Cargado en el Generador manual. Todo es editable.",
    aiNoMatch: "Ninguna plantilla ni composición coincide, y la generación con IA no está disponible aquí.",
    aiInvalid: "La definición generada no superó la validación, así que no se usó.", aiDiscard: "Descartar", aiFailed: "La generación con IA falló. No se cambió nada.",
    explorer: "Explorador visual", explorerHelp: "Elige una métrica y una dimensión y cambia el tipo de gráfico al instante.", addToReport: "Añadir al informe",
    issue: "{code} ({path})", actions: "Acciones del informe", blockIssues: "Problemas en este bloque", chartType: "Tipo de gráfico", blockActions: "Acciones de {title}",
    position: "Posición {position} de {count}",
  },
  levels: {
    "0": "Nivel 0 — coincide con una plantilla o comando existente", "1": "Nivel 1 — compuesto con métricas y dimensiones registradas",
    "2": "Nivel 2 — generado por Billie AI y validado", "3": "Nivel 3 — aún no compatible",
  },
  reasons: {
    unknown_visualization: "tipo de gráfico desconocido", dimension_count: "necesita otro número de dimensiones", metric_count: "necesita otro número de métricas",
    needs_ordered_dimension: "necesita una dimensión ordenada, como la fecha", needs_daily_granularity: "necesita agrupación diaria",
    mixed_units: "no puede mezclar importes, porcentajes y recuentos", mixed_units_need_normalization: "las unidades mixtas requieren normalización",
    composition_needs_nonnegative_parts: "las partes de un total deben ser flujos no negativos", composition_overlapping_dimension: "los grupos solapados (etiquetas) no pueden ser partes de un total",
    composition_over_time: "las partes de un total no se reparten en el tiempo", stack_needs_additive_metric: "apilar requiere métricas aditivas",
    stack_overlapping_dimension: "no se pueden apilar grupos solapados (etiquetas)", waterfall_needs_flow_metric: "una cascada concilia flujos, no saldos",
    scatter_needs_numeric_metrics: "necesita métricas numéricas", sankey_needs_category_or_account: "los flujos necesitan categorías o cuentas",
  },
  metrics: {
    total_income: "Ingresos totales", total_spending: "Gastos totales", surplus: "Superávit", cash_inflows: "Entradas de efectivo", cash_outflows: "Salidas de efectivo",
    net_cash_flow: "Flujo de caja neto", savings_rate: "Tasa de ahorro", transaction_count: "Número de transacciones", average_transaction: "Transacción media",
    recurring_spending: "Gastos recurrentes", budget_amount: "Presupuestado", budget_actual: "Real del presupuesto", budget_variance: "Desviación del presupuesto",
    assets: "Activos", liabilities: "Pasivos", net_worth: "Patrimonio neto", project_revenue: "Ingresos del proyecto", project_expenses: "Gastos del proyecto",
    project_profit: "Beneficio del proyecto",
  },
  dimensions: {
    date: "Fecha", category: "Categoría", merchant: "Comercio", account: "Cuenta", institution: "Entidad", project: "Proyecto", tag: "Etiqueta",
    currency: "Moneda", transaction_type: "Tipo de transacción", recurring: "Recurrente", workspace: "Espacio de trabajo",
  },
  visualizations: {
    bar: "Barras", bar_horizontal: "Barras horizontales", bar_grouped: "Barras agrupadas", bar_stacked: "Barras apiladas", bar_stacked_100: "Barras apiladas al 100 %",
    line: "Líneas", area: "Área", area_stacked: "Áreas apiladas", pie: "Circular", donut: "Anillo", treemap: "Mapa de árbol", waterfall: "Cascada",
    calendar_heatmap: "Mapa de calor de calendario", matrix_heatmap: "Mapa de calor matricial", sankey: "Sankey", scatter: "Dispersión", radar: "Radar", table: "Tabla",
    pivot: "Tabla dinámica", kpi: "KPI",
  },
  blocks: {
    heading: "Encabezado", text: "Texto", divider: "Separador", metric: "Métricas", chart: "Gráfico", table: "Tabla", pivot: "Tabla dinámica",
    transactions: "Transacciones", section: "Sección estándar", ai_commentary: "Comentario de IA",
  },
  sections: {
    executive_summary: "Resumen ejecutivo", income_expense: "Ingresos y gastos", income_sources: "Fuentes de ingresos", spending_composition: "Composición del gasto",
    cash_flow_history: "Historial de flujo de caja", net_worth_history: "Historial del patrimonio neto", assets_liabilities: "Activos y pasivos",
    budget_vs_actual: "Presupuesto frente a real", recurring_expenses: "Gastos recurrentes", major_changes: "Cambios importantes", merchant_analysis: "Análisis de comercios",
    transaction_register: "Registro de transacciones", data_quality: "Calidad de los datos",
  },
  presets: {
    this_month: "Este mes", last_month: "Mes pasado", last_3_months: "Últimos 3 meses", last_6_months: "Últimos 6 meses", last_12_months: "Últimos 12 meses",
    year_to_date: "En lo que va de año", last_year: "Año pasado", all_time: "Todo el historial", custom: "Rango personalizado",
  },
  comparisons: { none: "Sin comparación", previous_period: "Periodo anterior", previous_year: "Mismo periodo del año pasado" },
  granularities: { day: "Día", week: "Semana", month: "Mes", quarter: "Trimestre", year: "Año" },
  widths: { full: "Completo", half: "Mitad", third: "Tercio" },
};

const ja: BuilderMessages = {
  ui: {
    title: "レポートビルダー", modeManual: "手動ビルダー", modeAi: "AIで作成", modes: "作成モード", start: "レポートを開始",
    fromTemplate: "テンプレートから開始", fromScratch: "白紙から開始", template: "テンプレート", useTemplate: "テンプレートを使用", untitled: "無題のレポート",
    settings: "レポート設定", reportTitle: "タイトル", reportDescription: "説明", period: "期間", start_date: "開始", end_date: "終了",
    comparison: "比較", currency: "通貨", currencyBase: "レポート通貨", advanced: "詳細設定", filters: "レポートフィルター",
    addFilter: "フィルターを追加", removeFilter: "フィルターを削除", filterDimension: "絞り込み対象", filterOp: "条件", include: "次のみ含める", exclude: "除外",
    filterValues: "値（カンマ区切り）", canvas: "レポートキャンバス", emptyCanvas: "このレポートにはまだブロックがありません。ブロックを追加してください。",
    addBlock: "ブロックを追加", blockType: "ブロックの種類", add: "追加", moveUp: "上へ移動", moveDown: "下へ移動", duplicate: "複製", delete: "削除",
    edit: "編集", dragHandle: "ドラッグして並べ替え", width: "幅", moved: "{title}を{count}件中{position}番目に移動しました。", added: "{title}を追加しました。",
    deleted: "{title}を削除しました。", duplicated: "{title}を複製しました。", resized: "{title}の幅：{width}。", inspector: "ブロックインスペクター",
    showInspector: "インスペクターを表示", hideInspector: "インスペクターを隠す", noSelection: "編集するブロックを選択してください。", blockTitle: "ブロックのタイトル",
    blockDescription: "説明または注記", text: "テキスト", headingLevel: "見出しレベル", metrics: "指標", dimension: "グループ化",
    secondDimension: "分割", none: "なし", granularity: "時間の単位", categoryLevel: "カテゴリの階層", levelTop: "最上位",
    levelSecond: "第2階層", levelLeaf: "記帳どおり", visualization: "可視化", unavailableBecause: "利用不可：{reason}",
    sortBy: "並べ替え", sortValue: "値順", sortLabel: "ラベル順", sortDesc: "降順", sortAsc: "昇順", topN: "上位表示件数",
    foldOther: "残りを「その他」にまとめる", showComparison: "比較を表示", rows: "行数", section: "セクション",
    aiPlaceholderBlock: "AIコメントは、レポート表示で依頼したときにのみ、完成した結果から作成されます。",
    legend: "凡例", dataLabels: "データラベル", normalize: "正規化", normalizeNone: "なし", normalizePercent: "合計に対する割合",
    normalizeIndex: "最大値を基準に指数化", conceptual: "概念的な配分ビュー", editMode: "編集", previewMode: "印刷プレビュー", view: "表示",
    previewUnavailable: "レポートの計算が終わると、ここに数値が表示されます。", computing: "計算中…", previewError: "プレビューを計算できませんでした。",
    save: "レポートを保存", saveTemplate: "テンプレートとして保存", saving: "保存中…", saved: "保存しました。",
    conflict: "開いた後にこのレポートが別の場所で変更されました。変更は保存されていません。コピーとして保存するか、レポートを開き直してください。",
    saveCopy: "コピーとして保存", invalid: "保存する前に、レポート内で示された問題を修正してください。", saveFailed: "レポートを保存できませんでした。",
    export: "書き出し", exportFormat: "形式", exportBlock: "ブロックを書き出し", exportUnavailable: "ここではまだ書き出しを利用できません。",
    exportFailed: "書き出しに失敗しました。", exportSaved: "書き出しました。", exportCancelled: "書き出しをキャンセルしました。", exportNeedsResult: "書き出す前にレポートをプレビューしてください。",
    aiPrompt: "作成したいレポートを説明してください", aiPlaceholder: "例：過去6か月のカテゴリ別支出をドーナツグラフで",
    aiBuild: "レポートを作成", aiWorking: "作成中…", aiWhy: "理由：{reason}", aiLoaded: "手動ビルダーに読み込みました。すべて編集できます。",
    aiNoMatch: "一致するテンプレートや構成がなく、ここではAI生成を利用できません。",
    aiInvalid: "生成された定義が検証に通らなかったため、使用しませんでした。", aiDiscard: "破棄", aiFailed: "AI生成に失敗しました。何も変更されていません。",
    explorer: "ビジュアルエクスプローラー", explorerHelp: "指標と軸を選び、グラフの種類をその場で切り替えます。", addToReport: "レポートに追加",
    issue: "{code}（{path}）", actions: "レポートの操作", blockIssues: "このブロックの問題", chartType: "グラフの種類", blockActions: "{title}の操作",
    position: "{count}件中{position}番目",
  },
  levels: {
    "0": "レベル0 — 既存のテンプレートまたはコマンドに一致", "1": "レベル1 — 登録済みの指標と軸から構成",
    "2": "レベル2 — Billie AIが生成し検証済み", "3": "レベル3 — まだ対応していません",
  },
  reasons: {
    unknown_visualization: "不明なグラフの種類", dimension_count: "軸の数が合いません", metric_count: "指標の数が合いません",
    needs_ordered_dimension: "日付など順序のある軸が必要です", needs_daily_granularity: "日単位のグループ化が必要です",
    mixed_units: "金額・割合・件数は混在できません", mixed_units_need_normalization: "単位が混在する場合は正規化が必要です",
    composition_needs_nonnegative_parts: "構成比には負でないフローが必要です", composition_overlapping_dimension: "重複するグループ（タグ）は構成比にできません",
    composition_over_time: "構成比を時系列に分けることはできません", stack_needs_additive_metric: "積み上げには加算可能な指標が必要です",
    stack_overlapping_dimension: "重複するグループ（タグ）は積み上げできません", waterfall_needs_flow_metric: "ウォーターフォールは残高ではなくフローを照合します",
    scatter_needs_numeric_metrics: "数値の指標が必要です", sankey_needs_category_or_account: "フローにはカテゴリまたは口座が必要です",
  },
  metrics: {
    total_income: "総収入", total_spending: "総支出", surplus: "黒字", cash_inflows: "現金流入", cash_outflows: "現金流出",
    net_cash_flow: "純キャッシュフロー", savings_rate: "貯蓄率", transaction_count: "取引件数", average_transaction: "平均取引額",
    recurring_spending: "定期的な支出", budget_amount: "予算額", budget_actual: "予算実績", budget_variance: "予算差異",
    assets: "資産", liabilities: "負債", net_worth: "純資産", project_revenue: "プロジェクト収益", project_expenses: "プロジェクト費用",
    project_profit: "プロジェクト利益",
  },
  dimensions: {
    date: "日付", category: "カテゴリ", merchant: "店舗", account: "口座", institution: "金融機関", project: "プロジェクト", tag: "タグ",
    currency: "通貨", transaction_type: "取引の種類", recurring: "定期", workspace: "ワークスペース",
  },
  visualizations: {
    bar: "棒グラフ", bar_horizontal: "横棒グラフ", bar_grouped: "集合棒グラフ", bar_stacked: "積み上げ棒グラフ", bar_stacked_100: "100%積み上げ棒グラフ",
    line: "折れ線", area: "面グラフ", area_stacked: "積み上げ面グラフ", pie: "円グラフ", donut: "ドーナツ", treemap: "ツリーマップ", waterfall: "ウォーターフォール",
    calendar_heatmap: "カレンダーヒートマップ", matrix_heatmap: "マトリックスヒートマップ", sankey: "サンキー", scatter: "散布図", radar: "レーダー", table: "表",
    pivot: "ピボットテーブル", kpi: "KPI",
  },
  blocks: {
    heading: "見出し", text: "テキスト", divider: "区切り線", metric: "指標", chart: "グラフ", table: "表", pivot: "ピボットテーブル",
    transactions: "取引", section: "標準セクション", ai_commentary: "AIコメント",
  },
  sections: {
    executive_summary: "概要", income_expense: "収入と支出", income_sources: "収入源", spending_composition: "支出の内訳",
    cash_flow_history: "キャッシュフローの推移", net_worth_history: "純資産の推移", assets_liabilities: "資産と負債",
    budget_vs_actual: "予算と実績", recurring_expenses: "定期的な支出", major_changes: "主な変化", merchant_analysis: "店舗分析",
    transaction_register: "取引一覧", data_quality: "データ品質",
  },
  presets: {
    this_month: "今月", last_month: "先月", last_3_months: "過去3か月", last_6_months: "過去6か月", last_12_months: "過去12か月",
    year_to_date: "年初来", last_year: "昨年", all_time: "全期間", custom: "カスタム期間",
  },
  comparisons: { none: "比較なし", previous_period: "前期間", previous_year: "前年同期" },
  granularities: { day: "日", week: "週", month: "月", quarter: "四半期", year: "年" },
  widths: { full: "全幅", half: "1/2", third: "1/3" },
};

const ko: BuilderMessages = {
  ui: {
    title: "보고서 빌더", modeManual: "수동 빌더", modeAi: "AI로 만들기", modes: "만들기 방식", start: "보고서 시작",
    fromTemplate: "템플릿에서 시작", fromScratch: "처음부터 시작", template: "템플릿", useTemplate: "템플릿 사용", untitled: "제목 없는 보고서",
    settings: "보고서 설정", reportTitle: "제목", reportDescription: "설명", period: "기간", start_date: "시작", end_date: "종료",
    comparison: "비교", currency: "통화", currencyBase: "보고 통화", advanced: "고급 설정", filters: "보고서 필터",
    addFilter: "필터 추가", removeFilter: "필터 제거", filterDimension: "필터 기준", filterOp: "규칙", include: "다음만 포함", exclude: "제외",
    filterValues: "값(쉼표로 구분)", canvas: "보고서 캔버스", emptyCanvas: "이 보고서에는 아직 블록이 없습니다. 블록을 추가해 시작하세요.",
    addBlock: "블록 추가", blockType: "블록 유형", add: "추가", moveUp: "위로 이동", moveDown: "아래로 이동", duplicate: "복제", delete: "삭제",
    edit: "편집", dragHandle: "끌어서 순서 변경", width: "너비", moved: "{title}을(를) {count}개 중 {position}번째로 옮겼습니다.", added: "{title}을(를) 추가했습니다.",
    deleted: "{title}을(를) 삭제했습니다.", duplicated: "{title}을(를) 복제했습니다.", resized: "{title} 너비: {width}.", inspector: "블록 속성",
    showInspector: "속성 패널 표시", hideInspector: "속성 패널 숨기기", noSelection: "편집할 블록을 선택하세요.", blockTitle: "블록 제목",
    blockDescription: "설명 또는 주석", text: "텍스트", headingLevel: "제목 수준", metrics: "지표", dimension: "그룹 기준",
    secondDimension: "분할 기준", none: "없음", granularity: "시간 단위", categoryLevel: "카테고리 수준", levelTop: "최상위",
    levelSecond: "두 번째 수준", levelLeaf: "기록된 그대로", visualization: "시각화", unavailableBecause: "사용 불가: {reason}",
    sortBy: "정렬", sortValue: "값 기준", sortLabel: "이름 기준", sortDesc: "내림차순", sortAsc: "오름차순", topN: "상위 표시 개수",
    foldOther: "나머지를 기타로 묶기", showComparison: "비교 표시", rows: "행 수", section: "섹션",
    aiPlaceholderBlock: "AI 해설은 보고서 보기에서 요청할 때만 완성된 결과를 바탕으로 작성됩니다.",
    legend: "범례", dataLabels: "데이터 레이블", normalize: "정규화", normalizeNone: "없음", normalizePercent: "합계 대비 비율",
    normalizeIndex: "최댓값 기준 지수", conceptual: "개념적 배분 보기", editMode: "편집", previewMode: "인쇄 미리보기", view: "보기",
    previewUnavailable: "보고서 계산이 끝나면 여기에 수치가 표시됩니다.", computing: "계산 중…", previewError: "미리보기를 계산하지 못했습니다.",
    save: "보고서 저장", saveTemplate: "템플릿으로 저장", saving: "저장 중…", saved: "저장했습니다.",
    conflict: "보고서를 연 뒤 다른 곳에서 변경되었습니다. 변경 내용은 저장되지 않았습니다. 사본으로 저장하거나 보고서를 다시 여세요.",
    saveCopy: "사본으로 저장", invalid: "저장하기 전에 보고서에 표시된 문제를 해결하세요.", saveFailed: "보고서를 저장하지 못했습니다.",
    export: "내보내기", exportFormat: "형식", exportBlock: "블록 내보내기", exportUnavailable: "여기서는 아직 내보내기를 사용할 수 없습니다.",
    exportFailed: "내보내기에 실패했습니다.", exportSaved: "내보냈습니다.", exportCancelled: "내보내기를 취소했습니다.", exportNeedsResult: "내보내기 전에 보고서를 미리 보세요.",
    aiPrompt: "원하는 보고서를 설명하세요", aiPlaceholder: "예: 최근 6개월 카테고리별 지출을 도넛 차트로",
    aiBuild: "보고서 만들기", aiWorking: "만드는 중…", aiWhy: "이유: {reason}", aiLoaded: "수동 빌더에 불러왔습니다. 모두 편집할 수 있습니다.",
    aiNoMatch: "일치하는 템플릿이나 구성이 없고, 여기서는 AI 생성을 사용할 수 없습니다.",
    aiInvalid: "생성된 정의가 검증을 통과하지 못해 사용하지 않았습니다.", aiDiscard: "취소", aiFailed: "AI 생성에 실패했습니다. 변경된 내용은 없습니다.",
    explorer: "시각 탐색기", explorerHelp: "지표와 기준을 고른 뒤 차트 유형을 바로 바꿔 보세요.", addToReport: "보고서에 추가",
    issue: "{code} ({path})", actions: "보고서 작업", blockIssues: "이 블록의 문제", chartType: "차트 유형", blockActions: "{title} 작업",
    position: "{count}개 중 {position}번째",
  },
  levels: {
    "0": "수준 0 — 기존 템플릿 또는 명령과 일치", "1": "수준 1 — 등록된 지표와 기준으로 구성",
    "2": "수준 2 — Billie AI가 생성하고 검증함", "3": "수준 3 — 아직 지원되지 않음",
  },
  reasons: {
    unknown_visualization: "알 수 없는 차트 유형", dimension_count: "기준 개수가 맞지 않습니다", metric_count: "지표 개수가 맞지 않습니다",
    needs_ordered_dimension: "날짜처럼 순서가 있는 기준이 필요합니다", needs_daily_granularity: "일 단위 그룹이 필요합니다",
    mixed_units: "금액, 비율, 개수를 섞을 수 없습니다", mixed_units_need_normalization: "단위가 섞이면 정규화가 필요합니다",
    composition_needs_nonnegative_parts: "구성 비율에는 음수가 아닌 흐름이 필요합니다", composition_overlapping_dimension: "겹치는 그룹(태그)은 구성 비율로 쓸 수 없습니다",
    composition_over_time: "구성 비율을 시간에 따라 나눌 수 없습니다", stack_needs_additive_metric: "누적에는 합산 가능한 지표가 필요합니다",
    stack_overlapping_dimension: "겹치는 그룹(태그)은 누적할 수 없습니다", waterfall_needs_flow_metric: "폭포 차트는 잔액이 아닌 흐름을 맞춥니다",
    scatter_needs_numeric_metrics: "숫자 지표가 필요합니다", sankey_needs_category_or_account: "흐름에는 카테고리나 계좌가 필요합니다",
  },
  metrics: {
    total_income: "총수입", total_spending: "총지출", surplus: "흑자", cash_inflows: "현금 유입", cash_outflows: "현금 유출",
    net_cash_flow: "순현금흐름", savings_rate: "저축률", transaction_count: "거래 건수", average_transaction: "평균 거래액",
    recurring_spending: "정기 지출", budget_amount: "예산", budget_actual: "예산 실적", budget_variance: "예산 차이",
    assets: "자산", liabilities: "부채", net_worth: "순자산", project_revenue: "프로젝트 수익", project_expenses: "프로젝트 비용",
    project_profit: "프로젝트 이익",
  },
  dimensions: {
    date: "날짜", category: "카테고리", merchant: "가맹점", account: "계좌", institution: "금융기관", project: "프로젝트", tag: "태그",
    currency: "통화", transaction_type: "거래 유형", recurring: "정기", workspace: "작업 공간",
  },
  visualizations: {
    bar: "막대", bar_horizontal: "가로 막대", bar_grouped: "묶은 막대", bar_stacked: "누적 막대", bar_stacked_100: "100% 누적 막대",
    line: "선", area: "영역", area_stacked: "누적 영역", pie: "원형", donut: "도넛", treemap: "트리맵", waterfall: "폭포",
    calendar_heatmap: "캘린더 히트맵", matrix_heatmap: "매트릭스 히트맵", sankey: "생키", scatter: "분산형", radar: "방사형", table: "표",
    pivot: "피벗 테이블", kpi: "KPI",
  },
  blocks: {
    heading: "제목", text: "텍스트", divider: "구분선", metric: "지표", chart: "차트", table: "표", pivot: "피벗 테이블",
    transactions: "거래", section: "표준 섹션", ai_commentary: "AI 해설",
  },
  sections: {
    executive_summary: "요약", income_expense: "수입과 지출", income_sources: "수입원", spending_composition: "지출 구성",
    cash_flow_history: "현금흐름 추이", net_worth_history: "순자산 추이", assets_liabilities: "자산과 부채",
    budget_vs_actual: "예산 대비 실적", recurring_expenses: "정기 지출", major_changes: "주요 변화", merchant_analysis: "가맹점 분석",
    transaction_register: "거래 목록", data_quality: "데이터 품질",
  },
  presets: {
    this_month: "이번 달", last_month: "지난달", last_3_months: "최근 3개월", last_6_months: "최근 6개월", last_12_months: "최근 12개월",
    year_to_date: "올해 누계", last_year: "작년", all_time: "전체 기간", custom: "사용자 지정 기간",
  },
  comparisons: { none: "비교 안 함", previous_period: "이전 기간", previous_year: "전년 동기" },
  granularities: { day: "일", week: "주", month: "월", quarter: "분기", year: "연" },
  widths: { full: "전체", half: "1/2", third: "1/3" },
};

const zhCN: BuilderMessages = {
  ui: {
    title: "报表生成器", modeManual: "手动生成", modeAi: "用 AI 生成", modes: "创建方式", start: "开始一份报表",
    fromTemplate: "从模板开始", fromScratch: "从空白开始", template: "模板", useTemplate: "使用模板", untitled: "未命名报表",
    settings: "报表设置", reportTitle: "标题", reportDescription: "说明", period: "日期范围", start_date: "开始", end_date: "结束",
    comparison: "对比", currency: "币种", currencyBase: "报表币种", advanced: "高级设置", filters: "报表筛选",
    addFilter: "添加筛选", removeFilter: "移除筛选", filterDimension: "筛选维度", filterOp: "规则", include: "仅包含", exclude: "排除",
    filterValues: "值（以逗号分隔）", canvas: "报表画布", emptyCanvas: "此报表还没有任何区块。添加一个开始吧。",
    addBlock: "添加区块", blockType: "区块类型", add: "添加", moveUp: "上移", moveDown: "下移", duplicate: "复制", delete: "删除",
    edit: "编辑", dragHandle: "拖动以排序", width: "宽度", moved: "已将{title}移到第 {position} 位（共 {count} 个）。", added: "已添加{title}。",
    deleted: "已删除{title}。", duplicated: "已复制{title}。", resized: "{title}宽度：{width}。", inspector: "区块属性",
    showInspector: "显示属性面板", hideInspector: "隐藏属性面板", noSelection: "选择一个区块进行编辑。", blockTitle: "区块标题",
    blockDescription: "说明或批注", text: "文本", headingLevel: "标题级别", metrics: "指标", dimension: "分组依据",
    secondDimension: "拆分依据", none: "无", granularity: "时间粒度", categoryLevel: "分类层级", levelTop: "一级",
    levelSecond: "二级", levelLeaf: "按记账分类", visualization: "图表", unavailableBecause: "不可用：{reason}",
    sortBy: "排序", sortValue: "按数值", sortLabel: "按名称", sortDesc: "降序", sortAsc: "升序", topN: "显示前",
    foldOther: "其余归为“其他”", showComparison: "显示对比", rows: "行数", section: "章节",
    aiPlaceholderBlock: "AI 解读仅在你于报表视图中请求时，根据已完成的结果生成。",
    legend: "图例", dataLabels: "数据标签", normalize: "归一化", normalizeNone: "无", normalizePercent: "占总计百分比",
    normalizeIndex: "以最大值为基准", conceptual: "概念性分配视图", editMode: "编辑", previewMode: "打印预览", view: "视图",
    previewUnavailable: "报表计算完成后，数字会显示在这里。", computing: "正在计算…", previewError: "无法计算预览。",
    save: "保存报表", saveTemplate: "另存为模板", saving: "正在保存…", saved: "已保存。",
    conflict: "你打开此报表后，它在其他地方被修改了。你的更改未保存。请另存为副本，或重新打开报表。",
    saveCopy: "另存为副本", invalid: "保存前请先修正报表中标出的问题。", saveFailed: "无法保存报表。",
    export: "导出", exportFormat: "格式", exportBlock: "导出区块", exportUnavailable: "此处暂不支持导出。",
    exportFailed: "导出失败。", exportSaved: "已导出。", exportCancelled: "已取消导出。", exportNeedsResult: "导出前请先预览报表。",
    aiPrompt: "描述你想要的报表", aiPlaceholder: "例如：最近 6 个月按分类的支出，用环形图显示",
    aiBuild: "生成报表", aiWorking: "正在生成…", aiWhy: "原因：{reason}", aiLoaded: "已载入手动生成器，所有内容均可编辑。",
    aiNoMatch: "没有匹配的模板或组合，且此处无法使用 AI 生成。",
    aiInvalid: "生成的定义未通过校验，因此未被使用。", aiDiscard: "放弃", aiFailed: "AI 生成失败，未做任何更改。",
    explorer: "可视化探索", explorerHelp: "选择一个指标和一个维度，即时切换图表类型。", addToReport: "添加到报表",
    issue: "{code}（{path}）", actions: "报表操作", blockIssues: "此区块的问题", chartType: "图表类型", blockActions: "{title}的操作",
    position: "第 {position} 位，共 {count} 个",
  },
  levels: {
    "0": "第 0 级 — 匹配现有模板或命令", "1": "第 1 级 — 由已登记的指标和维度组合",
    "2": "第 2 级 — 由 Billie AI 生成并已校验", "3": "第 3 级 — 暂不支持",
  },
  reasons: {
    unknown_visualization: "未知的图表类型", dimension_count: "维度数量不符", metric_count: "指标数量不符",
    needs_ordered_dimension: "需要有序维度（如日期）", needs_daily_granularity: "需要按日分组",
    mixed_units: "不能混合金额、百分比和计数", mixed_units_need_normalization: "单位不同时需要归一化",
    composition_needs_nonnegative_parts: "构成图需要非负的流量", composition_overlapping_dimension: "重叠分组（标签）不能作为构成部分",
    composition_over_time: "构成图不能按时间展开", stack_needs_additive_metric: "堆叠需要可加总的指标",
    stack_overlapping_dimension: "不能堆叠重叠分组（标签）", waterfall_needs_flow_metric: "瀑布图核对的是流量而非余额",
    scatter_needs_numeric_metrics: "需要数值型指标", sankey_needs_category_or_account: "流向图需要分类或账户",
  },
  metrics: {
    total_income: "总收入", total_spending: "总支出", surplus: "结余", cash_inflows: "现金流入", cash_outflows: "现金流出",
    net_cash_flow: "净现金流", savings_rate: "储蓄率", transaction_count: "交易笔数", average_transaction: "平均交易额",
    recurring_spending: "周期性支出", budget_amount: "预算", budget_actual: "预算实际", budget_variance: "预算差异",
    assets: "资产", liabilities: "负债", net_worth: "净资产", project_revenue: "项目收入", project_expenses: "项目支出",
    project_profit: "项目利润",
  },
  dimensions: {
    date: "日期", category: "分类", merchant: "商户", account: "账户", institution: "机构", project: "项目", tag: "标签",
    currency: "币种", transaction_type: "交易类型", recurring: "周期性", workspace: "工作区",
  },
  visualizations: {
    bar: "柱状图", bar_horizontal: "条形图", bar_grouped: "分组柱状图", bar_stacked: "堆叠柱状图", bar_stacked_100: "百分比堆叠柱状图",
    line: "折线图", area: "面积图", area_stacked: "堆叠面积图", pie: "饼图", donut: "环形图", treemap: "矩形树图", waterfall: "瀑布图",
    calendar_heatmap: "日历热力图", matrix_heatmap: "矩阵热力图", sankey: "桑基图", scatter: "散点图", radar: "雷达图", table: "表格",
    pivot: "透视表", kpi: "KPI",
  },
  blocks: {
    heading: "标题", text: "文本", divider: "分隔线", metric: "指标", chart: "图表", table: "表格", pivot: "透视表",
    transactions: "交易", section: "标准章节", ai_commentary: "AI 解读",
  },
  sections: {
    executive_summary: "摘要", income_expense: "收入与支出", income_sources: "收入来源", spending_composition: "支出构成",
    cash_flow_history: "现金流历史", net_worth_history: "净资产历史", assets_liabilities: "资产与负债",
    budget_vs_actual: "预算与实际", recurring_expenses: "周期性支出", major_changes: "主要变化", merchant_analysis: "商户分析",
    transaction_register: "交易明细", data_quality: "数据质量",
  },
  presets: {
    this_month: "本月", last_month: "上月", last_3_months: "最近 3 个月", last_6_months: "最近 6 个月", last_12_months: "最近 12 个月",
    year_to_date: "今年至今", last_year: "去年", all_time: "全部时间", custom: "自定义范围",
  },
  comparisons: { none: "不对比", previous_period: "上一期间", previous_year: "去年同期" },
  granularities: { day: "日", week: "周", month: "月", quarter: "季度", year: "年" },
  widths: { full: "整行", half: "半行", third: "三分之一" },
};

const zhTW: BuilderMessages = {
  ui: {
    title: "報表產生器", modeManual: "手動建立", modeAi: "用 AI 建立", modes: "建立方式", start: "開始一份報表",
    fromTemplate: "從範本開始", fromScratch: "從空白開始", template: "範本", useTemplate: "使用範本", untitled: "未命名報表",
    settings: "報表設定", reportTitle: "標題", reportDescription: "說明", period: "日期範圍", start_date: "開始", end_date: "結束",
    comparison: "比較", currency: "幣別", currencyBase: "報表幣別", advanced: "進階設定", filters: "報表篩選",
    addFilter: "新增篩選", removeFilter: "移除篩選", filterDimension: "篩選維度", filterOp: "規則", include: "僅包含", exclude: "排除",
    filterValues: "值（以逗號分隔）", canvas: "報表畫布", emptyCanvas: "此報表還沒有任何區塊。新增一個開始吧。",
    addBlock: "新增區塊", blockType: "區塊類型", add: "新增", moveUp: "上移", moveDown: "下移", duplicate: "複製", delete: "刪除",
    edit: "編輯", dragHandle: "拖曳以排序", width: "寬度", moved: "已將{title}移到第 {position} 個（共 {count} 個）。", added: "已新增{title}。",
    deleted: "已刪除{title}。", duplicated: "已複製{title}。", resized: "{title}寬度：{width}。", inspector: "區塊屬性",
    showInspector: "顯示屬性面板", hideInspector: "隱藏屬性面板", noSelection: "選擇一個區塊進行編輯。", blockTitle: "區塊標題",
    blockDescription: "說明或註記", text: "文字", headingLevel: "標題層級", metrics: "指標", dimension: "分組依據",
    secondDimension: "拆分依據", none: "無", granularity: "時間單位", categoryLevel: "類別層級", levelTop: "第一層",
    levelSecond: "第二層", levelLeaf: "依記帳類別", visualization: "圖表", unavailableBecause: "無法使用：{reason}",
    sortBy: "排序", sortValue: "依數值", sortLabel: "依名稱", sortDesc: "遞減", sortAsc: "遞增", topN: "顯示前",
    foldOther: "其餘歸為「其他」", showComparison: "顯示比較", rows: "列數", section: "章節",
    aiPlaceholderBlock: "AI 解讀僅在你於報表檢視中要求時，依據已完成的結果撰寫。",
    legend: "圖例", dataLabels: "資料標籤", normalize: "正規化", normalizeNone: "無", normalizePercent: "占總計百分比",
    normalizeIndex: "以最大值為基準", conceptual: "概念性配置檢視", editMode: "編輯", previewMode: "列印預覽", view: "檢視",
    previewUnavailable: "報表計算完成後，數字會顯示在這裡。", computing: "計算中…", previewError: "無法計算預覽。",
    save: "儲存報表", saveTemplate: "另存為範本", saving: "儲存中…", saved: "已儲存。",
    conflict: "你開啟此報表後，它已在其他地方被修改。你的變更未儲存。請另存為副本，或重新開啟報表。",
    saveCopy: "另存為副本", invalid: "儲存前請先修正報表中標示的問題。", saveFailed: "無法儲存報表。",
    export: "匯出", exportFormat: "格式", exportBlock: "匯出區塊", exportUnavailable: "此處尚不支援匯出。",
    exportFailed: "匯出失敗。", exportSaved: "已匯出。", exportCancelled: "已取消匯出。", exportNeedsResult: "匯出前請先預覽報表。",
    aiPrompt: "描述你想要的報表", aiPlaceholder: "例如：最近 6 個月依類別的支出，以環形圖顯示",
    aiBuild: "建立報表", aiWorking: "建立中…", aiWhy: "原因：{reason}", aiLoaded: "已載入手動建立模式，所有內容皆可編輯。",
    aiNoMatch: "沒有相符的範本或組合，且此處無法使用 AI 產生。",
    aiInvalid: "產生的定義未通過驗證，因此未被使用。", aiDiscard: "捨棄", aiFailed: "AI 產生失敗，未做任何變更。",
    explorer: "視覺探索", explorerHelp: "選擇一個指標和一個維度，即時切換圖表類型。", addToReport: "加入報表",
    issue: "{code}（{path}）", actions: "報表操作", blockIssues: "此區塊的問題", chartType: "圖表類型", blockActions: "{title}的操作",
    position: "第 {position} 個，共 {count} 個",
  },
  levels: {
    "0": "第 0 級 — 符合現有範本或指令", "1": "第 1 級 — 由已登錄的指標與維度組合",
    "2": "第 2 級 — 由 Billie AI 產生並已驗證", "3": "第 3 級 — 尚不支援",
  },
  reasons: {
    unknown_visualization: "未知的圖表類型", dimension_count: "維度數量不符", metric_count: "指標數量不符",
    needs_ordered_dimension: "需要有順序的維度（如日期）", needs_daily_granularity: "需要以日分組",
    mixed_units: "不能混合金額、百分比與筆數", mixed_units_need_normalization: "單位不同時需要正規化",
    composition_needs_nonnegative_parts: "組成圖需要非負的流量", composition_overlapping_dimension: "重疊分組（標籤）不能作為組成部分",
    composition_over_time: "組成圖不能依時間展開", stack_needs_additive_metric: "堆疊需要可加總的指標",
    stack_overlapping_dimension: "不能堆疊重疊分組（標籤）", waterfall_needs_flow_metric: "瀑布圖核對的是流量而非餘額",
    scatter_needs_numeric_metrics: "需要數值型指標", sankey_needs_category_or_account: "流向圖需要類別或帳戶",
  },
  metrics: {
    total_income: "總收入", total_spending: "總支出", surplus: "結餘", cash_inflows: "現金流入", cash_outflows: "現金流出",
    net_cash_flow: "淨現金流", savings_rate: "儲蓄率", transaction_count: "交易筆數", average_transaction: "平均交易額",
    recurring_spending: "定期支出", budget_amount: "預算", budget_actual: "預算實際", budget_variance: "預算差異",
    assets: "資產", liabilities: "負債", net_worth: "淨資產", project_revenue: "專案收入", project_expenses: "專案支出",
    project_profit: "專案利潤",
  },
  dimensions: {
    date: "日期", category: "類別", merchant: "商家", account: "帳戶", institution: "機構", project: "專案", tag: "標籤",
    currency: "幣別", transaction_type: "交易類型", recurring: "定期", workspace: "工作區",
  },
  visualizations: {
    bar: "長條圖", bar_horizontal: "橫條圖", bar_grouped: "群組長條圖", bar_stacked: "堆疊長條圖", bar_stacked_100: "百分比堆疊長條圖",
    line: "折線圖", area: "面積圖", area_stacked: "堆疊面積圖", pie: "圓餅圖", donut: "環形圖", treemap: "矩形樹狀圖", waterfall: "瀑布圖",
    calendar_heatmap: "日曆熱度圖", matrix_heatmap: "矩陣熱度圖", sankey: "桑基圖", scatter: "散佈圖", radar: "雷達圖", table: "表格",
    pivot: "樞紐分析表", kpi: "KPI",
  },
  blocks: {
    heading: "標題", text: "文字", divider: "分隔線", metric: "指標", chart: "圖表", table: "表格", pivot: "樞紐分析表",
    transactions: "交易", section: "標準章節", ai_commentary: "AI 解讀",
  },
  sections: {
    executive_summary: "摘要", income_expense: "收入與支出", income_sources: "收入來源", spending_composition: "支出組成",
    cash_flow_history: "現金流歷史", net_worth_history: "淨資產歷史", assets_liabilities: "資產與負債",
    budget_vs_actual: "預算與實際", recurring_expenses: "定期支出", major_changes: "主要變化", merchant_analysis: "商家分析",
    transaction_register: "交易明細", data_quality: "資料品質",
  },
  presets: {
    this_month: "本月", last_month: "上個月", last_3_months: "最近 3 個月", last_6_months: "最近 6 個月", last_12_months: "最近 12 個月",
    year_to_date: "今年至今", last_year: "去年", all_time: "全部期間", custom: "自訂範圍",
  },
  comparisons: { none: "不比較", previous_period: "上一期間", previous_year: "去年同期" },
  granularities: { day: "日", week: "週", month: "月", quarter: "季", year: "年" },
  widths: { full: "整列", half: "半列", third: "三分之一" },
};

const LOCALES: Record<string, BuilderMessages> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

/** zh-Hant/zh-TW/zh-HK → zh-TW, other zh → zh-CN, else the base language, else English. */
export function builderLocale(locale: string | undefined | null): keyof typeof LOCALES {
  const tag = (locale ?? "en").replace("_", "-");
  if (/^zh/i.test(tag)) return /hant|tw|hk|mo/i.test(tag) ? "zh-TW" : "zh-CN";
  const base = tag.split("-")[0].toLowerCase();
  return base in LOCALES ? base : "en";
}

export function builderMessages(locale: string | undefined | null): BuilderMessages {
  return LOCALES[builderLocale(locale)];
}

export const ALL_BUILDER_MESSAGES = LOCALES;

export function fill(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in params ? String(params[key]) : match));
}
