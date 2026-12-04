module Finance
  class KnowledgeRevision < ActiveRecord::Base
    self.table_name = "finance_knowledge_revisions"
    belongs_to :user
    validates :state, inclusion: {in: %w[candidate validated shadow active revoked expired]}
    validates :schema_version, inclusion: {in: [1]}
    validates :match_key, if: :category_id?, format: {with: /\A[a-z][a-z &'-]{2,78}[a-z]\z/}
    validates :source, inclusion: {in: %w[managed_decision user_review correction evaluation rollback expiry managed_summary managed_reasoning local_review]}
    validate do
      if category_id.nil?
        errors.add(:match_key, :invalid) unless InsightPatterns::KEYS.include?(match_key) || ForecastPatterns::ALL_KEYS.include?(match_key)
      elsif !%w[revoked expired].include?(state) && !Category.exists?(user_id: user_id, id: category_id, category_kind: "expense")
        errors.add(:category_id, :invalid)
      end
      errors.add(:evidence, :invalid) unless evidence.length <= 3 && evidence.uniq == evidence
    end
    def readonly? = persisted?
  end
end
