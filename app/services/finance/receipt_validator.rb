require "date"

module Finance
  # Receipt validation: what the numbers on a receipt prove, field by field. Shared with the TypeScript
  # clients (packages/finance-core/src/financial/receiptValidation.ts); both replay
  # packages/finance-core/fixtures/receipts/validate-cases.json and must agree on every status and reason.
  #
  # Deterministic. Input values are decimal strings as extracted or as a person typed them; the result says,
  # for each field, "ok", "needs_review" or "invalid", and why. The rule that matters most is the receipt's
  # own arithmetic:  subtotal + tax − discount + tip = total  (exactly, in the currency's smallest unit),
  # with tax left out when the receipt says prices include it. OCR confidence only ever adds a
  # "needs_review" hint for a field a person has not edited; it never makes a field "ok".
  module ReceiptValidator
    FIELDS = %w[merchant date currency total subtotal tax tip discount lineItems].freeze
    AMOUNT_FIELDS = %w[total subtotal tax tip discount].freeze
    # Below this an engine's confidence is shown as a hint to look. It is never used the other way round.
    OCR_REVIEW_HINT = 0.8
    RANK = {"ok" => 0, "needs_review" => 1, "invalid" => 2}.freeze

    module_function

    # A decimal string at scale 2 (¥1200 is 120000), checked against the currency's own precision.
    # Returns [minor, nil] or [nil, problem].
    def money_at_scale2(text, currency)
      match = /\A([+-]?)(\d+)(?:\.(\d+))?\z/.match(text.to_s.strip)
      return [nil, "unreadable"] unless match
      significant = match[3].to_s.sub(/0+\z/, "")
      return [nil, "precision"] if significant.length > exponent(currency)
      return [nil, "too_large"] if match[2].sub(/\A0+/, "").length > 11
      minor = match[2].to_i * 100 + significant.ljust(2, "0").to_i
      [(match[1] == "-" && minor != 0) ? -minor : minor, nil]
    end

    def exponent(currency) = [2, currency ? (Fx::Registry::UNITS[currency] || 2) : 2].min

    # One unit of the currency's smallest denomination, at scale 2: 1 for USD, 100 for JPY.
    def minor_step(currency) = 10**(2 - exponent(currency))

    def real_date?(text)
      match = /\A(\d{4})-(\d{2})-(\d{2})\z/.match(text.to_s)
      !!match && match[1].to_i >= 1900 && Date.valid_date?(match[1].to_i, match[2].to_i, match[3].to_i)
    end

    def present?(value) = !value.nil? && value.to_s.strip != ""

    # input: {"merchant", "date", "currency", "total", "subtotal", "tax", "tip", "discount",
    #         "lineItems" => [{"amount", "quantityCheck"}], "taxIncluded"}
    # options: {"today", "bookCurrency", "confidences" => {field => 0..1}, "issues" => [...],
    #           "currenciesSeen" => [...], "edited" => [field, ...]}
    def validate(input, options = {})
      input = input.transform_keys(&:to_s)
      options = options.transform_keys(&:to_s)
      edited = Array(options["edited"]).map(&:to_s).to_set
      issues = Array(options["issues"]).map(&:to_s).to_set
      bad = FIELDS.to_h { |name| [name, []] }
      look = FIELDS.to_h { |name| [name, []] }
      add = ->(list, name, reason) { list[name] << reason unless list[name].include?(reason) }
      fresh = ->(name) { !edited.include?(name) }

      # Currency first: it decides the precision of every amount.
      currency = present?(input["currency"]) ? input["currency"].to_s.strip.upcase : nil
      known = !currency.nil? && currency.match?(/\A[A-Z]{3}\z/) && Fx::Registry::UNITS.key?(currency)
      if currency.nil?
        add.call(look, "currency", "missing")
      elsif !known
        add.call(bad, "currency", "currency_unknown")
      else
        book = options["bookCurrency"].to_s.strip.upcase
        add.call(bad, "currency", "currency_differs_from_book") if book != "" && book != currency
        if fresh.call("currency")
          add.call(look, "currency", "currency_conflict") if Array(options["currenciesSeen"]).map { |code| code.to_s.upcase }.uniq.size > 1
          add.call(look, "currency", "currency_assumed") if issues.include?("currency_assumed")
        end
      end
      precision_currency = known ? currency : nil

      # Amounts: form, precision and sign.
      minor = {}
      AMOUNT_FIELDS.each do |name|
        raw = input[name]
        unless present?(raw)
          add.call(bad, "total", "missing") if name == "total"
          next
        end
        value, problem = money_at_scale2(raw, precision_currency)
        if problem
          add.call(bad, name, problem)
        elsif name == "total" && value <= 0
          add.call(bad, "total", "not_positive")
        elsif value.negative?
          add.call(bad, name, "negative")
        else
          minor[name] = value
        end
      end
      if fresh.call("total")
        add.call(look, "total", "total_inferred") if issues.include?("total_inferred")
        add.call(look, "total", "multiple_totals") if issues.include?("multiple_totals")
      end
      %w[tax tip discount].each { |name| add.call(look, name, "exceeds_total") if minor[name] && minor["total"] && minor[name] > minor["total"] }

      # The receipt's arithmetic. Only an exact match in the currency's smallest unit balances.
      tax_included = input["taxIncluded"] == true
      arithmetic = {"checked" => false, "balanced" => nil, "expectedMinor" => nil, "differenceMinor" => nil}
      readable = AMOUNT_FIELDS.all? { |name| !present?(input[name]) || minor.key?(name) }
      if minor["total"] && minor["subtotal"] && readable
        tax = tax_included ? 0 : (minor["tax"] || 0)
        tip = minor["tip"] || 0
        discount = minor["discount"] || 0
        expected = minor["subtotal"] + tax - discount + tip
        difference = minor["total"] - expected
        balanced = difference.abs < minor_step(precision_currency)
        arithmetic = {"checked" => true, "balanced" => balanced, "expectedMinor" => expected, "differenceMinor" => difference}
        unless balanced
          if tip > 0 && minor["total"] == expected - tip
            add.call(look, "total", "tip_not_in_total")
            add.call(look, "tip", "tip_not_in_total")
          elsif discount > 0 && minor["total"] == expected + discount
            add.call(look, "total", "discount_not_in_total")
            add.call(look, "discount", "discount_not_in_total")
          else
            AMOUNT_FIELDS.each { |name| add.call(look, name, "arithmetic_mismatch") if minor.key?(name) && !(name == "tax" && tax_included) }
          end
        end
      end

      # Line items: informative. Engines drop lines, so a mismatch asks for a look and blocks nothing.
      items = Array(input["lineItems"]).map { |item| item.transform_keys(&:to_s) }
      add.call(look, "lineItems", "quantity_mismatch") if items.any? { |item| item["quantityCheck"] == "mismatch" }
      item_minor = items.map { |item| present?(item["amount"]) ? money_at_scale2(item["amount"], nil).first : nil }
      if items.any? && item_minor.none?(&:nil?)
        sum = item_minor.sum
        discount = minor["discount"] || 0
        target = minor["subtotal"] || (minor["total"] && minor["total"] - (tax_included ? 0 : (minor["tax"] || 0)) - (minor["tip"] || 0) + discount)
        add.call(look, "lineItems", "items_mismatch") if target && ![target, target - discount, target + discount].include?(sum)
      end

      add.call(look, "merchant", "missing") unless present?(input["merchant"])

      if !present?(input["date"])
        add.call(bad, "date", "missing")
      elsif !real_date?(input["date"])
        add.call(bad, "date", "date_invalid")
      else
        if real_date?(options["today"])
          day = Date.iso8601(input["date"])
          today = Date.iso8601(options["today"])
          if day > today + 1
            add.call(look, "date", "date_future")
          elsif (today - day).to_i > 3653
            add.call(look, "date", "date_old")
          end
        end
        add.call(look, "date", "date_ambiguous") if fresh.call("date") && issues.include?("date_ambiguous")
      end

      # OCR confidence: a hint to look at a value nobody has touched. Never the reverse.
      confidences = (options["confidences"] || {}).transform_keys(&:to_s)
      FIELDS.each do |name|
        confidence = confidences[name]
        has = (name == "lineItems") ? items.any? : present?(input[name])
        add.call(look, name, "low_ocr_confidence") if has && fresh.call(name) && confidence.is_a?(Numeric) && confidence < OCR_REVIEW_HINT
      end

      fields = FIELDS.to_h do |name|
        status = if bad[name].any?
          "invalid"
        else
          look[name].any? ? "needs_review" : "ok"
        end
        [name, {"status" => status, "reasons" => bad[name] + look[name]}]
      end
      {"fields" => fields, "status" => fields.values.map { |check| check["status"] }.max_by { |status| RANK.fetch(status) }, "arithmetic" => arithmetic}
    end

    # Whether the amounts may be relied on without a person: none is invalid and, when the receipt
    # prints a subtotal, the sum is exactly the total. Engine confidence plays no part.
    def reconciles?(validation)
      AMOUNT_FIELDS.none? { |name| validation.dig("fields", name, "status") == "invalid" } && validation.dig("arithmetic", "balanced") != false
    end
  end
end
