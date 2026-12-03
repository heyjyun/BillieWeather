module Finance
  class Insight < ActiveRecord::Base
    self.table_name = "finance_insights"

    # loan_servicing: Finance::Financing::LoanServicing's interim store (one versioned document per loan) until its
    # dedicated tables can be migrated; never shown as an insight (every insight query is kind-scoped).
    KINDS = %w[general tax loan_servicing].freeze

    MANAGED_SOURCES = %w[openai gemini].freeze

    belongs_to :user

    validates :source, inclusion: {in: ["rules", *MANAGED_SOURCES]}
    validates :kind, inclusion: {in: KINDS}
    validates :generated_at, presence: true
    validate :content_is_an_object

    scope :managed, -> { where(source: MANAGED_SOURCES) }
    def managed? = MANAGED_SOURCES.include?(source)

    scope :latest_first, -> { order(generated_at: :desc, id: :desc) }
    scope :general, -> { where(kind: "general") }
    scope :tax, -> { where(kind: "tax") }

    private

    def content_is_an_object
      errors.add(:content, :object_required) unless content.is_a?(Hash)
    end
  end
end
