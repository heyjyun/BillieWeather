// AI Insight 2.0 card and feedback copy for the desktop app.
import type {InsightGroup} from "../insights/groups";
import { useI18n, type Locale } from "./index";

export interface InsightsCopy {
  forYou: string;
  history: string;
  learning: string;
  empty: string;
  whyAmISeeingThis: string;
  later: string;
  dismiss: string;
  helpful: string;
  notHelpful: string;
  changeRating: string;
  withdrawRating: string;
  addDetail: string;
  notePlaceholder: string;
  submit: string;
  cancel: string;
  freshnessAsOf: string;
  /** Shown when dismiss/later/rate/withdraw fails. Optional: Web copy comes from Rails and may predate it. */
  actionFailed?: string;
  priority: {high: string; medium: string; low: string};
  learningConfirmedTitle: string;
  learningPendingTitle: string;
  learningHistoryTitle: string;
  learningEmpty: string;
  learningReject: string;
  learningFeedbackSummary: string;
  positiveReasons: Record<string, string>;
  negativeReasons: Record<string, string>;
  emptyHint: string;
  askBillie: string;
  loading: string;
  confidence: string;
  summaryTitle: string;
  groups: Record<InsightGroup, string>;
}

const en: InsightsCopy = {
  forYou: "For You",
  history: "History",
  learning: "Learning",
  empty: "No insights yet.",
  whyAmISeeingThis: "Why am I seeing this?",
  later: "Later",
  dismiss: "Dismiss",
  helpful: "Helpful",
  notHelpful: "Not helpful",
  changeRating: "Change your feedback",
  withdrawRating: "Withdraw feedback",
  addDetail: "Add detail (optional)",
  notePlaceholder: "Anything else to add?",
  submit: "Submit feedback",
  cancel: "Cancel",
  freshnessAsOf: "As of",
  actionFailed: "That didn't work. Please try again.",
  priority: {high: "High priority", medium: "Medium priority", low: "Low priority"},
  learningConfirmedTitle: "What Billie has confirmed",
  learningPendingTitle: "Still learning",
  learningHistoryTitle: "Learning history",
  learningEmpty: "Billie hasn't learned anything from your transactions yet.",
  learningReject: "This isn't right",
  learningFeedbackSummary: "Insight feedback",
  positiveReasons: {
    accurate_information: "Accurate information",
    relevant_to_my_goals: "Relevant to my goals",
    actionable_advice: "Actionable advice",
    new_information: "New information",
    clear_explanation: "Clear explanation",
    other: "Other",
  },
  negativeReasons: {
    incorrect_information: "Incorrect information",
    not_relevant_to_me: "Not relevant to me",
    already_knew_this: "Already knew this",
    unrealistic_suggestion: "Unrealistic suggestion",
    too_repetitive: "Too repetitive",
    poor_timing: "Poor timing",
    unclear_explanation: "Unclear explanation",
    other: "Other",
  },
  emptyHint: "Billie adds insights here after your next import or budget update. You can ask a question at any time.",
  askBillie: "Ask Billie",
  loading: "Loading insights…",
  confidence: "Confidence",
  summaryTitle: "Financial Intelligence Summary",
  groups: {priority: "Priority insights", actionable: "Actionable insights", recommendations: "Recommendations", risksAndOpportunities: "Risks & opportunities", trends: "Trends & observations"},
};

const es: InsightsCopy = {
  forYou: "Para ti",
  history: "Historial",
  learning: "Aprendizaje",
  empty: "Aún no hay información.",
  whyAmISeeingThis: "¿Por qué veo esto?",
  later: "Más tarde",
  dismiss: "Descartar",
  helpful: "Útil",
  notHelpful: "No útil",
  changeRating: "Cambiar tu valoración",
  withdrawRating: "Retirar valoración",
  addDetail: "Agregar detalle (opcional)",
  notePlaceholder: "¿Algo más que agregar?",
  submit: "Enviar valoración",
  cancel: "Cancelar",
  freshnessAsOf: "Actualizado el",
  actionFailed: "No se pudo completar la acción. Inténtalo de nuevo.",
  priority: {high: "Prioridad alta", medium: "Prioridad media", low: "Prioridad baja"},
  learningConfirmedTitle: "Lo que Billie ha confirmado",
  learningPendingTitle: "Aún aprendiendo",
  learningHistoryTitle: "Historial de aprendizaje",
  learningEmpty: "Billie todavía no ha aprendido nada de tus transacciones.",
  learningReject: "Esto no es correcto",
  learningFeedbackSummary: "Comentarios sobre la información",
  positiveReasons: {
    accurate_information: "Información precisa",
    relevant_to_my_goals: "Relevante para mis objetivos",
    actionable_advice: "Consejo práctico",
    new_information: "Información nueva",
    clear_explanation: "Explicación clara",
    other: "Otro",
  },
  negativeReasons: {
    incorrect_information: "Información incorrecta",
    not_relevant_to_me: "No es relevante para mí",
    already_knew_this: "Ya lo sabía",
    unrealistic_suggestion: "Sugerencia poco realista",
    too_repetitive: "Demasiado repetitivo",
    poor_timing: "Momento inoportuno",
    unclear_explanation: "Explicación poco clara",
    other: "Otro",
  },
  emptyHint: "Billie añadirá información aquí después de tu próxima importación o actualización de presupuesto. Puedes hacer una pregunta en cualquier momento.",
  askBillie: "Pregunta a Billie",
  loading: "Cargando información…",
  confidence: "Confianza",
  summaryTitle: "Resumen de inteligencia financiera",
  groups: {priority: "Información prioritaria", actionable: "Información accionable", recommendations: "Recomendaciones", risksAndOpportunities: "Riesgos y oportunidades", trends: "Tendencias y observaciones"},
};

