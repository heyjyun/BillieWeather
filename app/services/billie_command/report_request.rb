module BillieCommand
  # Explicit report-generation requests ("make a spending report for last month", "给我做一份上个月的支出报告")
  # route to the Report Builder (navigation.open page=reports tab=builder request=<text>) before the intent
  # router and System One, whose spending/income/navigation rules would otherwise consume them as ordinary
  # queries. Deterministic, no AI: a report noun AND a creation cue, no negation. Plain navigation
  # ("open reports", "打开报表") has no creation cue and keeps its own rule.
  # Mirrors clients/universal/src/commands/reportRequest.ts; both are held to the same corpus,
  # test/fixtures/files/billie_command/report_requests.json.
  module ReportRequest
    NOUNS = %w[report 报告 报表 報告 報表 レポート 報告書 보고서 리포트 informe reporte].freeze
    CUES = ["make", "create", "generate", "build", "prepare", "draft", "produce", "give me", "show me", "i want", "i need", "can you",
      "做", "生成", "制作", "製作", "创建", "建立", "出一份", "来一份", "來一份", "给我", "給我", "帮我", "幫我",
      "作成", "作って", "作る", "만들", "생성", "작성",
      "crear", "crea", "genera", "generar", "hacer", "haz", "prepara", "dame"].freeze
    NEGATIONS = ["don't", "dont", "do not", "never", "不要", "别", "別", "不用", "しないで", "하지 마", "no hagas", "no crees"].freeze
    MAX_REQUEST = 200 # Registry navigation.open `request` max
    RULE_ID = "report_request"

    module_function

    # The Build-with-AI request to open the Report Builder with, or nil when the text isn't one.
    def match(input)
      original = input.to_s.strip.gsub(/\s+/, " ")
      text = original.downcase
      return nil if text.empty? || text.length > MAX_REQUEST
      return nil unless NOUNS.any? { |noun| text.include?(noun) }
      return nil unless CUES.any? { |cue| term?(text, cue) }
      return nil if NEGATIONS.any? { |negation| term?(text, negation) }
      original
    end

    def plan(input)
      request = match(input) or return nil
      Protocol.sanitize_plan({"kind" => "plan", "steps" => [{"intent" => "navigation.open",
                                                             "parameters" => {"page" => "reports", "tab" => "builder", "request" => request}}]})
    end

    # Latin words match on a word start ("make" not inside "remake"); CJK/Hangul terms as substrings.
    def term?(text, term)
      term.ascii_only? ? text.match?(/(?:\A|[^a-z])#{Regexp.escape(term)}/) : text.include?(term)
    end
  end
end
