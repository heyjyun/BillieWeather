module Finance
  module ReceivablesHelper
    # A probability is always labeled; nil means the scorer abstained.
    def receivable_percent(value)
      return t("billie.receivables.insufficient_data") if value.nil?
      number_to_percentage(value.to_f * 100, precision: 0)
    end

    def receivable_money(value, currency)
      return t("billie.receivables.insufficient_data") if value.nil?
      finance_money(BigDecimal(value.to_s), currency)
    end

    def receivable_label(group, key)
      return "—" if key.blank?
      t("billie.receivables.#{group}.#{key}", default: key.to_s.humanize)
    end

    # SVG polyline points for several series on one shared scale (800x250 viewBox, like the forecast chart).
    def receivable_chart_series(series)
      values = series.values.flatten.map(&:to_f)
      return {} if values.empty?
      low, high = values.minmax
      high = low + 1 if high == low
      series.transform_values do |list|
        step = (list.size > 1) ? 760.0 / (list.size - 1) : 0
        list.each_with_index.map { |value, index| "#{(20 + index * step).round(1)},#{(230 - (value.to_f - low) / (high - low) * 200).round(1)}" }.join(" ")
      end
    end
  end
end
