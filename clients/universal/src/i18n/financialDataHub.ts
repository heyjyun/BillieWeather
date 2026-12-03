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
  },
};
