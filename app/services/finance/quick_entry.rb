module Finance
  # This parser only populates the normal manual form. The user reviews and saves through Ledger.
  module QuickEntry
    EXPENSE = %w[spent paid expense 支出 花了 gasto gasté gaste pagué pague 지출].freeze
    INCOME = %w[received earned income 收入 收到 ingreso recibí recibi cobré cobre 収入 수입].freeze
    PATTERN = /\A(#{(EXPENSE + INCOME).map { |word| Regexp.escape(word) }.join("|")})[[:space:]]+([0-9０-９]{1,12}(?:[.,．，][0-9０-９]{1,2})?)[[:space:]]+(.+)\z/i

    def self.parse(input)
      return unless input.is_a?(String) && input.length <= 195
      match = PATTERN.match(input.strip.gsub(/[ \t]+/, " "))
      return unless match
      direction, amount, description = match.captures
      description = description.sub(/\A(?:on|from|for)[[:space:]]+/i, "").strip
      amount = amount.unicode_normalize(:nfkc).tr(",", ".")
      return if description.empty? || description.length > 160 || BigDecimal(amount).zero?
      {kind: INCOME.include?(direction.downcase) ? "income" : "expense", amount: amount, description: description}
    end
  end
end
