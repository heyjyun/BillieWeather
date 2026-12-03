module StandingTagRuleActions
  def index
    render json: Finance::TagRuleBook.read(current_user)
  end

  def create = write_rule(:create)
  def update = write_rule(:update)
  def destroy = write_rule(:delete)

  def undo
    batch = current_user.finance_audit_events.where(actor: "rule", batch_id: params[:id], action: "batch_update")
    return head :not_found unless batch.exists?
    render json: Finance::Ledger.new(current_user).undo_batch(params[:id])
  rescue Finance::Ledger::Invalid
    head :conflict
  end

  private

  def write_rule(action)
    result = current_user.with_lock do
      rule = (action == :create) ? current_user.finance_tag_rules.new : current_user.finance_tag_rules.find(params[:id])
      if rule.persisted? && params[:revision].present? && rule.updated_at.utc.iso8601(6) != params[:revision]
        next [nil, :conflict]
      end
      before = rule.persisted? ? audit_fields(rule) : {}
      if action == :delete
        Finance::AuditEvent.record!(user: current_user, action: "delete", subject: rule, changes: {"before" => before, "after" => {}})
        rule.destroy!
        next [{id: rule.id.to_s}, :ok]
      end
      rule.update!(rule_fields)
      result = Finance::TagRuleApplier.apply!(user: current_user, rules: [rule])
      after = audit_fields(rule)
      changed = (before.keys | after.keys).reject { |key| before[key] == after[key] }
      Finance::AuditEvent.record!(user: current_user, action: action.to_s, subject: rule,
        changes: {"before" => before.slice(*changed), "after" => after.slice(*changed)})
      [Finance::TagRuleBook.row(rule).merge(applied: result[:applied], rule_batch_id: result[:batch_id]), (action == :create) ? :created : :ok]
    end
    render json: result.first, status: result.last
  rescue ActiveRecord::RecordInvalid => error
    render json: {error: error.record.errors.full_messages.to_sentence}, status: :unprocessable_entity
  rescue ActiveRecord::RecordNotUnique
    render json: {error: "duplicate_rule"}, status: :unprocessable_entity
  rescue ActiveRecord::RecordNotFound
    head :not_found
  end

  def rule_fields
    fields = params.require(:tag_rule).permit(:tag_id, :merchant_key, :category, :bank_account_id, :project_id, :active).to_h
    if fields[:merchant_key].present?
      fields[:merchant_key] = Finance::Categorizer.merchant_key(fields[:merchant_key])
      raise ActionController::BadRequest if fields[:merchant_key].blank?
    end
    fields.transform_values { |value| value.is_a?(String) ? value.presence : value }
  end

  def audit_fields(rule)
    {"tag" => rule.tag&.name, "merchant_key" => rule.merchant_key, "category" => rule.category,
     "account" => rule.bank_account&.display_name, "project" => rule.project&.name, "active" => rule.active}
  end
end
