module Finance
  # A physical asset the person owns (Fixed Assets module, docs/architecture/fixed-assets.md): real estate,
  # a vehicle, equipment, precious metals and collectibles, or anything else physical. What it is worth
  # comes from its dated valuations (FixedAssetValuation); the loans that finance it stay loan accounts
  # (FixedAssetLiability → BankAccount) and its rent and costs stay transactions (FixedAssetTransaction),
  # so every amount has exactly one home. Figures are computed by FixedAssets::Metrics; an input the
  # person has not given is unknown (nil), never zero.
  class FixedAsset < ActiveRecord::Base
    self.table_name = "finance_fixed_assets"

    CATEGORIES = %w[real_estate vehicle equipment precious_metals other].freeze
    USAGES = %w[personal income_producing].freeze
    DEPRECIATION_METHODS = %w[none straight_line declining_balance].freeze
    # Redesign (2026-12-02, docs/progress/FIXED_ASSETS_REDESIGN.md). Asset use, financing and accounting are
    # independent of the category and of each other. "unspecified" is never read as zero debt.
    ASSET_USES = %w[unspecified personal investment business mixed].freeze
    FINANCING_STATUSES = %w[unspecified fully_owned financed].freeze
    VALUATION_REFRESH = %w[manual weekly monthly quarterly].freeze
    DISPOSAL_METHODS = %w[sale trade_in donation retirement write_off other].freeze
    MONEY = {greater_than_or_equal_to: 0, less_than: 10**13}.freeze
    DOCUMENT_TYPES = %w[application/pdf image/jpeg image/png image/heic image/webp text/plain text/csv].freeze
    MAX_DOCUMENT_BYTES = 15.megabytes
    MAX_DOCUMENTS = 20

    belongs_to :user
    belongs_to :custom_category, class_name: "Finance::FixedAssetCategory", optional: true
    has_many :valuations, -> { order(:valued_on, :id) }, class_name: "Finance::FixedAssetValuation", inverse_of: :fixed_asset, dependent: :delete_all
    has_many :liability_links, class_name: "Finance::FixedAssetLiability", inverse_of: :fixed_asset, dependent: :delete_all
    has_many :liability_accounts, through: :liability_links, source: :bank_account
    has_many :cash_flows, -> { order(:kind, :id) }, class_name: "Finance::FixedAssetCashFlow", inverse_of: :fixed_asset, dependent: :delete_all
    has_many :transaction_links, class_name: "Finance::FixedAssetTransaction", inverse_of: :fixed_asset, dependent: :delete_all
    has_many_attached :documents, service: :private_database, dependent: :purge

    validates :name, presence: true, length: {maximum: 100}, format: {with: /\A[^\p{Cc}]*\z/}
    validates :category, inclusion: {in: CATEGORIES}
    validates :usage, inclusion: {in: USAGES}
    validates :asset_use, inclusion: {in: ASSET_USES}
    validates :financing_status, inclusion: {in: FINANCING_STATUSES}
    validates :valuation_refresh, inclusion: {in: VALUATION_REFRESH}
    validates :disposal_method, inclusion: {in: DISPOSAL_METHODS}, allow_nil: true
    validates :asset_type, inclusion: {in: ->(_) { FixedAssets::Taxonomy::TYPE_KEYS }}, allow_nil: true
    validate :structured_fields
    validates :currency, inclusion: {in: ->(_) { Fx::Registry::SELECTABLE }}
    validates :ownership_percent, numericality: {greater_than: 0, less_than_or_equal_to: 100}
    validates :location, length: {maximum: 200}
    validates :note, length: {maximum: 2000}
    validates :purchase_price, :acquisition_costs, :residual_value, :disposal_price, :disposal_costs, numericality: MONEY, allow_nil: true
    validates :depreciation_method, inclusion: {in: DEPRECIATION_METHODS}
    validates :useful_life_months, numericality: {only_integer: true, in: 1..1200}, allow_nil: true
    validate :depreciation_inputs
    validate :disposal_inputs
    validate :custom_category_matches
    validate :documents_allowed
    validate { errors.add(:currency, :invalid) if persisted? && will_save_change_to_currency? }

    before_validation do
      self.name = name.to_s.squish
      self.location = location.to_s.squish.presence
      self.note = note.to_s.strip.presence
      self.asset_type = asset_type.presence
      self.details = FixedAssets::Taxonomy.clean_details(details)
      # The Accounting Details form does not carry units-of-production usage: keep what FixedAssets::Usage recorded
      # when an edit replaces the accounting hash without that key.
      if persisted? && accounting.is_a?(Hash) && !accounting.key?("units_by_period") && !accounting.key?(:units_by_period) &&
          (kept = accounting_in_database.to_h["units_by_period"]).present?
        self.accounting = accounting.merge("units_by_period" => kept)
      end
      self.accounting = FixedAssets::Taxonomy.clean_accounting(accounting)
      self.display_overrides = FixedAssets::DisplayOptions.clean_overrides(display_overrides)
    end

    scope :active, -> { where(archived_at: nil, disposed_on: nil) }
    scope :held, -> { where(disposed_on: nil) }
    scope :ordered, -> { order(:sort_order, :id) }

    def archived? = archived_at.present?
    def disposed? = disposed_on.present?
    def income_producing? = usage == "income_producing"
    def depreciating? = depreciation_method != "none"

    def status
      return "disposed" if disposed?
      archived? ? "archived" : "active"
    end

    # The person's share as a fraction (0 < share <= 1).
    def share = ownership_percent.to_d / 100

    def fully_owned? = financing_status == "fully_owned"
    def financing_unspecified? = financing_status == "unspecified" && liability_links.empty?

    # Only confirmed valuations are the asset's value; suggestions wait for the person (Use / Adjust / Dismiss).
    def latest_valuation(on: nil)
      list = valuations.to_a.select(&:confirmed?)
      list = list.select { |v| v.valued_on <= on } if on
      list.max_by { |v| [v.valued_on, v.id.to_i] }
    end

    # Purchase price plus acquisition costs (closing costs, taxes, fees) for 100%; nil when the price is unknown.
    def cost_basis
      return if purchase_price.nil?
      purchase_price + acquisition_costs.to_d
    end

    def category_label
      custom_category ? custom_category.path_name : I18n.t("billie.fixed_assets.categories.#{category}")
    end

    private

    def depreciation_inputs
      return unless depreciating?
      errors.add(:useful_life_months, :blank) if useful_life_months.nil?
      errors.add(:purchase_price, :blank) if purchase_price.nil?
      errors.add(:acquired_on, :blank) if acquired_on.nil?
      errors.add(:residual_value, :less_than_or_equal_to, count: cost_basis) if residual_value && cost_basis && residual_value > cost_basis
    end

    def disposal_inputs
      if disposed_on.nil?
        errors.add(:disposal_price, :present) if disposal_price
        errors.add(:disposal_costs, :present) if disposal_costs
      elsif acquired_on && disposed_on < acquired_on
        errors.add(:disposed_on, :after_acquisition)
      end
    end

    def structured_fields
      errors.add(:details, :invalid) unless details.is_a?(Hash)
      errors.add(:accounting, :invalid) unless accounting.is_a?(Hash)
      FixedAssets::Taxonomy.accounting_errors(accounting).each { |field| errors.add(:accounting, :invalid, field: field) } if accounting.is_a?(Hash)
    end

    def custom_category_matches
      return unless custom_category
      errors.add(:custom_category, :invalid) unless custom_category.user_id == user_id && custom_category.base_category == category
    end

    def documents_allowed
      return unless documents.attached?
      errors.add(:documents, :too_many, count: MAX_DOCUMENTS) if documents.size > MAX_DOCUMENTS
      documents.each do |document|
        next if document.persisted?
        errors.add(:documents, :content_type) unless DOCUMENT_TYPES.include?(document.blob.content_type)
        errors.add(:documents, :too_large) if document.blob.byte_size > MAX_DOCUMENT_BYTES
      end
    end
  end
end
