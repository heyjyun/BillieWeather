module Tax
  # Deterministic tax arithmetic for one verified rule pack (BAIE System 0). BigDecimal only; every step is
  # recorded with its rule parameter and source, so the result can be reproduced and explained. No model is
  # involved, and nothing here decides what the inputs are (Tax::Assessment does, with provenance).
  #
  # Coverage is exactly the pack's "calculated" list. Rounding: each tax component is rounded half up to
  # cents; the bracket formula is used (the IRS tax tables round taxable income under $100,000 to $50 rows, so
  # a filed return can differ by a few dollars, which the assessment states as an assumption).
  class Calculator
    class Unsupported < StandardError; end

    Step = Data.define(:code, :amount, :detail, :source_url)

    attr_reader :pack, :steps

    def initialize(pack)
      @pack = pack
      @params = pack.parameters
      @steps = []
    end

    # wages: W-2 style wages (Social Security wages assumed equal). se_net: net profit from self-employment.
    def compute(filing_status:, wages: Money.zero, se_net: Money.zero, aged_or_blind_count: 0)
      brackets = @params.dig("brackets", filing_status) or raise Unsupported, "filing_status:#{filing_status}"
      se = self_employment(wages, se_net)
      half = Money.cents(se[:tax] * BigDecimal(@params.dig("self_employment", "deductible_fraction")))
      step(:deduction_half_se_tax, half, {"fraction" => @params.dig("self_employment", "deductible_fraction")}, "self_employment")
      agi = wages + se_net - half
      step(:adjusted_gross_income, agi, {"wages" => Money.to_s(wages), "self_employment_net" => Money.to_s(se_net), "minus_half_se_tax" => Money.to_s(half)}, nil)
      standard = BigDecimal(@params.dig("standard_deduction", filing_status))
      extra = additional_standard_deduction(filing_status, aged_or_blind_count)
      deduction = standard + extra
      step(:standard_deduction, deduction, {"base" => Money.to_s(standard), "aged_or_blind" => Money.to_s(extra)}, "standard_deduction")
      taxable = [agi - deduction, Money.zero].max
      step(:taxable_income, taxable, {}, nil)
      income_tax = Money.cents(bracket_tax(brackets, taxable))
      step(:income_tax, income_tax, {"filing_status" => filing_status}, "brackets")
      additional = additional_medicare(filing_status, wages, se[:net_earnings])
      total = income_tax + se[:tax] + (additional || Money.zero)
      step(:total_tax, total, {}, nil)
      {
        "adjusted_gross_income" => agi, "standard_deduction" => deduction, "taxable_income" => taxable, "income_tax" => income_tax,
        "self_employment_tax" => se[:tax], "additional_medicare_tax" => additional, "total_tax" => total,
        "marginal_rate" => marginal_rate(brackets, taxable)
      }
    end

    private

    def step(code, amount, detail, component)
      url = component && @pack.source_for(component)&.fetch("url")
      @steps << Step.new(code: code.to_s, amount: amount, detail: detail, source_url: url)
    end

    def self_employment(wages, se_net)
      p = @params.fetch("self_employment")
      net_earnings = se_net * BigDecimal(p.fetch("net_earnings_factor"))
      if net_earnings < BigDecimal(p.fetch("min_net_earnings"))
        step(:self_employment_tax, Money.zero, {"net_earnings" => Money.to_s([net_earnings, Money.zero].max), "below_minimum" => p.fetch("min_net_earnings")}, "self_employment")
        return {tax: Money.zero, net_earnings: Money.zero}
      end
      ss_base = [[net_earnings, BigDecimal(p.fetch("wage_base")) - wages].min, Money.zero].max
      tax = Money.cents(ss_base * BigDecimal(p.fetch("ss_rate")) + net_earnings * BigDecimal(p.fetch("medicare_rate")))
      step(:self_employment_tax, tax, {"net_earnings" => Money.to_s(net_earnings), "social_security_base" => Money.to_s(ss_base),
        "wage_base" => p.fetch("wage_base"), "ss_rate" => p.fetch("ss_rate"), "medicare_rate" => p.fetch("medicare_rate")}, "self_employment")
      {tax: tax, net_earnings: net_earnings}
    end

    def additional_standard_deduction(filing_status, count)
      return Money.zero unless count.to_i.positive?
      married = %w[married_filing_jointly married_filing_separately qualifying_surviving_spouse].include?(filing_status)
      BigDecimal(@params.dig("additional_standard_deduction_aged_or_blind", married ? "married" : "unmarried")) * count.to_i
    end

    # Additional Medicare Tax on self-employment income (Form 8959 Part II), when the pack calculates it;
    # nil when it does not (the assessment lists it as not calculated).
    def additional_medicare(filing_status, wages, net_earnings)
      return nil unless @pack.calculates?("additional_medicare_tax_on_se_income")
      p = @params.fetch("additional_medicare")
      threshold = [BigDecimal(p.dig("thresholds", filing_status)) - wages, Money.zero].max
      amount = Money.cents([net_earnings - threshold, Money.zero].max * BigDecimal(p.fetch("rate")))
      step(:additional_medicare_tax, amount, {"threshold_after_wages" => Money.to_s(threshold), "rate" => p.fetch("rate")}, "additional_medicare")
      amount
    end

    def bracket_tax(brackets, taxable)
      brackets.sum(Money.zero) do |bracket|
        low = BigDecimal(bracket["from"])
        next Money.zero if taxable <= low
        high = bracket["up_to"] && BigDecimal(bracket["up_to"])
        ((high ? [taxable, high].min : taxable) - low) * BigDecimal(bracket["rate"])
      end
    end

    def marginal_rate(brackets, taxable)
      bracket = brackets.reverse.find { |candidate| taxable > BigDecimal(candidate["from"]) } || brackets.first
      bracket["rate"]
    end
  end
end
