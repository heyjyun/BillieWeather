# Formatting for the Fixed Assets pages. An unknown figure is shown as "Unknown" (translated) with the
# reason as a tooltip, never as 0.
module FixedAssetsHelper
  def asset_money(amount, currency, signed: false)
    return asset_unknown if amount.nil?
    text = finance_money(amount, currency)
    signed && amount.positive? ? "+#{text}" : text
  end

  def asset_percent(ratio, signed: false)
    return asset_unknown if ratio.nil?
    text = number_to_percentage(ratio.to_d * 100, precision: 1, strip_insignificant_zeros: false)
    signed && ratio.positive? ? "+#{text}" : text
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
end
