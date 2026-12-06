module Finance
  module FixedAssets
    # The one write path for Fixed Assets changes that come from Billie (the page's Billie box, the global command bar,
    # Ask Billie agents): every operation is scoped to the person, validated again, audited with Finance::AuditEvent
    # and returns what an undo needs. The Fixed Assets forms (FixedAssetsController) use the same models and the same
    # FinancingChoice / ValuationReview / Accounting services, so a change has the same consequences whichever surface
    # made it. Runs inside the caller's transaction (BillieCommand::Gateway executes all mutation steps in one).
    class Operations
      class Invalid < StandardError
        attr_reader :code

        def initialize(code)
          @code = code.to_s
          super(@code)
        end
      end

      UPDATABLE = %w[name asset_type asset_use acquired_on purchase_price note].freeze
      AUDIT_FIELDS = %w[name category custom_category_id currency acquired_on purchase_price note archived_at disposed_on disposal_price disposal_costs
        asset_type asset_use financing_status disposal_method].freeze

      def initialize(user, today: user.finance_today)
        @user = user
        @today = today
      end

      def assets = FixedAsset.where(user_id: @user.id)

      # Finds one of the person's own assets by id or by name text (case-insensitive containment, unique match).
      # Returns [asset, candidates]: asset when exactly one matches, otherwise the matching candidates (max 20).
      # A name that matches nothing returns no candidates (the caller offers the person's assets as a missing
      # result); a blank reference returns the person's assets.
      def find(reference, include_disposed: false)
        scope = assets.where(archived_at: nil)
        scope = scope.where(disposed_on: nil) unless include_disposed
        ref = reference.to_s.squish
        return [nil, scope.order(:sort_order).limit(20).to_a] if ref.empty?
        if ref.match?(/\A\d+\z/) && (by_id = scope.find_by(id: ref.to_i))
          return [by_id, []]
        end
        down = ref.downcase
        exact = scope.select { |asset| asset.name.to_s.downcase == down }
        return [exact.first, []] if exact.size == 1
        matches = scope.select { |asset| asset.name.to_s.downcase.include?(down) || down.include?(asset.name.to_s.downcase) }
        # Chinese possessive particles do not change the name: "上海房子" is "上海的房子".
        if matches.empty? && down.match?(/\p{Han}/)
          bare = down.delete("的之")
          matches = scope.select { |asset| (name = asset.name.to_s.downcase.delete("的之")).include?(bare) || bare.include?(name) }
        end
        matches = scope.select { |asset| asset.name.to_s.downcase.scan(/[[:alnum:]]{3,}/).any? { |word| down.include?(word) } } if matches.empty?
        (matches.size == 1) ? [matches.first, []] : [nil, matches.first(20)]
      end

      # attrs: name, asset_type, category, currency, purchase_price, current_value, acquired_on, asset_use, financing ("unspecified"|"fully_owned")
      def create!(attrs)
        attrs = attrs.to_h.transform_keys(&:to_s)
        name = attrs["name"].to_s.squish.first(100)
        raise Invalid, :name_missing if name.empty?
        type = attrs["asset_type"].presence_in(Taxonomy::TYPES.keys)
        category = Taxonomy.category_for(type) || attrs["category"].presence_in(FixedAsset::CATEGORIES) || "other"
        currency = attrs["currency"].presence_in(Fx::Registry::SELECTABLE) || (Profile.find_by(user_id: @user.id)&.currency || "USD")
        asset = assets.new(name: name, category: category, asset_type: type, currency: currency,
          asset_use: attrs["asset_use"].presence_in(FixedAsset::ASSET_USES) || "unspecified",
          purchase_price: money!(attrs["purchase_price"]), acquired_on: date!(attrs["acquired_on"]),
          sort_order: (assets.maximum(:sort_order) || 0) + 1)
        asset.save!
        if (value = money!(attrs["current_value"]))
          asset.valuations.create!(user: @user, amount: value, valued_on: @today, source: "manual", method: "user_estimate", currency: currency)
        end
        FinancingChoice.new(user: @user, asset: asset, today: @today).apply!(choice: (attrs["financing"] == "fully_owned") ? "fully_owned" : "add_later")
        audit!("create", asset, {}, values(asset))
        asset
      end

      def update!(asset, changes)
        changes = changes.to_h.transform_keys(&:to_s).slice(*UPDATABLE)
        before = values(asset)
        attrs = {}
        attrs[:name] = changes["name"].to_s.squish.first(100).presence || raise(Invalid, :name_missing) if changes.key?("name")
        if changes.key?("asset_type")
          type = changes["asset_type"].presence_in(Taxonomy::TYPES.keys) || raise(Invalid, :asset_type_invalid)
          attrs[:asset_type] = type
          attrs[:category] = Taxonomy.category_for(type) if asset.custom_category_id.nil?
        end
        attrs[:asset_use] = changes["asset_use"].presence_in(FixedAsset::ASSET_USES) || raise(Invalid, :asset_use_invalid) if changes.key?("asset_use")
        attrs[:acquired_on] = date!(changes["acquired_on"]) if changes.key?("acquired_on")
        attrs[:purchase_price] = money!(changes["purchase_price"]) if changes.key?("purchase_price")
        attrs[:note] = changes["note"].to_s.first(500) if changes.key?("note")
        asset.update!(attrs)
        audit!("update", asset, before, values(asset))
        asset
      end

      # A confirmed value the person stated (or an appraisal they have). Never overwrites earlier valuations.
      def record_valuation!(asset, amount:, valued_on: @today, source: "manual")
        amount = money!(amount) || raise(Invalid, :value_invalid)
        day = date!(valued_on) || @today
        raise Invalid, :date_in_future if day > @today
        source = source.presence_in(%w[manual appraisal]) || "manual"
        valuation = asset.valuations.create!(user: @user, amount: amount, valued_on: day, source: source,
          method: (source == "appraisal") ? "professional_appraisal" : "user_estimate", currency: asset.currency, status: "confirmed", confirmed_at: Time.current)
        audit!("create", valuation, {}, {"amount" => amount.to_s("F"), "valued_on" => day.iso8601, "source" => source, "via" => "billie"})
        valuation
      end

      # The Valuation Engine's estimate, stored as a suggestion (never the asset's value until the person uses it).
      def suggest_valuation!(asset)
        result = ValuationEngine.new(asset: asset, today: @today).estimate
        raise Invalid, :valuation_insufficient_evidence unless result.estimated?
        valuation = ValuationReview.suggest!(asset: asset, user: @user, result: result)
        audit!("create", valuation, {}, {"status" => "suggested", "method" => result.method, "amount" => result.amount.to_s("F"), "via" => "billie"})
        [valuation, result]
      end

      def link_loan!(asset, account, allocation_percent: nil)
        raise Invalid, :loan_missing unless account && account.user_id == @user.id && account.liability? && account.archived_at.nil?
        raise Invalid, :loan_already_linked if asset.liability_links.exists?(bank_account_id: account.id)
        before = values(asset)
        FinancingChoice.new(user: @user, asset: asset, today: @today).apply!(choice: "link_existing", loan_account_id: account.id, allocation_percent: allocation_percent&.to_s)
        link = asset.liability_links.find_by!(bank_account_id: account.id)
        audit!("update", asset, before, values(asset.reload).merge("loan_account_id" => account.id.to_s))
        link
      rescue FinancingChoice::Invalid => error
        raise Invalid, error.code
      end

      def unlink_loan!(asset, link)
        before = values(asset)
        link.destroy!
        asset.update!(financing_status: "unspecified") if asset.liability_links.reload.empty?
        audit!("update", asset, before, values(asset.reload))
      end

      # Disposal: records the method, date, proceeds and costs. Linked loans are never settled by a disposal.
      def dispose!(asset, disposed_on:, proceeds:, costs:, method:)
        day = date!(disposed_on) || @today
        raise Invalid, :date_in_future if day > @today
        raise Invalid, :already_disposed if asset.disposed?
        before = values(asset)
        asset.update!(disposed_on: day, disposal_price: money!(proceeds, allow_zero: true), disposal_costs: money!(costs, allow_zero: true),
          disposal_method: method.presence_in(FixedAsset::DISPOSAL_METHODS) || "sale")
        audit!("update", asset, before, values(asset))
        asset
      end

      # Undo of a Billie-created asset (only while nothing else was attached to it; the caller checks its version).
      def remove_created!(asset)
        raise Invalid, :asset_in_use if asset.documents.attached? || asset.transaction_links.exists? || asset.cash_flows.exists? || asset.liability_links.exists?
        before = values(asset)
        asset.destroy!
        audit!("delete", asset, before, {})
      end

      def remove_valuation!(valuation)
        valuation.destroy!
        audit!("delete", valuation, {"amount" => valuation.amount.to_s("F"), "valued_on" => valuation.valued_on.iso8601, "status" => valuation.status}, {})
      end

      def reinstate!(asset)
        before = values(asset)
        asset.update!(disposed_on: nil, disposal_price: nil, disposal_costs: nil, disposal_method: nil)
        audit!("update", asset, before, values(asset))
      end

      # Book figures from the Accounting Engine (book value is never the market value).
      def accounting_summary(asset) = BookValue.summary(asset, on: @today)

      # Book gain/loss of a disposal that is not saved yet, through the same BookValue.disposal the asset page and
      # Reports use (carrying amount at the disposal date, the person's ownership share; loans never assumed settled).
      def disposal_preview(asset, disposed_on:, proceeds:, costs:)
        draft = asset.dup
        draft.assign_attributes(disposed_on: date!(disposed_on) || @today, disposal_price: money!(proceeds, allow_zero: true),
          disposal_costs: money!(costs, allow_zero: true) || BigDecimal(0))
        debt = Portfolio.for(@user).metrics_for(asset)[:liabilities]
        BookValue.disposal(draft, share: asset.share, remaining_debt: debt).merge(remaining_debt: debt)
      end

      def values(asset)
        asset.attributes.slice(*AUDIT_FIELDS).transform_values do |value|
          if value.is_a?(BigDecimal) then value.to_s("F")
          elsif value.respond_to?(:iso8601) then value.iso8601
          else value
          end
        end
      end

      private

      def audit!(action, subject, before, after)
        changed = (before.keys | after.keys).reject { |key| before[key] == after[key] }
        AuditEvent.record!(user: @user, action: action, subject: subject, summary: subject.try(:name) || subject.class.model_name.human,
          changes: {"before" => before.slice(*changed), "after" => after.slice(*changed)})
      end

      def money!(value, allow_zero: false)
        return nil if value.nil? || value.to_s.strip.empty?
        amount = value.is_a?(BigDecimal) ? value : Input.money(value.to_s)
        raise Invalid, :amount_invalid if amount == :invalid || !amount.is_a?(BigDecimal) || amount.negative? || (!allow_zero && amount.zero?)
        amount
      end

      def date!(value)
        return nil if value.nil? || value.to_s.strip.empty?
        return value if value.is_a?(Date)
        day = Input.date(value.to_s)
        raise Invalid, :date_invalid if day == :invalid
        day
      end
    end
  end
end
