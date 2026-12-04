// The shared document-recognition experience (components/ocr): progress, fallback, cancel, retry,
// manual completion, field review and the financial checks' reasons, in every interface language.
// test/financial/recognitionCopy.test.ts checks that each language has the same keys and placeholders.
import type { Locale } from "./index";

const en = {
  stage: {
    reading: "Reading your document…",
    readingPage: "Reading page {page} of {total}…",
    identifying: "Identifying financial details…",
    preparing: "Preparing your transactions…",
    fallback: "Trying an alternative recognition method…",
    fallbackUsed: "Read with the on-device backup method. Please check the values against your document.",
    unverified: "Part of this document couldn't be double-checked. Every value read from it is marked for your review.",
    review: "Some details need your review.",
    ready: "Ready for your review.",
  },
  cancel: "Cancel",
  cancelHint: "Press Escape to cancel.",
  cancelled: "Cancelled. Nothing was saved. Your document is still here.",
  failed: "The document couldn't be read.",
  kept: "Your document and anything you typed are kept. Nothing was saved.",
  retry: "Try again",
  manual: "Fill in by hand",
  discard: "Choose another document",
  keptFile: "Document: {name}",
  diagnostics: "Technical details",
  engine: "Recognition: {engine}",
  source: { image: "image", pdf_text: "PDF text layer", pdf_scanned: "scanned PDF", manual: "typed by hand" },
  sourceLabel: "Source: {source}",
  pages: "Pages: {count}",
  status: { ok: "Checked", needs_review: "Needs your review", invalid: "Must be corrected" },
  privacy: "Read on this device. Nothing leaves it unless you press “Send to BillieWeather web” or ask for an AI category suggestion.",
  fields: { subtotal: "Subtotal", discount: "Discount" },
  arithmetic: {
    balanced: "Subtotal, tax, discount and tip add up to the total.",
    mismatch: "Subtotal + tax − discount + tip = {expected}, but the total is {total}.",
  },
  reasons: {
    missing: "Not found.",
    unreadable: "Not a valid amount.",
    date_invalid: "Not a real calendar date.",
    precision: "Too many decimals for this currency.",
    too_large: "Too large.",
    not_positive: "Must be more than zero.",
    negative: "Can't be negative.",
    arithmetic_mismatch: "The amounts don't add up to the total.",
    tip_not_in_total: "The tip doesn't seem to be included in the total.",
    discount_not_in_total: "The discount doesn't seem to be taken off the total.",
    exceeds_total: "Larger than the total.",
    multiple_totals: "More than one total is printed.",
    total_inferred: "No line says Total: the largest amount was taken.",
    items_mismatch: "The items don't add up to the subtotal.",
    quantity_mismatch: "A quantity × price doesn't match its amount.",
    date_ambiguous: "Could be day/month or month/day.",
    date_future: "In the future.",
    date_old: "More than ten years ago.",
    currency_unknown: "Not a known currency code.",
    currency_assumed: "Not printed: your book's currency was assumed.",
    currency_conflict: "The document shows more than one currency.",
    currency_differs_from_book: "Different from this book's currency (amounts are not converted).",
    low_ocr_confidence: "Hard to read: please compare with the document.",
    unverified_reading: "Read without a second check: please compare with the document.",
  },
};

export type RecognitionCopy = typeof en;

