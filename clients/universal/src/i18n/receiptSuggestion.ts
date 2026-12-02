// The AI category suggestion on the receipt review (components/ReceiptSuggestion.tsx), in every
// interface language. test/financial/recognitionEvents.test.tsx checks key and placeholder parity.
import type { Locale } from "./index";

const en = {
  preview: "Preview AI category suggestion",
  confirm: "Confirm and request suggestion",
  cancel: "Cancel",
  send: "Send “{text}”, its {direction} direction and these category choices to {route}?",
  direction: { in: "incoming", out: "outgoing" },
  choices: "Category choices",
  use: "Use suggested category · {category}",
  noMatch: "No matching category was suggested.",
  failed: "The selected AI route could not provide a suggestion.",
};
export type ReceiptSuggestionCopy = typeof en;

export const receiptSuggestionCopy: Record<Locale, ReceiptSuggestionCopy> = {
  en,
  "zh-CN": {
    preview: "预览 AI 分类建议", confirm: "确认并请求建议", cancel: "取消",
    send: "将“{text}”、其{direction}方向以及这些分类选项发送给 {route}？", direction: { in: "收入", out: "支出" },
    choices: "分类选项", use: "使用建议的分类 · {category}", noMatch: "没有建议匹配的分类。", failed: "所选的 AI 路线未能给出建议。",
  },
  "zh-TW": {
    preview: "預覽 AI 分類建議", confirm: "確認並要求建議", cancel: "取消",
    send: "將「{text}」、其{direction}方向以及這些分類選項傳送給 {route}？", direction: { in: "收入", out: "支出" },
    choices: "分類選項", use: "使用建議的分類 · {category}", noMatch: "沒有建議相符的分類。", failed: "所選的 AI 路線未能提供建議。",
  },
  ja: {
    preview: "AI のカテゴリ提案をプレビュー", confirm: "確認して提案を依頼", cancel: "キャンセル",
    send: "「{text}」、{direction}の方向、およびこれらのカテゴリの候補を {route} に送信しますか？", direction: { in: "入金", out: "出金" },
    choices: "カテゴリの候補", use: "提案されたカテゴリを使う · {category}", noMatch: "一致するカテゴリは提案されませんでした。", failed: "選択した AI ルートから提案を得られませんでした。",
  },
  ko: {
    preview: "AI 카테고리 제안 미리 보기", confirm: "확인하고 제안 요청", cancel: "취소",
    send: "'{text}', {direction} 방향, 그리고 이 카테고리 선택지를 {route}(으)로 보낼까요?", direction: { in: "입금", out: "출금" },
    choices: "카테고리 선택지", use: "제안된 카테고리 사용 · {category}", noMatch: "일치하는 카테고리가 제안되지 않았습니다.", failed: "선택한 AI 경로에서 제안을 받지 못했습니다.",
  },
  es: {
    preview: "Ver sugerencia de categoría con IA", confirm: "Confirmar y pedir sugerencia", cancel: "Cancelar",
    send: "¿Enviar “{text}”, su dirección {direction} y estas categorías posibles a {route}?", direction: { in: "entrante", out: "saliente" },
    choices: "Categorías posibles", use: "Usar la categoría sugerida · {category}", noMatch: "No se sugirió ninguna categoría que coincida.", failed: "La ruta de IA elegida no pudo dar una sugerencia.",
  },
};
