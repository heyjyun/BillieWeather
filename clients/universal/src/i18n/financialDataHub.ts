import type { Locale } from "./index";

const en = {
  tabs: { import: "Import", scan: "Scan", paste: "Paste", connect: "Connect" },
  billie: {
    heading: "Ask Billie about your data",
    placeholder: "Ask about an import, a receipt, or where your transactions come from…",
    suggestions: ["What file types can I import?", "How does BillieWeather check for duplicates?", "Is a bank connection available yet?"],
  },
  paste: {
    title: "Paste rows", body: "Paste tab-separated or comma-separated rows copied from a statement or spreadsheet. They go through the same review as an imported file: nothing is saved until you check and confirm it.",
    placeholder: "Paste rows here…", preview: "Preview pasted rows",
    note: "Free-form text and natural-language descriptions are not read yet — only rows with a consistent column structure.",
  },
  overview: {
    heading: "Data overview",
    tabs: { overview: "Overview", connections: "Connections", history: "History", reviewQueue: "Review Queue" },
    metrics: {
      dataSources: "Data Sources", transactions: "Transactions", coverage: "Coverage", needReview: "Need Review",
      unknown: "Unknown", insufficientData: "Insufficient Data",
    },
    connections: { heading: "Connected Institutions" },
    history: {
      heading: "Recent Data Activity", empty: "No imports or pasted rows yet.",
      filterLabel: "Source", filterAll: "All sources", sourceImport: "Import file", sourcePaste: "Pasted rows",
      transactionsCount: "{count} transactions",
      scanConnectNote: "Document scans and institution connections aren't shown here yet, and this list can't yet be filtered by date, account or status.",
    },
    reviewQueue: {
      heading: "Review Queue",
      empty: "The review queue isn't built yet — nothing is being flagged for review automatically.",
    },
    coverage: {
      heading: "Account Data Coverage", custom: "Custom", lastNMonths: "Last {count} months",
      from: "From", to: "To", account: "Account", empty: "No accounts yet.",
      status: {
        complete: "Complete", partial: "Partial — some entries, no full statement", missing: "Missing",
        not_due: "Not due yet", unknown: "Unknown — no statement cadence on record for this account",
        not_applicable: "Not applicable",
      },
    },
  },
  focusHint: "Showing Import for {account}, {month} — this period needs attention above.",
};

