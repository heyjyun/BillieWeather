require "bigdecimal"

module Finance
  module FixedAssets
    # Usage entry for units-of-production depreciation (Accounting::Engine "units_of_production"): the units an asset
    # was used in one calendar month (km driven, machine hours, pages printed …), stored in the asset's `accounting`
    # jsonb as units_by_period {"YYYY-MM" => "units"} — the engine's only input for that method.
    #
    #   preview  what the month's charge and today's book value become; nothing is saved
    #   record!  saves one month after the person's explicit confirmation, with an AuditEvent whose undo_data holds
    #            the previous figure
    #   undo!    restores the previous figure when the month still holds what record! wrote (else "changed_since")
    #
    # A month without an entry is not 0 usage: the engine charges nothing for it and flags it `missing_usage`, and the
    # page lists such months so the person can fill them in. Blank units clear a month (back to "not recorded").
    class Usage
      class Invalid < StandardError; end

      SUBJECT = "FixedAssetUsage".freeze
      PERIOD = /\A\d{4}-(0[1-9]|1[0-2])\z/
      MAX_UNITS = BigDecimal(10)**13

      attr_reader :asset, :today

      def initialize(asset:, today:)
        @asset = asset
        @today = today
      end

      def applicable? = BookValue.engine(asset).depreciation_method == "units_of_production"

      def units_by_period = asset.accounting.to_h["units_by_period"].to_h

      # The last `months` calendar months up to this one, from the in-service month: [{period:, units:, charge:, missing:}].
      def periods(months: 12)
        engine = BookValue.engine(asset)
        start = engine.policy.in_service_date
        return [] unless start && BookValue.calculable?(engine)
        rows = engine.schedule(through: today).index_by { |row| row[:period] }
        recorded = units_by_period
        first = [BookValue.month_start(start), BookValue.month_start(today) << (months - 1)].max
        list = []
        month = BookValue.month_start(today)
        while month >= first
          key = BookValue.period_key(month)
          units = recorded[key] && BigDecimal(recorded[key].to_s)
          list << {period: key, units: units, charge: rows[key]&.dig(:depreciation), missing: units.nil?}
          month <<= 1
        end
        list
      end

      def missing_periods = BookValue.engine(asset).missing_usage_periods(through: today)

      def preview(period:, units:)
        key, value = parse!(period, units)
        before = units_by_period[key]
        draft = asset.dup
        draft.accounting = asset.accounting.to_h.merge("units_by_period" => with(key, value))
        old_engine = BookValue.engine(asset)
        new_engine = BookValue.engine(draft)
        raise Invalid, "incomplete" unless BookValue.calculable?(new_engine)
        month = Date.iso8601("#{key}-01")
        {period: key, units: value, before_units: before && BigDecimal(before.to_s),
         charge_before: BookValue.charge(asset, from: month, to: month.end_of_month, engine: old_engine),
         charge_after: BookValue.charge(draft, from: month, to: month.end_of_month, engine: new_engine),
         book_value_before: BookValue.book_value(asset, on: today, engine: old_engine),
         book_value_after: BookValue.book_value(draft, on: today, engine: new_engine)}
      end

      def record!(user:, period:, units:)
        preview = preview(period: period, units: units)
        key = preview[:period]
        before = units_by_period[key]
        after = preview[:units]&.to_s("F")
        FixedAsset.transaction do
          asset.lock!
          asset.update!(accounting: asset.accounting.to_h.merge("units_by_period" => with(key, preview[:units])))
          AuditEvent.record!(user: user, action: "update", subject: [SUBJECT, asset.id], summary: asset.name,
            changes: {"before" => {"period" => key, "units" => before}, "after" => {"period" => key, "units" => after,
                                                                                    "book_value" => preview[:book_value_after]&.to_s("F")}},
            undo: {"period" => key, "before" => before, "after" => after})
        end
      end

      def undo!(user:, event_id:)
        FixedAsset.transaction do
          asset.lock!
          event = AuditEvent.where(user_id: user.id, subject_type: SUBJECT, subject_id: asset.id.to_s, action: "update").find_by(id: event_id)
          data = event&.undo_data
          raise Invalid, "not_found" unless data.is_a?(Hash)
          raise Invalid, "already_undone" if AuditEvent.where(user_id: user.id, subject_type: SUBJECT, action: "delete").where("undo_data ->> 'undone_event_id' = ?", event.id.to_s).exists?
          raise Invalid, "changed_since" unless units_by_period[data["period"]] == data["after"]
          restored = data["before"] && BigDecimal(data["before"])
          asset.update!(accounting: asset.accounting.to_h.merge("units_by_period" => with(data["period"], restored)))
          AuditEvent.record!(user: user, action: "delete", subject: [SUBJECT, asset.id], summary: asset.name,
            changes: {"before" => event.changes_data["after"] || {}, "after" => {"period" => data["period"], "units" => data["before"]}},
            undo: {"undone_event_id" => event.id})
        end
      end

      private

      def with(key, value)
        hash = units_by_period.dup
        value.nil? ? hash.delete(key) : hash[key] = value.to_s("F")
        hash
      end

      # [period key, units or nil (clear)] or Invalid.
      def parse!(period, units)
        raise Invalid, "not_units_method" unless applicable?
        key = period.to_s.strip
        raise Invalid, "period_invalid" unless key.match?(PERIOD)
        month = Date.iso8601("#{key}-01")
        engine = BookValue.engine(asset)
        start = engine.policy.in_service_date
        raise Invalid, "period_invalid" if month > BookValue.month_start(today) || (start && month < BookValue.month_start(start))
        text = units.to_s.strip.delete(",")
        return [key, nil] if text.empty?
        value = BigDecimal(text, exception: false)
        raise Invalid, "units_invalid" unless value&.finite? && !value.negative? && value < MAX_UNITS
        [key, value]
      end
    end
  end
end