const zhCN: RecognitionCopy = {
  stage: {
    reading: "正在读取你的文件…", readingPage: "正在读取第 {page} 页，共 {total} 页…", identifying: "正在识别财务信息…", preparing: "正在准备你的交易…",
    fallback: "正在尝试另一种识别方式…", fallbackUsed: "已改用本机的备用识别方式读取。请对照文件核对数值。", unverified: "此文件有部分内容无法二次核验，读取到的每个数值都已标记，请你核对。", review: "有些信息需要你核对。", ready: "可以核对了。",
  },
  cancel: "取消", cancelHint: "按 Esc 键取消。", cancelled: "已取消，没有保存任何内容。文件仍在这里。", failed: "无法读取该文件。",
  kept: "你的文件和已输入的内容都已保留，没有保存任何内容。", retry: "重试", manual: "手动填写", discard: "选择其他文件", keptFile: "文件：{name}",
  diagnostics: "技术详情", engine: "识别方式：{engine}", source: { image: "图片", pdf_text: "PDF 文本层", pdf_scanned: "扫描版 PDF", manual: "手动输入" },
  sourceLabel: "来源：{source}", pages: "页数：{count}", status: { ok: "已核验", needs_review: "需要你核对", invalid: "必须更正" },
  privacy: "在本设备上读取。除非你点击“发送到 BillieWeather 网页版”或请求 AI 分类建议，否则不会离开本设备。",
  fields: { subtotal: "小计", discount: "折扣" },
  arithmetic: { balanced: "小计、税费、折扣和小费与合计相符。", mismatch: "小计 + 税费 − 折扣 + 小费 = {expected}，但合计为 {total}。" },
  reasons: {
    missing: "未找到。", unreadable: "不是有效金额。", date_invalid: "不是有效日期。", precision: "该币种的小数位过多。", too_large: "金额过大。",
    not_positive: "必须大于零。", negative: "不能为负数。", arithmetic_mismatch: "各项金额与合计不符。", tip_not_in_total: "小费似乎未计入合计。",
    discount_not_in_total: "折扣似乎未从合计中扣除。", exceeds_total: "大于合计。", multiple_totals: "印有多个合计。", total_inferred: "没有标明合计的行：取了最大的金额。",
    items_mismatch: "商品金额与小计不符。", quantity_mismatch: "某项的数量 × 单价与金额不符。", date_ambiguous: "可能是日/月，也可能是月/日。", date_future: "日期在未来。",
    date_old: "超过十年前。", currency_unknown: "不是已知的币种代码。", currency_assumed: "未印币种：按账本币种处理。", currency_conflict: "文件中出现多个币种。",
    currency_differs_from_book: "与本账本的币种不同（金额不会换算）。", low_ocr_confidence: "难以辨认：请与原件对照。", unverified_reading: "未经二次核验：请与原件对照。",
  },
};

const zhTW: RecognitionCopy = {
  stage: {
    reading: "正在讀取你的文件…", readingPage: "正在讀取第 {page} 頁，共 {total} 頁…", identifying: "正在辨識財務資訊…", preparing: "正在準備你的交易…",
    fallback: "正在嘗試另一種辨識方式…", fallbackUsed: "已改用本機的備用辨識方式讀取。請對照文件核對數值。", unverified: "此文件有部分內容無法二次核驗，讀取到的每個數值都已標記，請你核對。", review: "有些資訊需要你核對。", ready: "可以核對了。",
  },
  cancel: "取消", cancelHint: "按 Esc 鍵取消。", cancelled: "已取消，沒有儲存任何內容。文件仍在這裡。", failed: "無法讀取這份文件。",
  kept: "你的文件和已輸入的內容都已保留，沒有儲存任何內容。", retry: "重試", manual: "手動填寫", discard: "選擇其他文件", keptFile: "文件：{name}",
  diagnostics: "技術詳情", engine: "辨識方式：{engine}", source: { image: "圖片", pdf_text: "PDF 文字層", pdf_scanned: "掃描版 PDF", manual: "手動輸入" },
  sourceLabel: "來源：{source}", pages: "頁數：{count}", status: { ok: "已核驗", needs_review: "需要你核對", invalid: "必須更正" },
  privacy: "在本裝置上讀取。除非你點選「傳送到 BillieWeather 網頁版」或要求 AI 分類建議，否則不會離開本裝置。",
  fields: { subtotal: "小計", discount: "折扣" },
  arithmetic: { balanced: "小計、稅額、折扣和小費與合計相符。", mismatch: "小計 + 稅額 − 折扣 + 小費 = {expected}，但合計為 {total}。" },
  reasons: {
    missing: "未找到。", unreadable: "不是有效金額。", date_invalid: "不是有效日期。", precision: "此幣別的小數位過多。", too_large: "金額過大。",
    not_positive: "必須大於零。", negative: "不能為負數。", arithmetic_mismatch: "各項金額與合計不符。", tip_not_in_total: "小費似乎未計入合計。",
    discount_not_in_total: "折扣似乎未從合計中扣除。", exceeds_total: "大於合計。", multiple_totals: "印有多個合計。", total_inferred: "沒有標明合計的行：取了最大的金額。",
    items_mismatch: "品項金額與小計不符。", quantity_mismatch: "某項的數量 × 單價與金額不符。", date_ambiguous: "可能是日/月，也可能是月/日。", date_future: "日期在未來。",
    date_old: "超過十年前。", currency_unknown: "不是已知的幣別代碼。", currency_assumed: "未印幣別：依帳簿幣別處理。", currency_conflict: "文件中出現多種幣別。",
    currency_differs_from_book: "與此帳簿的幣別不同（金額不會換算）。", low_ocr_confidence: "難以辨認：請與原件對照。", unverified_reading: "未經二次核驗：請與原件對照。",
  },
};