export const financialDataHubCopy: Record<Locale, typeof en> = {
  en,
  "zh-CN": {
    tabs: { import: "导入", scan: "扫描", paste: "粘贴", connect: "连接" },
    billie: {
      heading: "向 Billie 询问你的数据",
      placeholder: "询问导入、收据，或交易记录的来源……",
      suggestions: ["我可以导入哪些文件类型？", "BillieWeather 如何检查重复？", "银行连接功能上线了吗？"],
    },
    paste: {
      title: "粘贴行数据", body: "粘贴从账单或表格中复制的、以制表符或逗号分隔的行。核对流程与导入文件完全相同：在你核对并确认之前，不会保存任何内容。",
      placeholder: "在此粘贴行数据……", preview: "预览粘贴的行数据",
      note: "暂不支持自由文本或自然语言描述——仅支持具有固定列结构的行数据。",
    },
    overview: {
      heading: "数据概览",
      tabs: { overview: "概览", connections: "连接", history: "历史记录", reviewQueue: "待审核" },
      metrics: {
        dataSources: "数据来源", transactions: "交易笔数", coverage: "覆盖率", needReview: "待审核项",
        unknown: "未知", insufficientData: "数据不足",
      },
      connections: { heading: "已连接机构" },
      history: {
        heading: "近期数据活动", empty: "暂无导入或粘贴的数据。",
        filterLabel: "来源", filterAll: "全部来源", sourceImport: "导入文件", sourcePaste: "粘贴数据",
        transactionsCount: "{count} 笔交易",
        scanConnectNote: "扫描文档和机构连接暂未显示在此列表中，目前也还不支持按日期、账户或状态筛选。",
      },
      reviewQueue: {
        heading: "待审核队列",
        empty: "待审核队列尚未建成——目前不会自动标记任何待审核项目。",
      },
      coverage: {
        heading: "账户数据覆盖情况", custom: "自定义", lastNMonths: "最近 {count} 个月",
        from: "起始", to: "结束", account: "账户", empty: "暂无账户。",
        status: {
          complete: "完整", partial: "部分——有部分记录，但无完整账单", missing: "缺失",
          not_due: "尚未到期", unknown: "未知——该账户没有已知的账单周期记录",
          not_applicable: "不适用",
        },
      },
    },
    focusHint: "正在显示“导入”，账户 {account}，{month}——该时段需要处理（见上方）。",
  },
  "zh-TW": {
    tabs: { import: "匯入", scan: "掃描", paste: "貼上", connect: "連接" },
    billie: {
      heading: "向 Billie 詢問你的資料",
      placeholder: "詢問匯入、收據，或交易紀錄的來源……",
      suggestions: ["我可以匯入哪些檔案類型？", "BillieWeather 如何檢查重複？", "銀行連接功能上線了嗎？"],
    },
    paste: {
      title: "貼上資料列", body: "貼上從帳單或試算表複製的、以定位點或逗號分隔的資料列。核對流程與匯入檔案完全相同：在你核對並確認之前，不會儲存任何內容。",
      placeholder: "在此貼上資料列……", preview: "預覽貼上的資料列",
      note: "尚不支援自由文字或自然語言描述——僅支援具有固定欄位結構的資料列。",
    },
    overview: {
      heading: "資料總覽",
      tabs: { overview: "總覽", connections: "連接", history: "歷史紀錄", reviewQueue: "待審核" },
      metrics: {
        dataSources: "資料來源", transactions: "交易筆數", coverage: "涵蓋率", needReview: "待審核項目",
        unknown: "未知", insufficientData: "資料不足",
      },
      connections: { heading: "已連接機構" },
      history: {
        heading: "近期資料活動", empty: "尚無匯入或貼上的資料。",
        filterLabel: "來源", filterAll: "所有來源", sourceImport: "匯入檔案", sourcePaste: "貼上資料",
        transactionsCount: "{count} 筆交易",
        scanConnectNote: "文件掃描和機構連接目前尚未顯示在此清單中，也還不支援依日期、帳戶或狀態篩選。",
      },
      reviewQueue: {
        heading: "待審核佇列",
        empty: "待審核佇列尚未建置完成——目前不會自動標記任何待審核項目。",
      },
      coverage: {
        heading: "帳戶資料涵蓋情況", custom: "自訂", lastNMonths: "最近 {count} 個月",
        from: "起始", to: "結束", account: "帳戶", empty: "尚無帳戶。",
        status: {
          complete: "完整", partial: "部分——有部分記錄，但無完整帳單", missing: "缺失",
          not_due: "尚未到期", unknown: "未知——此帳戶沒有已知的帳單週期記錄",
          not_applicable: "不適用",
        },
      },
    },
    focusHint: "正在顯示「匯入」，帳戶 {account}，{month}——此時段需要處理（見上方）。",
  },
  ja: {
    tabs: { import: "インポート", scan: "スキャン", paste: "貼り付け", connect: "連携" },
    billie: {
      heading: "データについて Billie に質問する",
      placeholder: "インポート、レシート、取引の取り込み元について質問する…",
      suggestions: ["どのファイル形式をインポートできますか？", "BillieWeather は重複をどう確認しますか？", "銀行連携はもう使えますか？"],
    },
    paste: {
      title: "行を貼り付け", body: "明細や表からコピーした、タブまたはカンマ区切りの行を貼り付けます。確認手順はファイルのインポートと同じで、確認して承認するまで何も保存されません。",
      placeholder: "ここに行を貼り付け…", preview: "貼り付けた行をプレビュー",
      note: "自由形式のテキストや自然文の説明にはまだ対応していません。列構造が一定の行のみ対応しています。",
    },
    overview: {
      heading: "データの概要",
      tabs: { overview: "概要", connections: "連携", history: "履歴", reviewQueue: "レビュー待ち" },
      metrics: {
        dataSources: "データソース", transactions: "取引件数", coverage: "カバー率", needReview: "レビュー待ち件数",
        unknown: "不明", insufficientData: "データ不足",
      },
      connections: { heading: "連携済みの金融機関" },
      history: {
        heading: "最近のデータ操作", empty: "インポートまたは貼り付けたデータはまだありません。",
        filterLabel: "取り込み元", filterAll: "すべての取り込み元", sourceImport: "インポートしたファイル", sourcePaste: "貼り付けたデータ",
        transactionsCount: "{count} 件の取引",
        scanConnectNote: "書類のスキャンや金融機関連携はまだこの一覧に表示されず、日付・口座・状態での絞り込みにもまだ対応していません。",
      },
      reviewQueue: {
        heading: "レビュー待ちキュー",
        empty: "レビュー待ちキューはまだ構築されていません。現時点では自動的にレビュー対象としてフラグが付くものはありません。",
      },
      coverage: {
        heading: "口座データのカバー状況", custom: "カスタム", lastNMonths: "過去{count}か月",
        from: "開始", to: "終了", account: "口座", empty: "口座はまだありません。",
        status: {
          complete: "完了", partial: "一部——一部の記録はあるが明細書は揃っていない", missing: "欠落",
          not_due: "まだ期日ではない", unknown: "不明——この口座の明細周期の記録がない",
          not_applicable: "対象外",
        },
      },
    },
    focusHint: "「インポート」を表示中：口座 {account}、{month} — この期間は上の対応が必要です。",
  },
  ko: {
    tabs: { import: "가져오기", scan: "스캔", paste: "붙여넣기", connect: "연결" },
    billie: {
      heading: "데이터에 대해 Billie에게 물어보기",
      placeholder: "가져오기, 영수증, 거래 내역 출처에 대해 물어보세요…",
      suggestions: ["어떤 파일 형식을 가져올 수 있나요?", "BillieWeather는 중복을 어떻게 확인하나요?", "은행 연결 기능이 제공되나요?"],
    },
    paste: {
      title: "행 붙여넣기", body: "명세서나 스프레드시트에서 복사한 탭 또는 쉼표로 구분된 행을 붙여넣으세요. 검토 과정은 파일 가져오기와 동일하며, 확인하고 승인하기 전까지는 아무것도 저장되지 않습니다.",
      placeholder: "여기에 행 붙여넣기…", preview: "붙여넣은 행 미리보기",
      note: "자유 형식 텍스트나 자연어 설명은 아직 인식되지 않습니다 — 일정한 열 구조를 가진 행만 지원됩니다.",
    },
    overview: {
      heading: "데이터 개요",
      tabs: { overview: "개요", connections: "연결", history: "기록", reviewQueue: "검토 대기열" },
      metrics: {
        dataSources: "데이터 출처", transactions: "거래 건수", coverage: "커버리지", needReview: "검토 필요 항목",
        unknown: "알 수 없음", insufficientData: "데이터 부족",
      },
      connections: { heading: "연결된 금융기관" },
      history: {
        heading: "최근 데이터 활동", empty: "아직 가져오거나 붙여넣은 데이터가 없습니다.",
        filterLabel: "출처", filterAll: "모든 출처", sourceImport: "가져온 파일", sourcePaste: "붙여넣은 데이터",
        transactionsCount: "거래 {count}건",
        scanConnectNote: "문서 스캔과 금융기관 연결은 아직 이 목록에 표시되지 않으며, 날짜·계좌·상태별 필터링도 아직 지원되지 않습니다.",
      },
      reviewQueue: {
        heading: "검토 대기열",
        empty: "검토 대기열은 아직 구축되지 않았습니다 — 현재는 자동으로 검토 대상으로 표시되는 항목이 없습니다.",
      },
      coverage: {
        heading: "계좌 데이터 커버리지", custom: "사용자 지정", lastNMonths: "최근 {count}개월",
        from: "시작", to: "종료", account: "계좌", empty: "아직 계좌가 없습니다.",
        status: {
          complete: "완료", partial: "부분 — 일부 내역은 있지만 전체 명세서는 없음", missing: "누락",
          not_due: "아직 기한 전", unknown: "알 수 없음 — 이 계좌의 명세서 주기 기록이 없음",
          not_applicable: "해당 없음",
        },
      },
    },
    focusHint: "가져오기를 표시 중: 계좌 {account}, {month} — 이 기간은 위에서 확인이 필요합니다.",
  },
  es: {
    tabs: { import: "Importar", scan: "Escanear", paste: "Pegar", connect: "Conectar" },
    billie: {
      heading: "Pregúntale a Billie sobre tus datos",
      placeholder: "Pregunta sobre una importación, un recibo o el origen de tus transacciones…",
      suggestions: ["¿Qué tipos de archivo puedo importar?", "¿Cómo revisa BillieWeather los duplicados?", "¿Ya está disponible la conexión bancaria?"],
    },
    paste: {
      title: "Pegar filas", body: "Pega filas separadas por tabulaciones o comas copiadas de un estado de cuenta u hoja de cálculo. Pasan por la misma revisión que un archivo importado: nada se guarda hasta que lo revises y confirmes.",
      placeholder: "Pega las filas aquí…", preview: "Previsualizar filas pegadas",
      note: "El texto libre y las descripciones en lenguaje natural aún no se interpretan — solo filas con una estructura de columnas constante.",
    },
    overview: {
      heading: "Resumen de datos",
      tabs: { overview: "Resumen", connections: "Conexiones", history: "Historial", reviewQueue: "Cola de revisión" },
      metrics: {
        dataSources: "Fuentes de datos", transactions: "Transacciones", coverage: "Cobertura", needReview: "Por revisar",
        unknown: "Desconocida", insufficientData: "Datos insuficientes",
      },
      connections: { heading: "Instituciones conectadas" },
      history: {
        heading: "Actividad de datos reciente", empty: "Aún no hay importaciones ni filas pegadas.",
        filterLabel: "Origen", filterAll: "Todos los orígenes", sourceImport: "Archivo importado", sourcePaste: "Filas pegadas",
        transactionsCount: "{count} transacciones",
        scanConnectNote: "Los escaneos de documentos y las conexiones con instituciones aún no aparecen en esta lista, y todavía no se puede filtrar por fecha, cuenta o estado.",
      },
      reviewQueue: {
        heading: "Cola de revisión",
        empty: "La cola de revisión aún no está implementada: por ahora nada se marca automáticamente para revisión.",
      },
      coverage: {
        heading: "Cobertura de datos por cuenta", custom: "Personalizado", lastNMonths: "Últimos {count} meses",
        from: "Desde", to: "Hasta", account: "Cuenta", empty: "Aún no hay cuentas.",
        status: {
          complete: "Completo", partial: "Parcial — hay movimientos, pero no un estado de cuenta completo", missing: "Falta",
          not_due: "Aún no vence", unknown: "Desconocido — no hay un ciclo de estado de cuenta registrado para esta cuenta",
          not_applicable: "No aplica",
        },
      },
    },
    focusHint: "Mostrando Importar para {account}, {month} — este período necesita atención arriba.",
  },
};