const ja: InsightsCopy = {
  forYou: "あなたへ",
  history: "履歴",
  learning: "学習",
  empty: "まだインサイトはありません。",
  whyAmISeeingThis: "なぜ表示されているのですか？",
  later: "後で",
  dismiss: "閉じる",
  helpful: "役に立った",
  notHelpful: "役に立たなかった",
  changeRating: "フィードバックを変更",
  withdrawRating: "フィードバックを取り消す",
  addDetail: "詳細を追加（任意）",
  notePlaceholder: "他に追加することはありますか？",
  submit: "フィードバックを送信",
  cancel: "キャンセル",
  freshnessAsOf: "更新日",
  actionFailed: "操作に失敗しました。もう一度お試しください。",
  priority: {high: "優先度：高", medium: "優先度：中", low: "優先度：低"},
  learningConfirmedTitle: "Billie が確認したこと",
  learningPendingTitle: "学習中",
  learningHistoryTitle: "学習履歴",
  learningEmpty: "Billie はまだあなたの取引から学習していません。",
  learningReject: "これは正しくありません",
  learningFeedbackSummary: "インサイトへのフィードバック",
  positiveReasons: {
    accurate_information: "正確な情報",
    relevant_to_my_goals: "自分の目標に関連している",
    actionable_advice: "実行可能なアドバイス",
    new_information: "新しい情報",
    clear_explanation: "分かりやすい説明",
    other: "その他",
  },
  negativeReasons: {
    incorrect_information: "不正確な情報",
    not_relevant_to_me: "自分には関係ない",
    already_knew_this: "すでに知っていた",
    unrealistic_suggestion: "非現実的な提案",
    too_repetitive: "繰り返しが多い",
    poor_timing: "タイミングが悪い",
    unclear_explanation: "分かりにくい説明",
    other: "その他",
  },
  emptyHint: "次回のインポートまたは予算の更新後、ここにインサイトが表示されます。質問はいつでもできます。",
  askBillie: "Billie に質問",
  loading: "インサイトを読み込み中…",
  confidence: "信頼度",
  summaryTitle: "ファイナンシャル・インテリジェンスの概要",
  groups: {priority: "優先インサイト", actionable: "実行できるインサイト", recommendations: "おすすめ", risksAndOpportunities: "リスクとチャンス", trends: "傾向と所見"},
};

const ko: InsightsCopy = {
  forYou: "맞춤 정보",
  history: "기록",
  learning: "학습",
  empty: "아직 인사이트가 없습니다.",
  whyAmISeeingThis: "왜 이것이 표시되나요?",
  later: "나중에",
  dismiss: "닫기",
  helpful: "도움이 됨",
  notHelpful: "도움이 되지 않음",
  changeRating: "피드백 변경",
  withdrawRating: "피드백 철회",
  addDetail: "세부 정보 추가(선택 사항)",
  notePlaceholder: "추가할 내용이 있나요?",
  submit: "피드백 제출",
  cancel: "취소",
  freshnessAsOf: "기준일",
  actionFailed: "작업에 실패했습니다. 다시 시도해 주세요.",
  priority: {high: "우선순위 높음", medium: "우선순위 보통", low: "우선순위 낮음"},
  learningConfirmedTitle: "Billie가 확인한 내용",
  learningPendingTitle: "학습 중",
  learningHistoryTitle: "학습 기록",
  learningEmpty: "Billie가 아직 거래 내역에서 학습한 내용이 없습니다.",
  learningReject: "이건 맞지 않아요",
  learningFeedbackSummary: "인사이트 피드백",
  positiveReasons: {
    accurate_information: "정확한 정보",
    relevant_to_my_goals: "내 목표와 관련 있음",
    actionable_advice: "실행 가능한 조언",
    new_information: "새로운 정보",
    clear_explanation: "명확한 설명",
    other: "기타",
  },
  negativeReasons: {
    incorrect_information: "부정확한 정보",
    not_relevant_to_me: "나와 관련 없음",
    already_knew_this: "이미 알고 있던 내용",
    unrealistic_suggestion: "비현실적인 제안",
    too_repetitive: "너무 반복적임",
    poor_timing: "시점이 적절하지 않음",
    unclear_explanation: "불명확한 설명",
    other: "기타",
  },
  emptyHint: "다음 가져오기나 예산 업데이트 후 여기에 인사이트가 표시됩니다. 언제든지 질문할 수 있습니다.",
  askBillie: "Billie에게 묻기",
  loading: "인사이트를 불러오는 중…",
  confidence: "신뢰도",
  summaryTitle: "재무 인텔리전스 요약",
  groups: {priority: "우선 인사이트", actionable: "실행 가능한 인사이트", recommendations: "추천", risksAndOpportunities: "위험 및 기회", trends: "추세 및 관찰"},
};