const ja: RecognitionCopy = {
  stage: {
    reading: "書類を読み取っています…", readingPage: "{total} ページ中 {page} ページ目を読み取っています…", identifying: "金額などの情報を識別しています…", preparing: "取引を準備しています…",
    fallback: "別の読み取り方法を試しています…", fallbackUsed: "この端末の予備の読み取り方法で読み取りました。書類と照らし合わせて値を確認してください。", unverified: "この書類の一部は二重チェックできませんでした。読み取ったすべての値に確認の印を付けています。", review: "確認が必要な項目があります。", ready: "確認の準備ができました。",
  },
  cancel: "キャンセル", cancelHint: "Esc キーでキャンセルできます。", cancelled: "キャンセルしました。何も保存されていません。書類はそのまま残っています。", failed: "書類を読み取れませんでした。",
  kept: "書類と入力した内容は残っています。何も保存されていません。", retry: "もう一度試す", manual: "手入力で完了する", discard: "別の書類を選ぶ", keptFile: "書類：{name}",
  diagnostics: "技術的な詳細", engine: "読み取り方法：{engine}", source: { image: "画像", pdf_text: "PDF のテキスト", pdf_scanned: "スキャンした PDF", manual: "手入力" },
  sourceLabel: "読み取り元：{source}", pages: "ページ数：{count}", status: { ok: "確認済み", needs_review: "確認してください", invalid: "修正が必要です" },
  privacy: "この端末で読み取ります。「BillieWeather Web に送信」を押すか AI のカテゴリ提案を依頼しない限り、端末の外には出ません。",
  fields: { subtotal: "小計", discount: "割引" },
  arithmetic: { balanced: "小計・税・割引・チップの合計が合計金額と一致しています。", mismatch: "小計 + 税 − 割引 + チップ = {expected} ですが、合計は {total} です。" },
  reasons: {
    missing: "見つかりません。", unreadable: "有効な金額ではありません。", date_invalid: "存在しない日付です。", precision: "この通貨としては小数点以下の桁が多すぎます。", too_large: "金額が大きすぎます。",
    not_positive: "0 より大きい必要があります。", negative: "マイナスにはできません。", arithmetic_mismatch: "金額の合計が合計金額と一致しません。", tip_not_in_total: "チップが合計に含まれていないようです。",
    discount_not_in_total: "割引が合計から引かれていないようです。", exceeds_total: "合計金額より大きいです。", multiple_totals: "合計が複数印字されています。", total_inferred: "「合計」の行がないため、最も大きい金額を使いました。",
    items_mismatch: "品目の合計が小計と一致しません。", quantity_mismatch: "数量 × 単価が金額と一致しない品目があります。", date_ambiguous: "日/月と月/日のどちらにも読めます。", date_future: "未来の日付です。",
    date_old: "10 年以上前です。", currency_unknown: "既知の通貨コードではありません。", currency_assumed: "通貨の記載がないため、帳簿の通貨としました。", currency_conflict: "複数の通貨が記載されています。",
    currency_differs_from_book: "この帳簿の通貨と異なります（金額は換算されません）。", low_ocr_confidence: "読み取りにくい箇所です。原本と照らし合わせてください。", unverified_reading: "二重チェックなしで読み取りました。原本と照らし合わせてください。",
  },
};

