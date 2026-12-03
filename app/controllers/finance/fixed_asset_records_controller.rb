module Finance
  # The records that belong to a fixed asset: valuations, linked loan accounts, expected income and costs
  # (with Recurring & Bills scheduling and maintenance reminders), links to real transactions, and the
  # person's own categories. Every lookup goes through current_user; the composite foreign keys refuse
  # anything that slips past.
  class FixedAssetRecordsController < BaseController
    before_action :load_asset, except: [:create_category, :destroy_category]

    def create_valuation
      amount = FixedAssets::Input.money(params[:amount])
      day = FixedAssets::Input.date(params[:valued_on]) || finance_today
      unless amount.is_a?(BigDecimal) && day.is_a?(Date)
        return back(:alert, t("billie.fixed_assets.errors.value_invalid"), "asset-valuations")
      end
      valuation = @asset.valuations.new(user: current_user, amount: amount, valued_on: day,
        source: params[:source].presence_in(FixedAssetValuation::SOURCES) || "manual", note: params[:note].to_s.squish.first(200).presence)
      if valuation.save
        audit!("create", valuation, {}, {"amount" => amount.to_s("F"), "valued_on" => day.iso8601, "source" => valuation.source}, summary: @asset.name)
        back(:notice, t("billie.fixed_assets.notices.valuation_saved"), "asset-valuations")
      else
        back(:alert, valuation.errors.full_messages.to_sentence, "asset-valuations")
      end
    end

    def destroy_valuation
      valuation = @asset.valuations.find(params[:id])
      valuation.destroy!
      audit!("delete", valuation, {"amount" => valuation.amount.to_s("F"), "valued_on" => valuation.valued_on.iso8601}, {}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.notices.valuation_deleted"), "asset-valuations")
    end

    # Valuation Engine review: Use (optionally adjusted), Dismiss, or correct a confirmed valuation.
    def use_valuation
      valuation = @asset.valuations.find(params[:id])
      amount = params[:amount].present? ? FixedAssets::Input.money(params[:amount]) : nil
      return back(:alert, t("billie.fixed_assets.errors.value_invalid"), "asset-valuation") if amount == :invalid || (amount && amount.negative?)
      FixedAssets::ValuationReview.use!(valuation: valuation, amount: amount)
      audit!("update", valuation, {"status" => "suggested"}, {"status" => "confirmed", "amount" => valuation.amount.to_s("F")}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.valuation_engine.used"), "asset-valuation")
    rescue ArgumentError
      back(:alert, t("billie.fixed_assets.valuation_engine.not_pending"), "asset-valuation")
    end

    def dismiss_valuation
      valuation = @asset.valuations.find(params[:id])
      FixedAssets::ValuationReview.dismiss!(valuation: valuation)
      audit!("update", valuation, {"status" => "suggested"}, {"status" => "dismissed"}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.valuation_engine.dismissed"), "asset-valuation")
    rescue ArgumentError
      back(:alert, t("billie.fixed_assets.valuation_engine.not_pending"), "asset-valuation")
    end

    def correct_valuation
      valuation = @asset.valuations.find(params[:id])
      amount = FixedAssets::Input.money(params[:amount])
      return back(:alert, t("billie.fixed_assets.errors.value_invalid"), "asset-valuation") unless amount.is_a?(BigDecimal) && !amount.negative?
      fresh = FixedAssets::ValuationReview.correct!(valuation: valuation, user: current_user, amount: amount, note: params[:note])
      audit!("update", valuation, {"amount" => valuation.amount.to_s("F")}, {"corrected_by" => fresh.id, "amount" => amount.to_s("F")}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.valuation_engine.corrected"), "asset-valuation")
    rescue ArgumentError
      back(:alert, t("billie.fixed_assets.valuation_engine.not_pending"), "asset-valuation")
    end

    # Per-asset automatic valuation setting. Automatic application needs explicit authorization (checkbox).
    def update_valuation_settings
      refresh = params[:valuation_refresh].presence_in(FixedAsset::VALUATION_REFRESH) || "manual"
      auto = refresh != "manual" && params[:valuation_auto_apply].to_s == "1"
      before = {"valuation_refresh" => @asset.valuation_refresh, "valuation_auto_apply" => @asset.valuation_auto_apply}
      @asset.update!(valuation_refresh: refresh, valuation_auto_apply: auto,
        valuation_next_review_on: FixedAssets::ValuationReview.next_review_on(@asset.tap { |a| a.valuation_refresh = refresh }, from: finance_today))
      audit!("update", @asset, before, {"valuation_refresh" => refresh, "valuation_auto_apply" => auto}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.valuation_engine.settings_saved"), "asset-valuation")
    end

    # "Reviewed, value unchanged": answers a due valuation review without inventing a value.
    def mark_reviewed
      return back(:alert, t("billie.fixed_assets.values.review_manual"), "valuation-settings") if @asset.valuation_refresh == "manual"
      before = {"valuation_next_review_on" => @asset.valuation_next_review_on&.iso8601}
      FixedAssets::ValuationReview.mark_reviewed!(@asset, today: finance_today)
      audit!("update", @asset, before, {"valuation_next_review_on" => @asset.reload.valuation_next_review_on&.iso8601, "reviewed" => true}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.values.reviewed_notice"), "asset-valuation")
    end

    # Units-of-production usage: preview (nothing saved), confirm (saved + audited, one-shot undo), undo.
    def preview_usage
      preview = FixedAssets::Usage.new(asset: @asset, today: finance_today).preview(period: params[:period], units: params[:units])
      flash[:usage_preview] = preview.slice(:period, :units, :before_units, :charge_before, :charge_after, :book_value_before, :book_value_after).transform_values { |v| v.is_a?(BigDecimal) ? v.to_s("F") : v }
      redirect_to finance_fixed_asset_path(@asset, anchor: "asset-usage"), status: :see_other
    rescue FixedAssets::Usage::Invalid => error
      back(:alert, t("billie.fixed_assets.usage.errors.#{error.message}"), "asset-usage")
    end

    def record_usage
      return back(:alert, t("billie.fixed_assets.usage.errors.confirm_required"), "asset-usage") unless params[:confirmed].to_s == "1"
      event = FixedAssets::Usage.new(asset: @asset, today: finance_today).record!(user: current_user, period: params[:period], units: params[:units])
      flash[:usage_undo] = event.id
      back(:notice, t("billie.fixed_assets.usage.saved"), "asset-usage")
    rescue FixedAssets::Usage::Invalid => error
      back(:alert, t("billie.fixed_assets.usage.errors.#{error.message}"), "asset-usage")
    end

    def undo_usage
      FixedAssets::Usage.new(asset: @asset, today: finance_today).undo!(user: current_user, event_id: params[:event_id])
      back(:notice, t("billie.fixed_assets.usage.undone"), "asset-usage")
    rescue FixedAssets::Usage::Invalid => error
      back(:alert, t("billie.fixed_assets.usage.errors.#{error.message}"), "asset-usage")
    end

    def create_liability
      account = current_user.finance_bank_accounts.find_by(id: params[:bank_account_id])
      principal = FixedAssets::Input.money(params[:original_principal])
      return back(:alert, t("billie.fixed_assets.errors.loan_invalid"), "asset-loans") if account.nil? || principal == :invalid
      allocation = FixedAssets::Input.money(params[:allocation_percent])
      return back(:alert, t("billie.fixed_assets.errors.loan_invalid"), "asset-loans") if allocation == :invalid
      link = @asset.liability_links.new(user: current_user, bank_account: account, original_principal: principal, allocation_percent: allocation)
      if link.save
        @asset.update_columns(financing_status: "financed", updated_at: Time.current)
        audit!("link", @asset, {}, {"loan_account" => account.id}, summary: "#{@asset.name} · #{account.display_name}")
        back(:notice, t("billie.fixed_assets.notices.loan_linked", name: account.display_name), "asset-loans")
      else
        back(:alert, link.errors.full_messages.to_sentence, "asset-loans")
      end
    end

    def update_liability
      link = @asset.liability_links.find(params[:id])
      principal = FixedAssets::Input.money(params[:original_principal])
      allocation = params.key?(:allocation_percent) ? FixedAssets::Input.money(params[:allocation_percent]) : link.allocation_percent
      return back(:alert, t("billie.fixed_assets.errors.loan_invalid"), "asset-loans") if principal == :invalid || allocation == :invalid
      link.update(original_principal: principal, allocation_percent: allocation) ? back(:notice, t("billie.fixed_assets.notices.loan_updated"), "asset-loans") : back(:alert, link.errors.full_messages.to_sentence, "asset-loans")
    end

    # Unlinks the loan account; the account and its balance stay in Accounts & Assets.
    def destroy_liability
      link = @asset.liability_links.find(params[:id])
      link.destroy!
      @asset.update_columns(financing_status: "unspecified", updated_at: Time.current) if @asset.liability_links.reload.empty?
      audit!("unlink", @asset, {"loan_account" => link.bank_account_id}, {}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.notices.loan_unlinked"), "asset-loans")
    end

    def create_cash_flow
      flow = @asset.cash_flows.new(user: current_user)
      save_flow(flow, "create")
    end

    def update_cash_flow
      save_flow(@asset.cash_flows.find(params[:id]), "update")
    end

    def destroy_cash_flow
      flow = @asset.cash_flows.find(params[:id])
      flow.destroy!
      audit!("delete", flow, {"kind" => flow.kind, "amount" => flow.amount.to_s("F")}, {}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.notices.cash_flow_deleted"), "asset-cash-flows")
    end

    # Turns an expected income or cost into a Recurring & Bills rule on an account the person picks. From then
    # on the rule is what reminds, posts and forecasts it; the asset item only points at the rule.
    def schedule_cash_flow
      flow = @asset.cash_flows.find(params[:id])
      return back(:alert, t("billie.fixed_assets.errors.already_scheduled"), "asset-cash-flows") if flow.recurring_rule_id
      frequency, interval = FixedAssetCashFlow::RULE_FREQUENCY[flow.frequency]
      account = current_user.finance_bank_accounts.active.find_by(id: params[:account_id])
      return back(:alert, t("billie.fixed_assets.errors.schedule_invalid"), "asset-cash-flows") unless frequency && account
      kind = flow.income? ? "income" : "expense"
      start = [flow.next_due_on, flow.starts_on, finance_today].compact.find { |day| day >= finance_today } || finance_today
      codes = Domain.entry_problems(kind: kind, amount: flow.amount, occurred_on: start, account_id: account.id, to_account_id: nil, category_kind: nil)
      return back(:alert, ledger_errors(codes), "asset-cash-flows") if codes.any?
      label = t("billie.fixed_assets.cash_flows.kinds.#{flow.kind}")
      rule = nil
      FixedAsset.transaction do
        rule = current_user.finance_recurring_rules.create!(name: "#{@asset.name} · #{label}".first(60), frequency: frequency, interval: interval, start_on: start,
          end_on: flow.ends_on, auto_post: false, template: {"kind" => kind, "amount" => flow.amount.to_s("F"), "account_id" => account.id.to_s, "description" => "#{@asset.name} · #{label}".first(160)})
        flow.update!(recurring_rule: rule)
        audit!("create", rule, {}, audit_values(rule, %w[name template frequency interval start_on end_on auto_post paused]))
      end
      back(:notice, t("billie.fixed_assets.notices.scheduled", name: rule.name), "asset-cash-flows")
    end

    # Reminder done: the next reminder moves one period on (a one-time reminder is cleared).
    def complete_cash_flow
      flow = @asset.cash_flows.find(params[:id])
      return back(:alert, t("billie.fixed_assets.errors.no_reminder"), "asset-cash-flows") unless flow.next_due_on
      step = {"monthly" => 1.month, "quarterly" => 3.months, "annually" => 1.year}[flow.frequency]
      following = step && flow.next_due_on + step
      following += step while step && following < finance_today
      following = nil if following && flow.ends_on && following > flow.ends_on
      flow.update!(next_due_on: following)
      back(:notice, t("billie.fixed_assets.notices.reminder_done"), "asset-cash-flows")
    end

    def create_transaction_link
      entry = current_user.finance_transactions.live.find_by(id: params[:transaction_id])
      return back(:alert, t("billie.fixed_assets.errors.transaction_invalid"), "asset-transactions") unless entry
      role = params[:role].presence_in(FixedAssetTransaction::ROLES) || FixedAssetTransaction.suggested_role(entry)
      link = @asset.transaction_links.new(user: current_user, entry: entry, role: role)
      if link.save
        audit!("link", entry, {}, {"fixed_asset" => @asset.id, "role" => role}, summary: "#{@asset.name} · #{entry.description}")
        back(:notice, t("billie.fixed_assets.notices.transaction_linked"), "asset-transactions")
      else
        back(:alert, link.errors.full_messages.to_sentence, "asset-transactions")
      end
    end

    def destroy_transaction_link
      link = @asset.transaction_links.find(params[:id])
      link.destroy!
      audit!("unlink", link.entry, {"fixed_asset" => @asset.id, "role" => link.role}, {}, summary: @asset.name)
      back(:notice, t("billie.fixed_assets.notices.transaction_unlinked"), "asset-transactions")
    end

    def create_category
      base = params[:base_category].presence_in(FixedAsset::CATEGORIES)
      parent = FixedAssetCategory.where(user_id: current_user.id, parent_id: nil).find_by(id: params[:parent_id]) if params[:parent_id].present?
      category = FixedAssetCategory.new(user: current_user, base_category: parent&.base_category || base, parent: parent, name: params[:name])
      if category.save
        redirect_to finance_fixed_assets_path(anchor: "asset-categories"), notice: t("billie.fixed_assets.notices.category_saved", name: category.name)
      else
        redirect_to finance_fixed_assets_path(anchor: "asset-categories"), alert: category.errors.full_messages.to_sentence
      end
    end

    # Assets in the category (or its subcategories) go back to the built-in category; nothing else changes.
    def destroy_category
      category = FixedAssetCategory.where(user_id: current_user.id).find(params[:id])
      ids = [category.id] + category.children.pluck(:id)
      FixedAsset.transaction do
        FixedAsset.where(user_id: current_user.id, custom_category_id: ids).update_all(custom_category_id: nil, updated_at: Time.current)
        category.destroy!
      end
      redirect_to finance_fixed_assets_path(anchor: "asset-categories"), status: :see_other, notice: t("billie.fixed_assets.notices.category_deleted", name: category.name)
    end

    private

    def load_asset
      @asset = FixedAsset.where(user_id: current_user.id).find(params[:fixed_asset_id])
    end

    def back(kind, message, anchor)
      redirect_to finance_fixed_asset_path(@asset, anchor: anchor), status: :see_other, flash: {kind => message}
    end

    def save_flow(flow, action)
      before = flow.persisted? ? {"kind" => flow.kind, "amount" => flow.amount.to_s("F"), "frequency" => flow.frequency} : {}
      amount = FixedAssets::Input.money(params[:amount])
      dates = %i[starts_on ends_on next_due_on].index_with { |key| FixedAssets::Input.date(params[key]) }
      if !amount.is_a?(BigDecimal) || dates.value?(:invalid)
        return back(:alert, t("billie.fixed_assets.errors.cash_flow_invalid"), "asset-cash-flows")
      end
      flow.assign_attributes(kind: params[:kind], frequency: params[:frequency], amount: amount, note: params[:note].to_s.squish.first(200).presence, **dates)
      if flow.save
        audit!(action, flow, before, {"kind" => flow.kind, "amount" => flow.amount.to_s("F"), "frequency" => flow.frequency}, summary: @asset.name)
        back(:notice, t("billie.fixed_assets.notices.cash_flow_saved"), "asset-cash-flows")
      else
        back(:alert, flow.errors.full_messages.to_sentence, "asset-cash-flows")
      end
    end
  end
end
