module Finance
  # Applies standing Finance::TagRule rows to matching transactions, as one audited, undoable batch —
  # the same convention Finance::Ledger#apply_ai_categories uses for an automatic bulk change (actor
  # "rule", one batch_id, before/after `tag_ids`). Undo goes through the existing, unmodified
  # Finance::Ledger#undo_batch, which already knows how to restore a transaction's `tag_ids` from an
  # audit event — there is no separate undo path to maintain here.
  #
  # Deliberately outside Finance::Categorizer#categorize (see Finance::TagRule's header comment for why
  # tags get their own post-categorization step) and outside Finance::Ledger itself (claimed by another
  # session for this task's entire run; see this task's final report).
  #
  # Called:
  #   - right after a statement import finishes (Finance::StatementImporter.finish_import!, alongside
  #     the existing Categorizer.recategorize_uncategorized! step), so freshly imported rows pick up
  #     standing rules the same pass newly learned merchant categories do;
  #   - immediately when a rule is created, edited, or reactivated (Finance::TagRulesController), so it
  #     also sweeps every already-booked matching transaction right away — the same way
  #     Finance::MerchantRule.remember! retroactively re-files other Uncategorized rows from the same
  #     merchant;
  #   - from BillieCommand::Handlers::TagApply's "always" path, for the same reason.
  #
  # Known gap (see this task's final report): a manual single-entry create/edit
  # (Finance::Ledger#create / #update) does not sweep rules synchronously, because ledger.rb was
  # claimed by another session for this task's whole run and editing it was out of bounds. Re-opening
  # any rule (even toggling it off and on) or the next import picks those up.
  module TagRuleApplier
    module_function

    # rules: scope the sweep to specific rules (e.g. a single just-created/edited one); nil scans every
    # active rule for `user`. scope: narrow the candidate transactions (nil = every live transaction).
    def apply!(user:, rules: nil, scope: nil, actor: "rule")
      rules ||= TagRule.active.where(user_id: user.id).to_a
      rules = rules.select(&:active?)
      return {applied: 0, batch_id: nil} if rules.empty?
      base = scope || Transaction.live.where(user_id: user.id)
      batch_id = SecureRandom.uuid
      applied = 0
      rows = []
      now = Time.current
      User.find(user.id).with_lock do
        rules.each do |rule|
          ids = matching_transaction_ids(base, rule)
          next if ids.empty?
          ids -= TransactionTag.where(tag_id: rule.tag_id, transaction_id: ids).pluck(:transaction_id)
          next if ids.empty?
          ids -= TagRuleSuppression.where(tag_rule_id: rule.id, transaction_id: ids).pluck(:transaction_id)
          next if ids.empty?
          before_by_id = TransactionTag.where(transaction_id: ids).group(:transaction_id).pluck(:transaction_id, Arel.sql("array_agg(tag_id)")).to_h
          TransactionTag.insert_all(ids.map { |id| {transaction_id: id, tag_id: rule.tag_id, user_id: user.id} })
          applied += ids.size
          ids.each do |id|
            before_ids = Array(before_by_id[id]).compact.sort
            rows << {user_id: user.id, actor: actor, action: "batch_update", subject_type: "Transaction", subject_id: id.to_s,
                     batch_id: batch_id, summary: nil, created_at: now,
                     changes_data: {"before" => {"tag_ids" => before_ids}, "after" => {"tag_ids" => (before_ids + [rule.tag_id]).uniq.sort}}, undo_data: nil}
          end
        end
        AuditEvent.insert_all!(rows) if rows.any?
        Profile.where(user_id: user.id).touch_all if applied.positive?
      end
      {applied: applied, batch_id: rows.any? ? batch_id : nil}
    end

    # Records that `tag_id` must not be re-applied to `transaction` by any rule currently producing it
    # (Finance::TagRule's "an explicit choice always wins" precedent). Call this before the tag is
    # actually removed, so the next #apply! does not silently put it back. Returns how many rules were
    # suppressed for this transaction.
    def suppress!(user:, transaction:, tag_id:)
      rules = TagRule.where(user_id: user.id, tag_id: tag_id).to_a.select { |rule| rule.matches?(transaction) }
      return 0 if rules.empty?
      now = Time.current
      TagRuleSuppression.insert_all(
        rules.map { |rule| {user_id: user.id, tag_rule_id: rule.id, transaction_id: transaction.id, created_at: now} },
        unique_by: [:tag_rule_id, :transaction_id]
      )
      rules.size
    end

    def matching_transaction_ids(base, rule)
      scope = base
      scope = scope.where(category: rule.category) if rule.category
      scope = scope.where(bank_account_id: rule.bank_account_id) if rule.bank_account_id
      scope = scope.where(project_id: rule.project_id) if rule.project_id
      if rule.merchant_key
        scope.pluck(:id, :original_description, :description).filter_map do |id, original_description, description|
          id if Categorizer.merchant_key(original_description.presence || description) == rule.merchant_key
        end
      else
        scope.pluck(:id)
      end
    end
  end
end
