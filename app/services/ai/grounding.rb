require "bigdecimal"

module Ai
  # BAIE Phase 14 (cross-module grounded answers): every number an agent states about the person's finances must be
  # traceable to an authoritative BillieWeather tool result (or to the person's own words), or be labelled as an
  # estimate. Deterministic, no model call. An untraceable number is withheld from the answer (replaced by a
  # placeholder) and the answer gains a note; the check never adds a number of its own.
  #
  # A number is traceable when, at the precision it is written with, it equals
  #   - a number in a tool result (sign ignored: a tool's -40.00 expense is "$40"),
  #   - the sum or difference of two such numbers (e.g. budget minus spent), or
  #   - a percentage of two such numbers (a / b × 100),
  #   - or a number in the person's own messages.
  # Not claims: dates, times, calendar years and single digits without a currency mark (ordinals, list markers, "3 months").
  module Grounding
    Claim = Data.define(:token, :value, :decimals, :status)
    Result = Data.define(:text, :claims) do
      def withheld = claims.select { |claim| claim.status == :withheld }
      def estimates = claims.select { |claim| claim.status == :estimate }
      def grounded? = withheld.empty?
      def to_h = {checked: claims.size, traceable: claims.count { |c| c.status == :traceable }, estimates: estimates.size, withheld: withheld.size}
    end

    CURRENCY = /(?:[$€£¥₩₹]|US\$|HK\$|NT\$|RMB|USD|EUR|GBP|JPY|CNY|KRW|TWD|HKD|CAD|AUD|CHF|SGD|MXN|INR)/
    NUMBER = /
      (?<![\w.\/:-])
      (?<cur>#{CURRENCY}\s?)?
      (?<sign>[-−])?
      (?<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)
      (?<pct>\s?%)?
      (?<suffix>\s?(?:#{CURRENCY}|元|块|美元|円|원|欧元))?
      (?![\w\/:]|\.\d|-\d)
    /x
    DATE = /\b\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b\d{1,2}:\d{2}\b/
    # Estimate labels (in the sentence of the number). "about" etc. only count as a label, never as evidence.
    ESTIMATE = /\b(?:estimate[ds]?|estimated|approximately|approx\.?|roughly|projected|projection|forecast(?:ed)?|uncalibrated)\b|[~≈]|約|约|大约|大約|估计|估計|预计|預計|预测|預測|대략|약\s|추정|예상|aproximadamente|estimad[oa]s?|およそ|見込み|推定|予測/i
    SENTENCE = /[^.!?。！？\n]*(?:[.!?。！？\n]|\z)/
    PAIR_LIMIT = 300

    module_function

    # text: the agent's answer. evidence: tool outputs (Hashes or JSON strings). person: the person's own messages.
    def check(text:, evidence:, person: [], placeholder: I18n.t("billie.ai.ask.unverified_number", default: "[unverified]"))
      values = numbers_in(evidence)
      spoken = numbers_in(person)
      claims = []
      masked = text.to_s.gsub(DATE) { |m| "\u0000" * m.length }
      output = +""
      cursor = 0
      sentences = sentence_spans(text.to_s)
      masked.to_enum(:scan, NUMBER).each do
        match = Regexp.last_match
        token = text[match.begin(0)...match.end(0)]
        number = match[:num]
        currency = match[:cur] || match[:suffix]
        next if number.include?("\u0000")
        value = BigDecimal(number.delete(","))
        decimals = number.include?(".") ? number.split(".").last.size : 0
        unless currency || match[:pct] || decimals.positive?
          next if value < 10
          next if value.between?(1900, 2100) && decimals.zero? && !number.include?(",")
        end
        status = if traceable?(value, decimals, values, percent: match[:pct].present?) || matches?(value, decimals, spoken)
          :traceable
        elsif ESTIMATE.match?(sentence_at(sentences, match.begin(0)))
          :estimate
        else
          :withheld
        end
        claims << Claim.new(token: token.strip, value: value, decimals: decimals, status: status)
        next unless status == :withheld
        output << text[cursor...match.begin(0)] << placeholder
        cursor = match.end(0)
      end
      output << text.to_s[cursor..].to_s
      Result.new(text: output, claims: claims)
    end

    def traceable?(value, decimals, values, percent:)
      return true if matches?(value, decimals, values)
      pool = values.first(PAIR_LIMIT)
      pool.each_with_index do |a, i|
        pool.each_with_index do |b, j|
          next if j < i
          return true if same?(value, a + b, decimals) || same?(value, (a - b).abs, decimals)
        end
      end
      if percent
        pool.each { |a| pool.each { |b| return true if b.nonzero? && a != b && same?(value, (a / b * 100).abs, decimals) } }
      end
      false
    end

    def matches?(value, decimals, values) = values.any? { |candidate| same?(value, candidate, decimals) }

    # Equal at the precision the claim is written with (47.5 ≈ 47.50; $48 ≈ 47.50; 12% ≈ 12.4).
    def same?(claim, candidate, decimals)
      candidate = candidate.abs
      claim == candidate || claim == candidate.round(decimals, BigDecimal::ROUND_HALF_UP) ||
        (decimals.positive? && claim.round(decimals) == candidate.round(decimals, BigDecimal::ROUND_HALF_UP))
    end

    # Every number in tool results: JSON numbers and numbers inside strings ("$1,234.50", "47.5").
    def numbers_in(items)
      found = Set.new
      walk = lambda do |node|
        case node
        when Hash then node.each_value { |v| walk.call(v) }
        when Array then node.each { |v| walk.call(v) }
        when Numeric then found << BigDecimal(node.to_s).abs
        when String
          parsed = begin
            (JSON.parse(node) if node.lstrip.start_with?("{", "["))
          rescue
            nil
          end
          if parsed
            walk.call(parsed)
          else
            node.scan(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/) { |n| found << BigDecimal(n.delete(",")) }
          end
        when BigDecimal then found << node.abs
        end
      end
      walk.call(items)
      found.to_a.sort
    end

    def sentence_spans(text)
      spans = []
      text.scan(SENTENCE) { spans << [Regexp.last_match.begin(0), Regexp.last_match.end(0), Regexp.last_match(0)] }
      spans
    end

    def sentence_at(spans, index) = spans.find { |from, to, _| index >= from && index < to }&.last.to_s
  end
end