const ko: RecognitionCopy = {
  stage: {
    reading: "문서를 읽는 중…", readingPage: "{total}페이지 중 {page}페이지를 읽는 중…", identifying: "금융 정보를 확인하는 중…", preparing: "거래를 준비하는 중…",
    fallback: "다른 인식 방법을 시도하는 중…", fallbackUsed: "이 기기의 보조 인식 방법으로 읽었습니다. 문서와 비교해 값을 확인해 주세요.", unverified: "이 문서의 일부는 이중 확인을 하지 못했습니다. 읽은 모든 값에 검토 표시를 했습니다.", review: "검토가 필요한 항목이 있습니다.", ready: "검토할 준비가 되었습니다.",
  },
  cancel: "취소", cancelHint: "Esc 키를 눌러 취소할 수 있습니다.", cancelled: "취소했습니다. 저장된 내용은 없습니다. 문서는 그대로 있습니다.", failed: "문서를 읽을 수 없습니다.",
  kept: "문서와 입력한 내용은 그대로 있습니다. 저장된 내용은 없습니다.", retry: "다시 시도", manual: "직접 입력하기", discard: "다른 문서 선택", keptFile: "문서: {name}",
  diagnostics: "기술 정보", engine: "인식 방법: {engine}", source: { image: "이미지", pdf_text: "PDF 텍스트", pdf_scanned: "스캔한 PDF", manual: "직접 입력" },
  sourceLabel: "출처: {source}", pages: "페이지 수: {count}", status: { ok: "확인됨", needs_review: "검토 필요", invalid: "수정 필요" },
  privacy: "이 기기에서 읽습니다. 'BillieWeather 웹으로 보내기'를 누르거나 AI 카테고리 제안을 요청하지 않으면 기기 밖으로 나가지 않습니다.",
  fields: { subtotal: "소계", discount: "할인" },
  arithmetic: { balanced: "소계, 세금, 할인, 팁의 합이 합계와 일치합니다.", mismatch: "소계 + 세금 − 할인 + 팁 = {expected}이지만 합계는 {total}입니다." },
  reasons: {
    missing: "찾을 수 없습니다.", unreadable: "올바른 금액이 아닙니다.", date_invalid: "존재하지 않는 날짜입니다.", precision: "이 통화에 비해 소수점 이하 자릿수가 너무 많습니다.", too_large: "금액이 너무 큽니다.",
    not_positive: "0보다 커야 합니다.", negative: "음수일 수 없습니다.", arithmetic_mismatch: "금액들의 합이 합계와 맞지 않습니다.", tip_not_in_total: "팁이 합계에 포함되지 않은 것 같습니다.",
    discount_not_in_total: "할인이 합계에서 빠지지 않은 것 같습니다.", exceeds_total: "합계보다 큽니다.", multiple_totals: "합계가 여러 개 인쇄되어 있습니다.", total_inferred: "합계 줄이 없어 가장 큰 금액을 사용했습니다.",
    items_mismatch: "품목의 합이 소계와 맞지 않습니다.", quantity_mismatch: "수량 × 단가가 금액과 맞지 않는 품목이 있습니다.", date_ambiguous: "일/월 또는 월/일로 읽을 수 있습니다.", date_future: "미래의 날짜입니다.",
    date_old: "10년 이상 지난 날짜입니다.", currency_unknown: "알려진 통화 코드가 아닙니다.", currency_assumed: "통화 표시가 없어 장부의 통화로 간주했습니다.", currency_conflict: "문서에 여러 통화가 있습니다.",
    currency_differs_from_book: "이 장부의 통화와 다릅니다(금액은 환산되지 않습니다).", low_ocr_confidence: "읽기 어렵습니다. 원본과 비교해 주세요.", unverified_reading: "이중 확인 없이 읽었습니다. 원본과 비교해 주세요.",
  },
};

