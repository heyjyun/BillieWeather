module Finance
  module Financing
    # How far a loan has progressed, by principal and by time.
    #
    #   principal_repaid_ratio = (original - outstanding) / original
    #   term_elapsed_ratio     = (on - origination_on) / (maturity_on - origination_on) in days
    #
    # Conventions:
    # - A ratio that cannot be computed is nil and its inputs are listed in `missing` (status stays
    #   :ok as long as one ratio is computable; neither -> :incomplete). An original principal of
    #   zero is treated as missing.
    # - outstanding > original -> :unsupported :principal_increased (capitalised interest/fees or a
    #   redraw): a progress bar would be misleading. Negative amounts -> :unsupported.
    # - term_elapsed_ratio is clamped to [0, 1] (before origination = 0, after maturity = 1) with
    #   `term_status` :not_started / :in_term / :past_maturity. The principal ratio needs no clamp.
    # - maturity_on <= origination_on -> :unsupported :invalid_term. Ratios use Decimals::RATIO_SCALE.
    class RepaymentProgress
      Progress = Data.define(:principal_repaid_ratio, :principal_repaid, :term_elapsed_ratio, :term_status)

      def self.for(original_principal:, outstanding_principal:, on:, origination_on: nil, maturity_on: nil)
        original = Decimals.parse(original_principal)
        outstanding = Decimals.parse(outstanding_principal)
        return Result.unsupported(:negative_amount) if [ original, outstanding ].compact.any?(&:negative?)
        if original&.positive? && outstanding && outstanding > original
          return Result.unsupported(:principal_increased)
        end
        if origination_on && maturity_on && maturity_on <= origination_on
          return Result.unsupported(:invalid_term)
        end

        missing = []
        principal_ratio = principal_repaid = nil
        if original.nil? || original.zero?
          missing << :original_principal
        elsif outstanding.nil?
          missing << :outstanding_principal
        else
          principal_repaid = original - outstanding
          principal_ratio = Decimals.ratio(Decimals.div(principal_repaid, original))
        end

        term_ratio = term_status = nil
        term_missing = { origination_on:, maturity_on:, on: }.select { |_key, value| value.nil? }.keys
        if term_missing.any?
          missing.concat(term_missing)
        else
          term_status, term_ratio = term(origination_on, maturity_on, on)
        end

        return Result.incomplete(missing) if principal_ratio.nil? && term_ratio.nil?

        Result.ok(Progress.new(principal_repaid_ratio: principal_ratio, principal_repaid:,
                               term_elapsed_ratio: term_ratio, term_status:), missing: missing)
      rescue Decimals::InvalidNumber
        Result.unsupported(:invalid_number)
      end

      def self.term(origination_on, maturity_on, on)
        return [ :not_started, BigDecimal(0) ] if on <= origination_on
        return [ :past_maturity, BigDecimal(1) ] if on >= maturity_on

        elapsed = Decimals.div(BigDecimal((on - origination_on).to_i), BigDecimal((maturity_on - origination_on).to_i))
        [ :in_term, Decimals.ratio(elapsed) ]
      end
      private_class_method :term
    end
  end
end
