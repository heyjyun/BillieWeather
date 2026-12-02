module BillieCommand
  # Fixed Assets and Financing Engine commands (docs/architecture/fixed-assets.md § Billie). Kept in their own file so
  # the module that owns them can change them; BillieCommand::Registry::COMMANDS includes them (one splice line), so
  # the command bar, Ask Billie agents (Ai::CommandTools), the apps' interpreter and the Fixed Assets page's Billie box
  # all reach the same allowlisted commands, validation, preview, confirmation, audit and undo.
  #
  # Every write goes through Finance::FixedAssets::Operations (the Fixed Assets forms use the same models and
  # services). Financing simulations are read-only: nothing is saved and no account changes.
  module FixedAssetCommands
    C = Registry::Command
    P = Registry::Param

    ASSET_TYPES = Finance::FixedAssets::Taxonomy::TYPES.keys.freeze
    ASSET_USES = Finance::FixedAsset::ASSET_USES
    ASSET_REF = P.new(name: "asset", type: "text", required: true, max: 100, description: "name of one of the person's fixed assets, as written")
    FREQUENCIES = %w[monthly biweekly weekly quarterly annually].freeze

    COMMANDS = [
      C.new(id: "fixed_asset.create", type: "action", risk: "low", undo: "reversible", handler: "FixedAssetCreate", module_id: "fixed_assets",
        description: "Add a fixed asset the person owns (property, vehicle, equipment, valuables). Values the person did not state stay unknown; financing defaults to 'add later' (unknown debt, never zero).",
        params: [P.new(name: "name", type: "text", max: 100, description: "short name, e.g. 'Tesla Model 3' or 'Lake house'"),
          P.new(name: "description", type: "text", max: 160, description: "the person's words describing the asset when no name was given"),
          P.new(name: "asset_type", type: "enum", values: ASSET_TYPES),
          P.new(name: "amount", type: "decimal", description: "the money amount the person stated"),
          P.new(name: "amount_role", type: "enum", values: %w[purchase_price current_value], description: "what the amount is: price paid (default) or what it is worth now"),
          P.new(name: "currency", type: "currency"), P.new(name: "acquired_on", type: "date"),
          P.new(name: "asset_use", type: "enum", values: ASSET_USES),
          P.new(name: "financing", type: "enum", values: %w[unspecified fully_owned], description: "fully_owned only when the person said it has no loan")],
        examples: ["添加一套价值50万美元的房产", "I bought a Tesla Model 3 for $42,000 last month", "Add my MacBook Pro worth $2,000"]),
      C.new(id: "fixed_asset.update", type: "action", risk: "medium", undo: "reversible", handler: "FixedAssetUpdate", module_id: "fixed_assets",
        description: "Change the name, type, use, purchase price or acquisition date of ONE fixed asset.",
        params: [ASSET_REF, P.new(name: "new_name", type: "text", max: 100), P.new(name: "new_asset_type", type: "enum", values: ASSET_TYPES),
          P.new(name: "new_asset_use", type: "enum", values: ASSET_USES), P.new(name: "new_purchase_price", type: "decimal"),
          P.new(name: "new_acquired_on", type: "date")],
        examples: ["把湖边别墅改为投资用途", "Rename my car to Family SUV", "Mark the rental condo as investment"]),
      C.new(id: "fixed_asset.valuation.record", type: "action", risk: "medium", undo: "reversible", handler: "FixedAssetValuationRecord", module_id: "fixed_assets",
        description: "Record the current value the person states for ONE fixed asset (their estimate, or an appraisal they have). Earlier values are kept.",
        params: [ASSET_REF, P.new(name: "amount", type: "decimal", required: true), P.new(name: "date", type: "date"),
          P.new(name: "source", type: "enum", values: %w[manual appraisal], description: "appraisal only when the person said it was appraised")],
        examples: ["我的房子现在值60万美元", "Update my car's value to $30,000", "The condo was appraised at $410,000"]),
      C.new(id: "fixed_asset.valuation.estimate", type: "action", risk: "low", undo: "reversible", handler: "FixedAssetValuationEstimate", module_id: "fixed_assets",
        description: "Estimate the market value of ONE fixed asset from the evidence BillieWeather has (completed sales, appraisals, asking prices). Saved as a suggestion the person can use or dismiss; never presented as a verified market value.",
        params: [ASSET_REF], examples: ["估算一下我的车值多少", "Estimate the market value of my house"]),
      C.new(id: "fixed_asset.loan.link", type: "action", risk: "medium", undo: "reversible", handler: "FixedAssetLoanLink", module_id: "fixed_assets",
        description: "Link an existing loan account to ONE fixed asset (shared loans may give an allocation percent). Nothing is paid or moved.",
        params: [ASSET_REF, P.new(name: "account", type: "account", required: true, max: 80, description: "the loan account the person named"),
          P.new(name: "allocation_percent", type: "decimal", description: "share of the loan for this asset, only when stated")],
        examples: ["把房贷关联到湖边别墅", "Link my Chase auto loan to the Tesla"]),
      C.new(id: "fixed_asset.dispose", type: "action", risk: "high", undo: "reversible", handler: "FixedAssetDispose", module_id: "fixed_assets",
        description: "Record that ONE fixed asset was sold, scrapped, donated, traded in or lost, with proceeds and costs. Linked loans are not paid off by this.",
        params: [ASSET_REF, P.new(name: "date", type: "date"), P.new(name: "proceeds", type: "decimal"), P.new(name: "costs", type: "decimal"),
          P.new(name: "method", type: "enum", values: Finance::FixedAsset::DISPOSAL_METHODS)],
        examples: ["我把旧车卖了8000美元", "I sold the rental condo for $450,000 with $20,000 closing costs"]),
      C.new(id: "fixed_asset.depreciation.query", type: "query", risk: "read", handler: "FixedAssetDepreciationQuery", module_id: "fixed_assets",
        description: "Book depreciation of the person's fixed assets (or ONE asset): method, accumulated depreciation, net book value and this year's charge. Book value is not market value.",
        params: [P.new(name: "asset", type: "text", max: 100)], examples: ["我的车折旧了多少", "What's the book value of my equipment?", "show depreciation"]),
      C.new(id: "financing.simulate", type: "query", risk: "read", handler: "FinancingSimulate", module_id: "fixed_assets",
        description: "Simulate a loan with the Financing Engine: payment per period, total interest and total paid for a principal, annual rate (percent) and term. A simulation only: nothing is saved.",
        params: [P.new(name: "principal", type: "decimal", required: true), P.new(name: "annual_rate", type: "decimal", required: true, description: "nominal annual rate in percent, e.g. 6.5"),
          P.new(name: "term_months", type: "integer", required: true, min: 1, max: 600), P.new(name: "frequency", type: "enum", values: FREQUENCIES),
          P.new(name: "currency", type: "currency")],
        examples: ["贷款30万，利率6.5%，30年，月供多少", "What would the payment be on a $40,000 car loan at 5% for 60 months?"])
    ].freeze
  end
end
