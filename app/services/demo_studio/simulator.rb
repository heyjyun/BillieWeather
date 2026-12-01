require "bigdecimal"
require "bigdecimal/util"

module DemoStudio
  # Simulates one persona day by day from start_on through as_of + HORIZON, deterministically from a seed
  # (same profile + seed + months + currencies + as_of => byte-identical plan). Pure Ruby: no database.
  #
  # The result separates what happened by as_of (history: written to the workspace ledger by Generator)
  # from what happens after it (ground truth: kept only in DemoStudio::Workspace#ground_truth and used
  # to score the real prediction engines). Nothing after as_of is ever written as a ledger row.
  class Simulator
    HORIZON = 90
    HORIZONS = [30, 60, 90].freeze
    LIQUID_TYPES = %w[checking savings cash payment_app].freeze
    # Reference rates (units of USD per unit) used only to express ground truth in the base currency.
    # Evaluation states that they are reference rates, not the stored FX sheet.
    REFERENCE_USD = {"USD" => 1, "EUR" => 1.08, "GBP" => 1.27, "CAD" => 0.73, "AUD" => 0.66, "NZD" => 0.6,
                     "SGD" => 0.74, "HKD" => 0.128, "CNY" => 0.138, "JPY" => 0.0067}.transform_values { |value| BigDecimal(value.to_s) }.freeze
    BEHAVIOURS = {
      "prompt" => {late: -4..3, default: 0.0, partial: 0.0},
      "late" => {late: 8..38, default: 0.03, partial: 0.25},
      "very_late" => {late: 40..115, default: 0.12, partial: 0.35},
      "defaulter" => {late: 60..140, default: 0.65, partial: 0.2}
    }.freeze

    Plan = Data.define(:profile_key, :seed, :start_on, :as_of, :base_currency, :foreign_currency, :accounts, :rows, :invoices, :receipts, :anomalies, :truth)

    def initialize(profile_key:, seed:, months:, as_of:, base_currency: nil, currencies: [])
      @key = profile_key.to_s
      @profile = Profiles.fetch(@key)
      @seed = Integer(seed)
      @random = Random.new(@seed)
      @as_of = as_of
      @months = Integer(months)
      @start_on = (as_of << @months) + 1
      @end_on = as_of + HORIZON
      @base = (base_currency.presence || @profile[:base_currency]).to_s
      extra = Array(currencies).map(&:to_s) - [@base]
      @foreign = extra.first || ((@profile[:foreign_default] == @base) ? @base : @profile[:foreign_default])
    end

    def call
      @accounts = @profile[:accounts].map do |spec|
        currency = currency_for(spec[:currency])
        spec.merge(currency: currency, opening: round(spec[:opening], currency))
      end
      @by_key = @accounts.index_by { |account| account[:key] }
      @balances = @accounts.to_h { |account| [account[:key], account[:opening]] }
      @rows = []
      @anomalies = []
      @invoices = build_invoices
      payments = @invoices.flat_map { |invoice| invoice[:payments].map { |payment| payment.merge(invoice: invoice) } }.group_by { |payment| payment[:on] }
      shocks = @profile[:shocks].group_by { |shock| @as_of + shock[:offset] }
      # Labelled anomalies are scheduled up front and simulated in the daily loop, so balances and the
      # ground truth include them exactly as the ledger will.
      duplicate_on = (@as_of - @random.rand(10..70) if @profile[:anomalies].include?("duplicate_charge"))
      new_merchant = if @profile[:anomalies].include?("new_merchant")
        account = @profile[:spending].first[:account]
        {date: @as_of - @random.rand(5..40), account: account, amount: -round(@random.rand(600..1400), currency_of(account))}
      end
      daily_totals = {}

      (@start_on..@end_on).each do |date|
        month_index = (date.year * 12 + date.month) - (@start_on.year * 12 + @start_on.month)
        growth = (1 + @profile[:spending_growth].to_f)**month_index
        income_rows(date)
        bill_rows(date)
        spending_rows(date, growth)
        if duplicate_on && date >= duplicate_on && date <= @as_of && (original = @rows.rfind { |row| row[:spend] && row[:date] == date })
          post(date, original[:account], original[:amount], original[:description], original[:category], channel: "statement", anomaly: "duplicate_charge")
          @anomalies << anomaly_label(date, "duplicate_charge", original[:account], original[:description], -original[:amount])
          duplicate_on = nil
        end
        if new_merchant && date == new_merchant[:date]
          post(date, new_merchant[:account], new_merchant[:amount], "Velvet Crown Jewelers", "Gifts", channel: "statement", anomaly: "new_merchant")
          @anomalies << anomaly_label(date, "new_merchant", new_merchant[:account], "Velvet Crown Jewelers", -new_merchant[:amount])
        end
        Array(payments[date]).each do |payment|
          invoice = payment[:invoice]
          post(date, invoice[:account], payment[:amount], "Payment #{invoice[:number]} #{invoice[:customer]}", "Side income", channel: "statement", invoice: invoice[:number])
        end
        Array(shocks[date]).each do |shock|
          post(date, shock[:account], -round(shock[:amount], currency_of(shock[:account])), shock[:name], shock[:category], channel: "statement", anomaly: shock[:anomaly])
          @anomalies << anomaly_label(date, shock[:anomaly], shock[:account], shock[:name], shock[:amount]) if shock[:anomaly] && date <= @as_of
        end
        transfer_rows(date)
        interest_rows(date)
        daily_totals[date] = @balances.dup
      end

      history_rows = @rows.select { |row| row[:date] <= @as_of }
      Plan.new(profile_key: @key, seed: @seed, start_on: @start_on, as_of: @as_of, base_currency: @base, foreign_currency: @foreign,
        accounts: @accounts, rows: history_rows, invoices: @invoices, receipts: pick_receipts(history_rows), anomalies: @anomalies,
        truth: ground_truth(daily_totals))
    end

    private

    # ---- cash flows -------------------------------------------------------------------------------

    def income_rows(date)
      @profile[:income].each do |income|
        next unless income[:days].map { |day| [day, date.end_of_month.day].min }.include?(date.day)
        next if income[:every] && (date.month % income[:every]).nonzero?
        amount = income[:amount].to_f * jitter(income[:jitter])
        amount *= income[:cut][:factor] if income[:cut] && date >= @as_of + income[:cut][:offset]
        post(date, income[:account], round(amount, currency_of(income[:account])), income[:name], income[:category], channel: "statement")
      end
    end

    def bill_rows(date)
      @profile[:bills].each do |bill|
        day = [bill[:day], date.end_of_month.day].min
        next unless date.day == day
        amount = bill[:amount].to_f * jitter(bill[:jitter])
        post(date, bill[:account], -round(amount, currency_of(bill[:account])), bill[:name], bill[:category], channel: "statement", bill: true)
      end
    end

    def spending_rows(date, growth)
      @profile[:spending].each do |spend|
        next if spend[:months_mod] && date.month % spend[:months_mod][0] != spend[:months_mod][1]
        probability = spend[:per_month].to_f / date.end_of_month.day
        next unless @random.rand < probability
        amount = spend[:mean] * growth * [0.25, 1 + spend[:spread] * gaussian].max
        post(date, spend[:account], -round(amount, currency_of(spend[:account])), spend[:merchant], spend[:category], channel: "statement", spend: true)
      end
    end

    def transfer_rows(date)
      @profile[:transfers].each do |transfer|
        next unless date.day == [transfer[:day], date.end_of_month.day].min
        from, to = transfer.values_at(:from, :to)
        next unless currency_of(from) == currency_of(to)
        amount = if transfer[:pay_balance] then -@balances[to]
        elsif transfer[:pay_fraction] then -@balances[to] * BigDecimal(transfer[:pay_fraction].to_s)
        else BigDecimal(transfer[:amount].to_s)
        end
        amount = round([amount, BigDecimal(0)].max, currency_of(from))
        next unless amount.positive?
        # A transfer never overdraws the paying account by more than the scheduled amount would; the
        # overextended persona still overdraws through bills, which is the point of that persona.
        @rows << {date: date, kind: "transfer", from: from, to: to, amount: amount, description: "Transfer to #{@by_key[to][:name]}"}
        @balances[from] -= amount
        @balances[to] += amount
      end
    end

    # Savings earn monthly interest (3% a year), so every savings account has statement activity and a
    # bank-printed closing balance each month, as a real one does.
    def interest_rows(date)
      return unless date == date.end_of_month
      @accounts.select { |account| account[:type] == "savings" }.each do |account|
        interest = round(@balances[account[:key]] * BigDecimal("0.0025"), account[:currency])
        post(date, account[:key], interest, "Interest Paid", "Investment income", channel: "statement") if interest.positive?
      end
    end

    def post(date, account, amount, description, category, channel:, **extra)
      return if amount.zero?
      @rows << {date: date, kind: "entry", account: account, amount: amount, description: description, category: category, channel: channel}.merge(extra)
      @balances[account] += amount
    end

    # ---- receivables ------------------------------------------------------------------------------

    def build_invoices
      number = 1000
      @profile[:customers].flat_map do |customer|
        account = customer[:account]
        currency = currency_for(customer[:currency])
        behaviour = BEHAVIOURS.fetch(customer[:behavior])
        list = []
        date = @start_on + @random.rand(0..12)
        while date <= @end_on
          gap = (30.0 / customer[:per_month]).round
          amount = round(customer[:mean] * [0.35, 1 + 0.3 * gaussian].max, currency)
          due = date + customer[:terms]
          defaulted = @random.rand < behaviour[:default]
          payments = []
          unless defaulted
            paid_on = due + @random.rand(behaviour[:late])
            if @random.rand < behaviour[:partial]
              first = round(amount * BigDecimal(@random.rand(0.3..0.6).round(2).to_s), currency)
              first_on = [date + 1, paid_on - @random.rand(10..30)].max
              payments << {on: first_on, amount: first} if first.positive? && first < amount
            end
            payments << {on: paid_on, amount: amount - payments.sum { |payment| payment[:amount] }}
          end
          number += 1
          list << {number: "INV-#{number}", customer: customer[:name], behaviour: customer[:behavior], account: account, currency: currency,
                   amount: amount, issued_on: date, due_on: due, defaulted: defaulted, payments: payments,
                   write_off_on: (due + 120 if defaulted)}
          date += [gap + @random.rand(-4..4), 5].max
        end
        list
      end
    end

    # ---- anomalies --------------------------------------------------------------------------------

    def anomaly_label(date, kind, account, description, amount)
      {"date" => date.iso8601, "kind" => kind, "account" => account, "description" => description, "amount" => decimal(amount)}
    end

    def pick_receipts(history)
      candidates = history.select { |row| row[:spend] && row[:date] > @as_of - 60 && row[:date] <= @as_of }
      candidates.sort_by { |row| [row[:date], row[:description], row[:amount]] }.each_slice([candidates.size / 8, 1].max).map(&:first).first(8)
    end

    # ---- ground truth -----------------------------------------------------------------------------

    def ground_truth(daily)
      liquid = @accounts.select { |account| LIQUID_TYPES.include?(account[:type]) }.map { |account| account[:key] }
      primary = @accounts.find { |account| account[:type] == "checking" }&.fetch(:key)
      total = ->(date) { liquid.sum(BigDecimal(0)) { |key| to_base(daily.fetch(date)[key], currency_of(key)) }.round(2) }
      start = total.call(@as_of)
      path = (@as_of..@end_on).map { |date| {"date" => date.iso8601, "liquid_base" => decimal(total.call(date)), "primary" => decimal(daily.fetch(date)[primary])} }
      horizons = HORIZONS.to_h do |days|
        window = path.first(days + 1)
        low = window.min_by { |point| BigDecimal(point["liquid_base"]) }
        low_primary = window.min_by { |point| BigDecimal(point["primary"]) }
        [days.to_s, {"end_balance" => window.last["liquid_base"], "net_change" => decimal(BigDecimal(window.last["liquid_base"]) - start),
                     "min_balance" => low["liquid_base"], "min_date" => low["date"], "shortfall" => BigDecimal(low["liquid_base"]).negative?,
                     "primary_min" => low_primary["primary"], "primary_overdraft" => BigDecimal(low_primary["primary"]).negative?,
                     "primary_overdraft_on" => window.find { |point| BigDecimal(point["primary"]).negative? }&.fetch("date")}]
      end
      future = @rows.select { |row| row[:date] > @as_of }.sort_by { |row| [row[:date], row[:description].to_s] }.map do |row|
        if row[:kind] == "transfer"
          {"date" => row[:date].iso8601, "kind" => "transfer", "from" => row[:from], "to" => row[:to], "amount" => decimal(row[:amount])}
        else
          {"date" => row[:date].iso8601, "kind" => "entry", "account" => row[:account], "amount" => decimal(row[:amount]), "description" => row[:description], "category" => row[:category]}
        end
      end
      cards = @accounts.select { |account| account[:type] == "credit_card" && account[:credit_limit] }
      utilisation = cards.sum { |card| -daily.fetch(@as_of)[card[:key]] } / [cards.sum { |card| BigDecimal(card[:credit_limit].to_s) }, BigDecimal(1)].max if cards.any?
      history_net = ->(from, to) { @rows.select { |row| row[:kind] == "entry" && row[:date] > from && row[:date] <= to && liquid.include?(row[:account]) }.sum(BigDecimal(0)) { |row| to_base(row[:amount], currency_of(row[:account])) } }
      {
        "dataset" => "demo-studio-ground-truth-v1",
        "as_of" => @as_of.iso8601, "horizon_days" => HORIZON, "base_currency" => @base, "foreign_currency" => @foreign,
        "fx_basis" => "reference_rates", "reference_rates_usd" => REFERENCE_USD.slice(@base, @foreign).transform_values { |value| value.to_s("F") },
        "liquid_accounts" => liquid, "primary_account" => primary,
        "start_liquid_base" => decimal(start),
        "cash_flow" => horizons,
        "daily_path" => path,
        "future_events" => future,
        "invoices" => @invoices.select { |invoice| invoice[:issued_on] <= @as_of }.filter_map { |invoice| invoice_truth(invoice) },
        "anomalies" => @anomalies,
        "signals" => {
          "net_flow_next_90" => decimal(path.last["liquid_base"].to_d - start),
          "net_flow_last_90" => decimal(history_net.call(@as_of - 90, @as_of)),
          "card_utilisation" => utilisation && decimal(utilisation.round(4)),
          "spending_growth_monthly" => @profile[:spending_growth].to_f,
          "shortfall_within_90" => horizons["90"]["shortfall"],
          "primary_overdraft_within_90" => horizons["90"]["primary_overdraft"]
        },
        "accounts_at_as_of" => @accounts.to_h { |account| [account[:key], decimal(daily.fetch(@as_of)[account[:key]])] }
      }
    end

    def invoice_truth(invoice)
      paid_by_as_of = invoice[:payments].select { |payment| payment[:on] <= @as_of }.sum(BigDecimal(0)) { |payment| payment[:amount] }
      return nil if paid_by_as_of >= invoice[:amount] || (invoice[:write_off_on] && invoice[:write_off_on] <= @as_of)
      settled = (invoice[:payments].last && invoice[:payments].sum { |payment| payment[:amount] } >= invoice[:amount]) ? invoice[:payments].last[:on] : nil
      days_to_settle = settled && (settled - @as_of).to_i
      {
        "number" => invoice[:number], "customer" => invoice[:customer], "behaviour" => invoice[:behaviour], "currency" => invoice[:currency],
        "amount" => decimal(invoice[:amount]), "outstanding_at_as_of" => decimal(invoice[:amount] - paid_by_as_of),
        "issued_on" => invoice[:issued_on].iso8601, "due_on" => invoice[:due_on].iso8601,
        "actual_settled_on" => settled&.iso8601, "never_paid" => invoice[:defaulted],
        "paid_late" => settled ? settled > invoice[:due_on] : true,
        "collected_within" => HORIZONS.to_h { |days| [days.to_s, !days_to_settle.nil? && days_to_settle <= days] }
      }
    end

    # ---- helpers ----------------------------------------------------------------------------------

    def currency_of(key) = @by_key.fetch(key)[:currency]

    # :base, :foreign (the first extra currency), or a literal ISO code (a second foreign currency).
    def currency_for(value)
      case value
      when :foreign then @foreign
      when :base, nil then @base
      else value.to_s
      end
    end

    def to_base(amount, currency)
      return amount if currency == @base
      (amount * REFERENCE_USD.fetch(currency) / REFERENCE_USD.fetch(@base)).round(2)
    end

    def round(value, currency)
      places = [Finance::Fx::Registry::UNITS.fetch(currency, 2).to_i, 2].min
      BigDecimal(value.to_s).round(places)
    end

    def jitter(spread) = spread.to_f.zero? ? 1.0 : [0.5, 1 + spread.to_f * gaussian].max

    # Box-Muller from the seeded generator only.
    def gaussian
      u1 = [@random.rand, Float::EPSILON].max
      Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math::PI * @random.rand)
    end

    def decimal(value) = BigDecimal(value.to_s).round(2).to_s("F")
  end
end