const es: RecognitionCopy = {
  stage: {
    reading: "Leyendo tu documento…", readingPage: "Leyendo la página {page} de {total}…", identifying: "Identificando los datos financieros…", preparing: "Preparando tus transacciones…",
    fallback: "Probando otro método de reconocimiento…", fallbackUsed: "Se leyó con el método de respaldo de este dispositivo. Compara los valores con tu documento.", unverified: "Parte de este documento no se pudo verificar dos veces. Cada valor leído está marcado para que lo revises.", review: "Algunos datos necesitan tu revisión.", ready: "Listo para revisar.",
  },
  cancel: "Cancelar", cancelHint: "Pulsa Escape para cancelar.", cancelled: "Cancelado. No se guardó nada. Tu documento sigue aquí.", failed: "No se pudo leer el documento.",
  kept: "Se conservan tu documento y todo lo que escribiste. No se guardó nada.", retry: "Intentar de nuevo", manual: "Completar a mano", discard: "Elegir otro documento", keptFile: "Documento: {name}",
  diagnostics: "Detalles técnicos", engine: "Reconocimiento: {engine}", source: { image: "imagen", pdf_text: "texto del PDF", pdf_scanned: "PDF escaneado", manual: "escrito a mano" },
  sourceLabel: "Origen: {source}", pages: "Páginas: {count}", status: { ok: "Comprobado", needs_review: "Necesita tu revisión", invalid: "Hay que corregirlo" },
  privacy: "Se lee en este dispositivo. No sale de él salvo que pulses “Enviar a BillieWeather web” o pidas una sugerencia de categoría con IA.",
  fields: { subtotal: "Subtotal", discount: "Descuento" },
  arithmetic: { balanced: "Subtotal, impuestos, descuento y propina suman el total.", mismatch: "Subtotal + impuestos − descuento + propina = {expected}, pero el total es {total}." },
  reasons: {
    missing: "No se encontró.", unreadable: "No es un importe válido.", date_invalid: "No es una fecha real.", precision: "Demasiados decimales para esta moneda.", too_large: "Demasiado grande.",
    not_positive: "Debe ser mayor que cero.", negative: "No puede ser negativo.", arithmetic_mismatch: "Los importes no suman el total.", tip_not_in_total: "La propina no parece estar incluida en el total.",
    discount_not_in_total: "El descuento no parece restado del total.", exceeds_total: "Mayor que el total.", multiple_totals: "Hay más de un total impreso.", total_inferred: "Ninguna línea dice Total: se tomó el importe mayor.",
    items_mismatch: "Los artículos no suman el subtotal.", quantity_mismatch: "Una cantidad × precio no coincide con su importe.", date_ambiguous: "Puede ser día/mes o mes/día.", date_future: "Está en el futuro.",
    date_old: "Hace más de diez años.", currency_unknown: "No es un código de moneda conocido.", currency_assumed: "No aparece: se supuso la moneda de tu libro.", currency_conflict: "El documento muestra más de una moneda.",
    currency_differs_from_book: "Distinta de la moneda de este libro (los importes no se convierten).", low_ocr_confidence: "Difícil de leer: compáralo con el documento.", unverified_reading: "Leído sin una segunda verificación: compáralo con el documento.",
  },
};

export const recognitionCopy: Record<Locale, RecognitionCopy> = { en, "zh-CN": zhCN, "zh-TW": zhTW, ja, ko, es };
