module Finance
  # Values a person typed or confirmed for a receipt (web review form, the apps, the API), validated and
  # converted to columns. Blank means "unknown" (nil), never zero. Raises Ledger::Invalid with field codes.
  module ReceiptFields
    MONEY = %w[total subtotal tax tip discount].freeze

    module_function

    # Same comma rule as the clients (clients/universal/src/services/receipt.ts amountCents), but strict:
    # "12,50" is 12.50 (one comma, 1-2 final digits, no "."); "1,234" and "1,234.56" group thousands
    # (every group exactly 3 digits); anything else ("1,2,3", "12,5000", "1.234,56") stays unreadable
    # so it is rejected as amount_invalid instead of guessed.
    def plain_amount(text)
      clean = text.delete_prefix("$")
      return clean unless clean.include?(",")
      sign, digits = clean.match(/\A([+-]?)(.*)\z/).captures
      if digits.match?(/\A\d+,\d{1,2}\z/)
        "#{sign}#{digits.tr(",", ".")}"
      elsif digits.match?(/\A\d{1,3}(,\d{3})+(\.\d+)?\z/)
        "#{sign}#{digits.delete(",")}"
      else
        clean
      end
    end

    def clean(user, fields)
      fields = fields.to_h.stringify_keys.slice(*Receipt::EDITABLE)
      errors = []
      cleaned = {}
      fields.each do |name, raw|
        value = raw.is_a?(String) ? raw.strip : raw
        value = nil if value == ""
        cleaned[name.to_sym] = case name
        when "merchant_name" then value&.to_s&.squish&.first(200)
        when "purchased_on"
          unless value.nil?
            begin
              Date.iso8601(value.to_s)
            rescue
              errors << "purchased_on_invalid"
            end
          end
        when "purchased_at_time"
          (value.nil? || value.to_s.match?(/\A[0-2]\d:[0-5]\d\z/)) ? value : errors << "purchased_at_time_invalid"
        when *MONEY
          next cleaned[name.to_sym] = nil if value.nil?
          amount = BigDecimal(plain_amount(value.to_s), exception: false)
          if amount&.finite? && amount == amount.round(2) && amount.abs < 10**13
            %w[total tip discount].include?(name) ? amount.abs : amount
          else
            errors << "#{name}_invalid"
          end
        when "currency"
          (value.nil? || value.to_s.upcase.match?(/\A[A-Z]{3}\z/)) ? value&.to_s&.upcase : errors << "currency_invalid"
        when "direction" then Receipt::DIRECTIONS.include?(value) ? value : errors << "direction_invalid"
        when "payment_method" then (value.nil? || Receipt::PAYMENT_METHODS.include?(value)) ? value : errors << "payment_method_invalid"
        when "card_last4" then (value.nil? || value.to_s.match?(/\A\d{4}\z/)) ? value&.to_s : errors << "card_last4_invalid"
        when "receipt_number" then value&.to_s&.first(64)
        when "category"
          next cleaned[:category] = nil if value.nil?
          Category.valid_for?(user, value) ? value : errors << "category_invalid"
        when "bank_account_id"
          next cleaned[:bank_account_id] = nil if value.nil?
          user.finance_bank_accounts.exists?(id: value) ? value.to_i : errors << "account_not_found"
        end
      end
      raise Ledger::Invalid, errors.uniq if errors.any?
      cleaned
    end
  end
end
