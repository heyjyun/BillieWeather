# Formatting for the Fixed Assets pages. An unknown figure is shown as "Unknown" (translated) with the
# reason as a tooltip, never as 0.
module FixedAssetsHelper
  def asset_money(amount, currency, signed: false)
    return asset_unknown if amount.nil?
    text = finance_money(amount, currency)
    (signed && amount.positive?) ? "+#{text}" : text
  end

  def asset_percent(ratio, signed: false)
    return asset_unknown if ratio.nil?
    text = number_to_percentage(ratio.to_d * 100, precision: 1, strip_insignificant_zeros: false)
    (signed && ratio.positive?) ? "+#{text}" : text
  end

  def asset_unknown(reason = nil)
    tag.span(t("billie.fixed_assets.unknown"), class: "bw-muted bw-asset-unknown", title: reason)
  end

  def asset_tone(amount)
    return nil if amount.nil? || amount.zero?
    amount.positive? ? "is-up" : "is-down"
  end

  def asset_missing_hint(metrics)
    keys = Array(metrics[:missing])
    return if keys.empty?
    keys.map { |key| t("billie.fixed_assets.missing.#{key}") }.to_sentence
  end

  # Points for a valuation line chart: [{x:, y:, label:}] inside a width × height box with padding.
  def asset_chart_points(series, width:, height:, pad: 8)
    return [] if series.length < 2
    days = series.map { |row| row[:on].jd }
    values = series.map { |row| row[:amount].to_f }
    min_x, max_x = days.minmax
    top = finance_axis_max(values.max)
    span_x = [max_x - min_x, 1].max
    series.each_with_index.map do |row, index|
      x = pad + (days[index] - min_x) * (width - 2 * pad).to_f / span_x
      y = height - pad - values[index] * (height - 2 * pad) / top
      {x: x.round(1), y: y.round(1), row: row}
    end
  end

  # One Display Options figure for an asset card: {value:, tone:, note:} (value is HTML-safe text).
  # Presentation only; every number comes from Metrics, the Accounting Engine or the loan terms.
  def asset_card_figure(metric, asset, m, loan_terms: {})
    cur = asset.currency
    case metric
    when "current_value" then {value: asset_market_value(m, cur), note: asset_value_basis_note(m)}
    when "outstanding_debt"
      if asset.financing_unspecified? then {value: tag.span(t("billie.fixed_assets.financing.not_specified"), class: "bw-muted")}
      else {value: asset_money(m[:liabilities], cur)}
      end
    when "net_equity" then {value: asset_money(m[:equity], cur), tone: (m[:equity]&.negative? ? "fa-negative" : nil)}
    when "monthly_payment"
      terms = asset_terms(asset, loan_terms)
      payments = terms.map { |t| (t.payment_frequency == "monthly") ? t.scheduled_payment : nil }
      {value: (terms.any? && payments.none?(&:nil?)) ? asset_money(payments.sum, cur) : asset_unknown}
    when "repayment_progress"
      ratios = m[:loans].map { |l| l[:repaid_percent] }
      {value: (ratios.any? && ratios.none?(&:nil?)) ? asset_percent(ratios.sum / ratios.size) : asset_unknown}
    when "value_change"
      change = asset_value_change(asset)
      {value: asset_money(change, cur, signed: true), tone: asset_loss_tone(change)}
    when "acquisition_cost" then {value: asset_money(m[:cost_basis], cur)}
    when "unrealized_gain_loss" then {value: asset_money(m[:unrealized_change], cur, signed: true), tone: asset_loss_tone(m[:unrealized_change])}
    when "investment_return" then {value: asset_percent(m[:total_roi], signed: true), tone: asset_loss_tone(m[:total_roi])}
    when "monthly_net_cash_flow"
      flow = (m[:noi] && m[:annual_debt_service]) ? ((m[:noi] - m[:annual_debt_service]) / 12).round(2) : nil
      {value: asset_money(flow, cur, signed: true)}
    when "interest_paid"
      list = asset_terms(asset, loan_terms)
      # Recorded interest (the Financing Engine's LoanPayments#totals) wins; the schedule estimate is only a labelled fallback.
      if (recorded = asset_recorded_interest(list))
        {value: asset_money(recorded, cur), note: t("billie.fixed_assets.values.interest_recorded")}
      else
        paid = list.map { |t| asset_interest_paid(t) }
        {value: (paid.any? && paid.none?(&:nil?)) ? asset_money(paid.sum, cur) : asset_unknown, note: t("billie.fixed_assets.display.estimated_from_terms")}
      end
    when "interest_rate"
      rates = asset_terms(asset, loan_terms).map(&:contractual_rate)
      {value: if rates.size == 1 && rates.first
                number_to_percentage(rates.first, precision: 3, strip_insignificant_zeros: true)
              else
                ((rates.size > 1) ? t("billie.fixed_assets.display.multiple") : asset_unknown)
              end}
    when "valuation_date" then {value: m[:value_on] ? safe_join([finance_date(m[:value_on]), asset_stale_badge(m)].compact, " ") : asset_unknown}
    when "net_book_value", "accumulated_depreciation"
      summary = asset_accounting_summary(asset)
      key = (metric == "net_book_value") ? :net_book_value : :accumulated_depreciation
      {value: (summary && summary[key]) ? asset_money((summary[key] * asset.share).round(2), cur) : asset_unknown}
    end
  end

  def asset_terms(asset, loan_terms) = asset.liability_links.filter_map { |link| loan_terms[link.bank_account_id] }

  # Change between the two latest confirmed market valuations (the person's share); nil with fewer than two. A copy of
  # the book value is not a market valuation (FixedAssets::Values).
  def asset_value_change(asset)
    list = asset.valuations.select { |v| v.confirmed? && Finance::FixedAssets::Values.market?(v) }.sort_by { |v| [v.valued_on, v.id] }
    return if list.size < 2
    ((list[-1].amount - list[-2].amount) * asset.share).round(2)
  end

  # Losses are neutral by default (ordinary depreciation is not alarming); strong red only when the person
  # chose it in Display Options. Negative equity is styled separately and always visible.
  def asset_loss_tone(amount)
    return nil if amount.nil? || !amount.negative?
    @display&.dig(:strong_loss_color) ? "fa-loss-strong" : "fa-loss"
  end

  def asset_accounting_summary(asset)
    @asset_accounting ||= {}
    return @asset_accounting[asset.id] if @asset_accounting.key?(asset.id)
    # Same figures as Reports and the register: BookValue stops depreciating at the disposal date.
    summary = Finance::FixedAssets::BookValue.summary(asset, on: finance_today)
    @asset_accounting[asset.id] = %i[ok non_depreciable].include?(summary[:status]) ? summary : nil
  end

  # Interest actually recorded on these loans (Financing::LoanPayments#totals, undone repayments excluded), or nil unless
  # every loan has at least one recorded repayment (then the figure would be partial).
  def asset_recorded_interest(terms_list)
    ids = terms_list.map(&:bank_account_id)
    return nil if ids.empty?
    totals = (@asset_repayment_totals ||= Finance::Financing::LoanPayments.new(current_user, today: finance_today).totals(from: Date.new(1900, 1, 1), to: finance_today))
    rows = ids.map { |id| totals[id] }
    return nil if rows.any? { |row| row.nil? || row["payments"].zero? }
    rows.sum(BigDecimal(0)) { |row| row["interest"] }
  end

  # Interest paid to date, estimated from the loan's terms (fixed rate, level payments). nil when a term is missing.
  def asset_interest_paid(terms)
    return unless terms.original_principal && terms.contractual_rate && terms.term_months && terms.origination_on && terms.payment_frequency == "monthly"
    result = Finance::Financing::Amortization.schedule(principal: terms.original_principal, annual_rate: terms.contractual_rate, frequency: "monthly",
      periods: terms.term_months, first_payment_on: terms.origination_on >> 1)
    return unless result.ok?
    result.value.rows.select { |row| row.date <= finance_today }.sum(0.to_d, &:interest)
  end

  # Market value of the person's share with a stale badge; "Unknown" (with the reason) when no market valuation
  # exists. Never the book value.
  def asset_market_value(m, currency)
    return asset_unknown(t("billie.fixed_assets.values.no_market_value")) if m[:current_value].nil?
    safe_join([asset_money(m[:current_value], currency), asset_stale_badge(m)].compact, " ")
  end

  def asset_stale_badge(m)
    return unless m[:value_stale]
    tag.span(t("billie.fixed_assets.values.stale"), class: "bw-badge fa-stale", data: {value_stale: true}, title: t("billie.fixed_assets.values.stale_hint"))
  end

  # "Estimated — not a verified market value" or "Verified (appraisal / completed sales)".
  def asset_value_basis_note(m)
    m[:value_basis] && t("billie.fixed_assets.values.basis.#{m[:value_basis]}")
  end

  # By Asset Type when it has its own glyph (car, truck, motorcycle, boat), else by category (FixedAssets::Icons).
  def asset_icon(asset) = Finance::FixedAssets::Icons.for(asset)
end
