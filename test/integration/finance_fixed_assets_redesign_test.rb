require "test_helper"

# Fixed Assets redesign (Phase 1/2, 2026-12-02): compact page, Quick Add with the one-row Financing selector,
# optional Additional/Accounting Details, Billie (knowledge / action / answer-to-action), Valuation Engine
# evidence and history, Display Options, the Fixed Asset Register, entitlements and tenant isolation.
# Synthetic data only. No AI or external provider is called (consent is never given in these tests).
class FinanceFixedAssetsRedesignTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  def today = @user.finance_today

  def loan_account(user = @user, owed: 30_000, name: "Synthetic car loan")
    user.finance_bank_accounts.create!(manual: true, name: name, custom_name: name, account_type: "loan", account_subtype: "auto_loan", currency: "USD",
      opening_balance: -owed, opening_balance_on: today - 10)
  end

  def quick_add(fixed_asset: {}, initial: {}, financing: {choice: "add_later"})
    post finance_fixed_assets_path, params: {fixed_asset: {name: "Synthetic MacBook Pro", asset_type: "computer", category: "equipment", currency: "USD", asset_use: "unspecified"}.merge(fixed_asset),
                                             initial: initial, financing: financing}
    Finance::FixedAsset.where(user_id: @user.id).order(:id).last
  end

  test "empty state is compact: no zero metrics, one add button, Financing Engine still reachable" do
    get finance_fixed_assets_path
    assert_response :success
    assert_select "#assets-empty h2", "No assets yet"
    assert_select "#assets-empty", /Start with what you know/
    assert_select "#assets-overview", 0, "no meaningless zero summary"
    assert_select "#open-financing-engine[href=?]", finance_financing_path
    assert_select "#open-quick-add"
    assert_select "#billie-message[placeholder=?]", "Ask a question or describe an asset..."
    assert_select "#quick-add-asset #financing_choice option[selected][value=add_later]"
    assert_select "#quick-add-asset details#additional-details:not([open])"
    assert_select "#quick-add-asset details#accounting-details:not([open])"
  end

  test "asset text and unlinked transaction searches fold widths" do
    asset = quick_add(fixed_asset: {name: "ＣＡＭＥＲＡ stand"})
    unrelated = quick_add(fixed_asset: {name: "Different stand"})
    get finance_fixed_assets_path, params: {q: "camera"}
    assert_select "#asset-#{asset.id}"
    assert_select "#asset-#{unrelated.id}", count: 0

    matched = @user.finance_transactions.create!(entry_origin: "manual", booked_on: today,
      description: "Accessory", original_description: "ＣＡＭ％＿ accessory", amount: "-1.00")
    excluded = @user.finance_transactions.create!(entry_origin: "manual", booked_on: today,
      description: "CAMXY accessory", original_description: "CAMXY accessory", amount: "-2.00")
    get finance_fixed_asset_path(asset), params: {tq: "cam％＿"}
    assert_response :success
    assert_select "#transaction_id option[value=?]", matched.id.to_s
    assert_select "#transaction_id option[value=?]", excluded.id.to_s, count: 0
  end

  test "minimal asset: a name is enough, unknown values stay unknown and Add later is never zero debt" do
    asset = quick_add(fixed_asset: {asset_type: "", category: "other", name: "Synthetic thing"})
    assert_redirected_to finance_fixed_asset_path(asset)
    assert_equal "unspecified", asset.financing_status
    assert_equal "unspecified", asset.asset_use
    assert_nil asset.purchase_price
    assert_empty asset.valuations
    get finance_fixed_assets_path
    assert_select "#summary-net-equity strong", "Incomplete"
    assert_select "#summary-outstanding-debt", /Financing of 1 asset is not specified/
    assert_select "#asset-#{asset.id} [data-metric=outstanding_debt]", /Not specified/
    assert_select "#asset-#{asset.id} [data-metric=value_change]", 0, "Value Change is hidden by default"
  end

  test "fully owned, link existing loan and add new loan each go through the canonical liability records" do
    owned = quick_add(fixed_asset: {name: "Synthetic camera"}, initial: {current_value: "1200"}, financing: {choice: "fully_owned"})
    assert_equal "fully_owned", owned.financing_status
    assert_empty owned.liability_links

    loan = loan_account
    linked = quick_add(fixed_asset: {name: "Synthetic Tesla", asset_type: "car", category: "vehicle"}, initial: {current_value: "40000"}, financing: {choice: "link_existing", loan_account_id: loan.id})
    assert_equal "financed", linked.financing_status
    assert_equal [loan.id], linked.liability_links.map(&:bank_account_id)

    assert_difference -> { @user.finance_bank_accounts.count } => 1, -> { Finance::LoanTerms.count } => 1 do
      quick_add(fixed_asset: {name: "Synthetic apartment", asset_type: "residential_property", category: "real_estate"}, initial: {current_value: "500000"},
        financing: {choice: "add_new", new_loan: {name: "Synthetic mortgage", lender: "Synthetic Bank", balance: "350,000", original_principal: "400000", rate: "6.5", payment: "2528.27"}})
    end
    apartment = Finance::FixedAsset.find_by!(user_id: @user.id, name: "Synthetic apartment")
    account = apartment.liability_accounts.first
    assert account.liability?
    assert_equal "mortgage", account.account_subtype
    assert_equal(-350_000, account.opening_balance)
    terms = Finance::LoanTerms.find_by!(bank_account_id: account.id)
    assert_equal ["6.5".to_d, 400_000, "2528.27".to_d], [terms.contractual_rate, terms.original_principal, terms.scheduled_payment]

    get finance_fixed_assets_path
    assert_select "#summary-total-value strong", "$541,200.00"
    assert_select "#summary-outstanding-debt strong", "$380,000.00"
    assert_select "#summary-net-equity strong", "$161,200.00"
    assert_select "#asset-#{owned.id}", /Fully owned/
    assert_select "#asset-#{linked.id}", {text: /Fully owned/, count: 0}
  end

  test "fully owned is refused while a loan is linked, and linking another person's loan is refused" do
    asset = quick_add(financing: {choice: "link_existing", loan_account_id: loan_account.id})
    patch financing_finance_fixed_asset_path(asset), params: {financing: {choice: "fully_owned"}}
    assert_equal "financed", asset.reload.financing_status
    other = create(:onboarded_user)
    theirs = loan_account(other, name: "Their loan")
    assert_no_difference -> { Finance::FixedAsset.where(user_id: @user.id).count } do
      quick_add(fixed_asset: {name: "Synthetic refused"}, financing: {choice: "link_existing", loan_account_id: theirs.id})
    end
    assert_response :unprocessable_entity
  end

  test "a shared loan is counted once in totals and needs an allocation for per-asset equity" do
    loan = loan_account(owed: 100_000, name: "Synthetic shared loan")
    a = quick_add(fixed_asset: {name: "Synthetic house A", category: "real_estate"}, initial: {current_value: "300000"}, financing: {choice: "link_existing", loan_account_id: loan.id})
    b = quick_add(fixed_asset: {name: "Synthetic house B", category: "real_estate"}, initial: {current_value: "200000"}, financing: {choice: "link_existing", loan_account_id: loan.id})
    portfolio = Finance::FixedAssets::Portfolio.for(@user)
    assert_equal 100_000, portfolio.outstanding_debt[:amount], "one loan, counted once"
    assert_nil portfolio.metrics_for(portfolio.assets.find { |x| x.id == a.id })[:equity], "unknown allocation → no fabricated equity"
    assert_equal 400_000, portfolio.summary[:net_equity]
    a.liability_links.first.update!(allocation_percent: 70)
    b.liability_links.first.update!(allocation_percent: 30)
    portfolio = Finance::FixedAssets::Portfolio.for(@user)
    assert_equal 230_000, portfolio.metrics_for(portfolio.assets.find { |x| x.id == a.id })[:equity]
    assert_equal 170_000, portfolio.metrics_for(portfolio.assets.find { |x| x.id == b.id })[:equity]
  end

  test "negative equity is preserved and always shown, even when Net Equity is hidden" do
    asset = quick_add(initial: {current_value: "10000"}, financing: {choice: "link_existing", loan_account_id: loan_account(owed: 25_000).id})
    patch finance_fixed_assets_display_path, params: {columns: %w[current_value]}
    get finance_fixed_assets_path
    assert_select "#asset-#{asset.id} [data-metric=net_equity] dd.fa-negative", /-\$15,000/
    assert_select "#summary-net-equity strong.fa-negative"
  end

  test "Additional Details adapt to the category and Accounting Details are stored through the canonical asset" do
    asset = quick_add(fixed_asset: {asset_type: "car", category: "vehicle", name: "Synthetic car",
                                    details: {make: "Synthetic", model: "Model 3", model_year: "2024", mileage: "12,000", mileage_unit: "mi", vin: "SYNTH123", unknown_key: "x", condition: "bogus"},
                                    accounting: {asset_ref: "FA-001", classification: "ppe", capitalized_cost: "40000", in_service_date: "2025-01-01", useful_life_months: "60", residual_value: "10000", method: "straight_line", business_use_percent: "80"}},
      financing: {choice: "fully_owned"})
    assert_equal({"make" => "Synthetic", "model" => "Model 3", "model_year" => 2024, "mileage" => "12000.0", "mileage_unit" => "mi", "vin" => "SYNTH123"}, asset.details)
    assert_equal "FA-001", asset.accounting["asset_ref"]
    assert_equal "straight_line", asset.accounting["method"]
    get finance_fixed_asset_path(asset)
    assert_select "#asset-accounting", /Net Book Value/
    assert_select "#asset-details", /Model 3/
    get finance_fixed_assets_path(view: "accounting")
    assert_select "#asset-register #register-#{asset.id}", /FA-001/
    get finance_fixed_assets_register_path(format: :csv)
    assert_response :success
    assert_includes response.body, "FA-001"
    assert_includes response.media_type, "text/csv"
  end

  test "accounting details reject impossible values and never assume missing ones" do
    post finance_fixed_assets_path, params: {fixed_asset: {name: "Synthetic bad", category: "equipment", currency: "USD", accounting: {capitalized_cost: "100", residual_value: "200"}}}
    assert_response :unprocessable_entity
    asset = quick_add(fixed_asset: {accounting: {method: "straight_line"}})
    get finance_fixed_asset_path(asset)
    assert_select "#accounting-status[data-status=incomplete]"
  end

  test "valuation engine: insufficient evidence is disclosed, comparables give a suggestion, Use/Dismiss/Correct keep history" do
    asset = quick_add(financing: {choice: "fully_owned"})
    post estimate_finance_fixed_asset_path(asset)
    assert_redirected_to finance_fixed_asset_path(asset, anchor: "asset-valuation", estimate: "insufficient")
    assert_empty asset.valuations.reload

    post estimate_finance_fixed_asset_path(asset), params: {comparables: {"0" => {kind: "sold", amount: "1500", date: (today - 20).iso8601, label: "Synthetic marketplace"},
                                                                          "1" => {kind: "sold", amount: "1700", date: (today - 10).iso8601}, "2" => {kind: "asking", amount: "2500"}}}
    suggestion = asset.valuations.reload.sole
    assert_equal ["suggested", "completed_sales", 1600, 2, "low"], [suggestion.status, suggestion.method, suggestion.amount, suggestion.comparable_count, suggestion.confidence]
    assert_nil Finance::FixedAssets::Portfolio.for(@user).metrics_for(asset)[:current_value], "a suggestion is not the value"

    post finance_fixed_asset_use_valuation_path(asset, suggestion), params: {amount: "1550"}
    suggestion.reload
    assert_equal ["confirmed", 1550], [suggestion.status, suggestion.amount]
    post finance_fixed_asset_correct_valuation_path(asset, suggestion), params: {amount: "1580"}
    assert_equal %w[confirmed corrected], asset.valuations.reload.order(:id).map(&:status).reverse
    assert_equal 1580, asset.latest_valuation.amount
    get finance_fixed_asset_path(asset)
    assert_select "#valuation-history tr[data-status=corrected]"
    assert_select "#asset-history li", minimum: 2
  end

  test "quick add estimate endpoint returns evidence-based JSON and never saves" do
    assert_no_difference -> { Finance::FixedAssetValuation.count } do
      post finance_fixed_assets_estimate_path, params: {fixed_asset: {category: "equipment", currency: "USD", purchase_price: "2000"}}, as: :json
    end
    body = response.parsed_body
    assert_equal "insufficient_evidence", body["result"]["status"]
    assert_includes body["result"]["limitations"], "no_provider_connected"
    assert body["providers"].all? { |p| p["available"] == false }
  end

  test "automatic valuation needs explicit authorization and makes no outside request" do
    asset = quick_add
    patch finance_fixed_asset_valuation_settings_path(asset), params: {valuation_refresh: "monthly"}
    asset.reload
    assert_equal ["monthly", false, today + 30], [asset.valuation_refresh, asset.valuation_auto_apply, asset.valuation_next_review_on]
    patch finance_fixed_asset_valuation_settings_path(asset), params: {valuation_refresh: "manual", valuation_auto_apply: "1"}
    assert_not asset.reload.valuation_auto_apply, "manual refresh never auto-applies"
    asset.update_columns(valuation_refresh: "weekly", valuation_next_review_on: today - 1)
    assert_equal 1, Finance::FixedAssets::ValuationReview.run_due!
    assert_empty asset.valuations.reload
  end

  test "Display Options persist, per-asset overrides apply, and Reset to Default restores the default" do
    a = quick_add(fixed_asset: {name: "Synthetic flat"}, initial: {current_value: "100"}, financing: {choice: "fully_owned"})
    patch finance_fixed_assets_display_path, params: {columns: %w[current_value acquisition_cost], strong_loss_color: "1"}
    pref = Finance::FixedAssetPreference.for(@user)
    assert_equal %w[current_value acquisition_cost], pref.columns
    assert pref.strong_loss_color
    patch display_finance_fixed_asset_path(a), params: {visible: %w[current_value value_change]}
    assert_equal({"show" => %w[value_change], "hide" => %w[acquisition_cost]}, a.reload.display_overrides)
    get finance_fixed_assets_path
    assert_select "#asset-#{a.id} [data-metric=value_change]"
    assert_select "#asset-#{a.id} [data-metric=acquisition_cost]", 0
    patch finance_fixed_assets_display_path, params: {reset: "1"}
    assert_nil Finance::FixedAssetPreference.for(@user)
    assert_equal Finance::FixedAssets::DisplayOptions::DEFAULT, Finance::FixedAssets::DisplayOptions.global(@user)[:columns]
  end

  test "Billie: knowledge answers from data, a clear instruction becomes an editable preview, exploration offers actions" do
    asset = quick_add(fixed_asset: {name: "Synthetic Tesla", asset_type: "car", category: "vehicle"}, initial: {current_value: "40000"}, financing: {choice: "fully_owned"})
    post finance_fixed_assets_billie_path, params: {message: "What is my net equity?"}
    assert_select "#billie-reply[data-kind=knowledge]", /\$40,000/

    assert_no_difference -> { Finance::FixedAsset.count } do
      post finance_fixed_assets_billie_path, params: {message: "Add my MacBook Pro as a business asset"}
    end
    assert_select "#billie-reply[data-kind=action][data-intent=create]"
    assert_select "#quick-add-asset[data-open-on-load] #fixed_asset_asset_type option[selected][value=computer]"
    assert_select "#quick-add-asset #fixed_asset_asset_use option[selected][value=business]"
    assert_select "#quick-add-asset #fixed_asset_name[value=?]", "MacBook Pro"

    post finance_fixed_assets_billie_path, params: {message: "I bought a Tesla last month"}
    assert_select "#billie-reply[data-kind=answer_to_action]"

    post finance_fixed_assets_billie_path, params: {message: "Update Synthetic Tesla market value to 38,500"}
    assert_select "#billie-action input[name=amount][value=?]", "38500.0"
    key = SecureRandom.uuid
    params = {action_type: "fixed_asset.valuation.create", asset_id: asset.id, amount: "38500", valued_on: today.iso8601, idempotency_key: key}
    with_memory_cache do
      assert_difference -> { asset.valuations.count } => 1 do
        post finance_fixed_assets_billie_execute_path, params: params
        post finance_fixed_assets_billie_execute_path, params: params
      end
    end
    assert_equal 38_500, asset.reload.latest_valuation.amount

    post finance_fixed_assets_billie_path, params: {message: "How much interest will I save by paying an extra $200 each month?"}
    assert_select "#billie-reply[data-intent=financing]"
    assert_select "#billie-reply a[data-tool=early_payoff]"
  end

  test "page Billie actions run through the shared Billie Command pipeline: audit, command record and one-shot undo" do
    asset = Finance::FixedAsset.create!(user: @user, name: "Pipeline Car", category: "vehicle", currency: "USD")
    loan = @user.finance_bank_accounts.create!(manual: true, name: "Car loan", account_type: "loan", currency: "USD", opening_balance: -9000)
    post finance_fixed_assets_billie_execute_path, params: {action_type: "fixed_asset.loan.link", asset_id: asset.id, loan_account_id: loan.id, idempotency_key: SecureRandom.uuid}
    assert_redirected_to finance_fixed_asset_path(asset)
    assert_equal [loan.id], asset.reload.liability_links.map(&:bank_account_id)
    request = BillieCommand::CommandRequest.where(user: @user).order(:created_at).last
    assert_equal ["fixed_asset.loan.link"], request.intents
    token = flash[:billie_undo]
    assert token.present?
    follow_redirect!
    assert_select "form.fa-undo-bar input[name=token]"
    post finance_fixed_assets_billie_undo_path, params: {token: token}
    assert_empty asset.reload.liability_links
    assert_equal "unspecified", asset.financing_status
    post finance_fixed_assets_billie_undo_path, params: {token: token}
    assert_equal I18n.t("billie.fixed_assets.billie.undo_refused"), flash[:alert], "an undo token is one-shot"
  end

  test "Billie execute and every record route are scoped to the signed-in person" do
    other = create(:onboarded_user)
    theirs = Finance::FixedAsset.create!(user: other, name: "Theirs", category: "other", currency: "USD")
    get finance_fixed_assets_path # establishes the signed-in session cookie before the refused requests
    post finance_fixed_assets_billie_execute_path, params: {action_type: "fixed_asset.valuation.create", asset_id: theirs.id, amount: "1"}
    assert_response :not_found
    patch financing_finance_fixed_asset_path(theirs), params: {financing: {choice: "fully_owned"}}
    assert_response :not_found
    patch display_finance_fixed_asset_path(theirs), params: {visible: %w[current_value]}
    assert_response :not_found
    post estimate_finance_fixed_asset_path(theirs)
    assert_response :not_found
    assert_equal "unspecified", theirs.reload.financing_status
  end

  test "every released Fixed Assets capability is available to an ordinary account (no paywall or lock)" do
    asset = quick_add(financing: {choice: "fully_owned"})
    [finance_fixed_assets_path, finance_fixed_assets_path(view: "accounting"), finance_fixed_asset_path(asset), new_finance_fixed_asset_path, finance_fixed_assets_register_path(format: :csv)].each do |path|
      get path
      assert_response :success, path
      assert_no_match(/upgrade to|upgrade-prompt|paywall|bw-locked|data-locked/i, response.body, path)
    end
  end

  test "every language renders the redesigned pages without missing translations" do
    asset = quick_add(fixed_asset: {details: {brand: "Synthetic"}, accounting: {method: "straight_line", capitalized_cost: "1000", in_service_date: "2025-01-01", useful_life_months: "12", residual_value: "0"}},
      initial: {current_value: "900"}, financing: {choice: "link_existing", loan_account_id: loan_account.id})
    I18n.available_locales.map(&:to_s).each do |locale|
      [finance_fixed_assets_path(locale: locale), finance_fixed_assets_path(locale: locale, view: "accounting"), finance_fixed_asset_path(asset, locale: locale),
        new_finance_fixed_asset_path(locale: locale), edit_finance_fixed_asset_path(asset, locale: locale)].each do |path|
        get path
        assert_response :success, path
        assert_no_match(/translation[ _]missing|Translation missing/i, response.body, "#{locale} #{path}")
        next if locale == "en"
        ["Financing Engine", "Add later", "Additional Details", "Display Options", "Estimate market value"].each do |phrase|
          assert_no_match(/>\s*#{Regexp.escape(phrase)}\s*</, response.body, "#{locale} #{path} shows English: #{phrase}")
        end
      end
    end
  end

  test "disposal records the method, keeps linked loans unsettled and reports book gain or loss" do
    loan = loan_account(owed: 5_000)
    asset = quick_add(fixed_asset: {accounting: {method: "straight_line", capitalized_cost: "12000", in_service_date: (today << 24).beginning_of_month.iso8601, useful_life_months: "60", residual_value: "2000"}},
      initial: {current_value: "8000"}, financing: {choice: "link_existing", loan_account_id: loan.id})
    patch dispose_finance_fixed_asset_path(asset), params: {disposed_on: today.iso8601, disposal_price: "9000", disposal_costs: "500", disposal_method: "trade_in"}
    asset.reload
    assert_equal ["trade_in", 9000], [asset.disposal_method, asset.disposal_price]
    assert_equal [loan.id], asset.liability_links.map(&:bank_account_id), "the loan stays linked and unsettled"
    assert_equal(-5_000, Finance::BankAccount.balances_for(@user)[loan.id])
    get finance_fixed_asset_path(asset)
    assert_select "#disposal-summary", /Net proceeds/
    assert_select "#disposal-loans-note"
    assert_not Finance::FixedAssets::Portfolio.for(@user).held.map(&:id).include?(asset.id), "disposed assets leave the active totals"
  end

  private

  def with_memory_cache
    original = Rails.cache
    Rails.cache = ActiveSupport::Cache::MemoryStore.new
    yield
  ensure
    Rails.cache = original
  end
end