const zhCN: InsightsCopy = {
  forYou: "为你推荐",
  history: "历史记录",
  learning: "学习情况",
  empty: "暂时还没有洞察。",
  whyAmISeeingThis: "为什么会看到这个？",
  later: "稍后",
  dismiss: "忽略",
  helpful: "有帮助",
  notHelpful: "没有帮助",
  changeRating: "更改你的反馈",
  withdrawRating: "撤回反馈",
  addDetail: "添加详情（可选）",
  notePlaceholder: "还有什么想补充的吗？",
  submit: "提交反馈",
  cancel: "取消",
  freshnessAsOf: "更新于",
  actionFailed: "操作失败，请重试。",
  priority: {high: "高优先级", medium: "中优先级", low: "低优先级"},
  learningConfirmedTitle: "Billie 已确认的内容",
  learningPendingTitle: "仍在学习",
  learningHistoryTitle: "学习历史",
  learningEmpty: "Billie 还没有从你的交易中学到任何东西。",
  learningReject: "这个不对",
  learningFeedbackSummary: "洞察反馈",
  positiveReasons: {
    accurate_information: "信息准确",
    relevant_to_my_goals: "与我的目标相关",
    actionable_advice: "建议具有可操作性",
    new_information: "新信息",
    clear_explanation: "解释清晰",
    other: "其他",
  },
  negativeReasons: {
    incorrect_information: "信息不准确",
    not_relevant_to_me: "与我无关",
    already_knew_this: "我已经知道了",
    unrealistic_suggestion: "建议不切实际",
    too_repetitive: "内容太重复",
    poor_timing: "时机不合适",
    unclear_explanation: "解释不清楚",
    other: "其他",
  },
  emptyHint: "下次导入或更新预算后，洞察会显示在这里。你随时可以提问。",
  askBillie: "问问 Billie",
  loading: "正在加载洞察…",
  confidence: "置信度",
  summaryTitle: "财务智能摘要",
  groups: {priority: "优先洞察", actionable: "可执行洞察", recommendations: "建议", risksAndOpportunities: "风险与机会", trends: "趋势与观察"},
};

const zhTW: InsightsCopy = {
  forYou: "為你推薦",
  history: "歷史記錄",
  learning: "學習情況",
  empty: "目前還沒有洞察。",
  whyAmISeeingThis: "為什麼會看到這個？",
  later: "稍後",
  dismiss: "忽略",
  helpful: "有幫助",
  notHelpful: "沒有幫助",
  changeRating: "變更你的回饋",
  withdrawRating: "撤回回饋",
  addDetail: "新增詳細資訊（選填）",
  notePlaceholder: "還有什麼想補充的嗎？",
  submit: "提交回饋",
  cancel: "取消",
  freshnessAsOf: "更新於",
  actionFailed: "操作失敗，請重試。",
  priority: {high: "高優先順序", medium: "中優先順序", low: "低優先順序"},
  learningConfirmedTitle: "Billie 已確認的內容",
  learningPendingTitle: "仍在學習",
  learningHistoryTitle: "學習歷史",
  learningEmpty: "Billie 還沒有從你的交易中學到任何東西。",
  learningReject: "這個不對",
  learningFeedbackSummary: "洞察回饋",
  positiveReasons: {
    accurate_information: "資訊準確",
    relevant_to_my_goals: "與我的目標相關",
    actionable_advice: "建議具有可執行性",
    new_information: "新資訊",
    clear_explanation: "解釋清楚",
    other: "其他",
  },
  negativeReasons: {
    incorrect_information: "資訊不準確",
    not_relevant_to_me: "與我無關",
    already_knew_this: "我已經知道了",
    unrealistic_suggestion: "建議不切實際",
    too_repetitive: "內容太重複",
    poor_timing: "時機不恰當",
    unclear_explanation: "解釋不清楚",
    other: "其他",
  },
  emptyHint: "下次匯入或更新預算後，洞察會顯示在這裡。你隨時可以提問。",
  askBillie: "問問 Billie",
  loading: "正在載入洞察…",
  confidence: "信賴度",
  summaryTitle: "財務智慧摘要",
  groups: {priority: "優先洞察", actionable: "可執行洞察", recommendations: "建議", risksAndOpportunities: "風險與機會", trends: "趨勢與觀察"},
};

export const insightsMessages: Record<Locale, InsightsCopy> = {en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW};

export function useInsightsCopy(): InsightsCopy {
  const {locale} = useI18n();
  return insightsMessages[locale as Locale] ?? en;
}
