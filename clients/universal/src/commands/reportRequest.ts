// Explicit report-generation requests ("make a spending report for last month", "给我做一份上个月的支出报告")
// open the Report Builder with the text as its Build-with-AI request, instead of being consumed by the
// ordinary local rules ("…spending…" → finance.spending, "show me …" → transactions.find). Deterministic:
// a report noun AND a creation cue, no negation. Plain navigation ("open reports", "打开报表") has no
// creation cue and stays navigation; questions about existing reports have neither cue form.
// Mirrors app/services/billie_command/report_request.rb; both are held to the same corpus,
// test/fixtures/files/billie_command/report_requests.json.

const NOUNS = ["report", "报告", "报表", "報告", "報表", "レポート", "報告書", "보고서", "리포트", "informe", "reporte"];
const CUES = [
  "make", "create", "generate", "build", "prepare", "draft", "produce", "give me", "show me", "i want", "i need", "can you",
  "做", "生成", "制作", "製作", "创建", "建立", "出一份", "来一份", "來一份", "给我", "給我", "帮我", "幫我",
  "作成", "作って", "作る", "만들", "생성", "작성",
  "crear", "crea", "genera", "generar", "hacer", "haz", "prepara", "dame",
];
const NEGATIONS = ["don't", "dont", "do not", "never", "不要", "别", "別", "不用", "しないで", "하지 마", "no hagas", "no crees"];
const MAX_REQUEST = 200; // navigation.open `request` / app.navigate `reportsRequest` maxLength

// Latin words match on word boundaries ("make" not in "remake"); CJK/Hangul terms match as substrings.
const has = (text: string, term: string) =>
  /^[\x00-\x7f]+$/.test(term) ? new RegExp(`(^|[^a-z])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text) : text.includes(term);

/** The Build-with-AI request to open the Report Builder with, or null when the text isn't one. */
export function reportRequest(input: string): string | null {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text || text.length > MAX_REQUEST) return null;
  if (!NOUNS.some((noun) => text.includes(noun))) return null;
  if (!CUES.some((cue) => has(text, cue))) return null;
  if (NEGATIONS.some((negation) => has(text, negation))) return null;
  return input.trim().replace(/\s+/g, " ");
}
