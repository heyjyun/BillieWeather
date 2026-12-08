module Finance
  # Versioned, personal rules for exact expense classification and read-only monthly observations.
  module Knowledge
    ENGINE_VERSION = "1.0.0"
    SCHEMA_VERSION = 1

    module_function

    def merchant(description)
      return unless description.is_a?(String) && description.bytesize.between?(4, 80) && description.ascii_only?
      value = description.downcase.squish
      value if value.match?(/\A[a-z][a-z &'-]{2,78}[a-z]\z/) && !ProviderPrivacy.sensitive?(value)
    end

    def history(user) = KnowledgeRevision.where(user_id: user.id)
    def head(user, key) = history(user).where(match_key: key).order(version: :desc).first

    def heads(user, through: nil)
      scope = history(user)
      scope = scope.where(version: ..through) if through
      KnowledgeRevision.from(scope.select("DISTINCT ON (match_key) finance_knowledge_revisions.*")
        .order(:match_key, version: :desc), :finance_knowledge_revisions)
    end

    def usable?(row, node)
      row && row.schema_version == SCHEMA_VERSION && row.state == "active" && row.expires_at.future? &&
        row.category_id.present? && row.evidence.uniq.size == 3 && merchant(row.match_key) == row.match_key && node&.kind == "expense" && !node.hidden
    end

    def visible_nodes(tree)
      tree.nodes.select { |node| tree.path_names(node.name).none? { |name| tree.hidden?(name) } }.index_by(&:id)
    end

    def public_rules(user, global)
      rules = ReviewedKnowledge.wire(global)
      return rules if rules.empty? || user.finance_knowledge_version.zero?
      # A private correction, revocation or conflicting candidate has precedence.
      occupied = heads(user).where(match_key: rules.pluck(:merchant)).pluck(:match_key)
      rules.reject { |rule| occupied.include?(rule[:merchant]) }
    end

    # merchant => {name:, source: "personal"|"public", override: Boolean}. Personal rules replace public ones for the same
    # merchant; the categorizer decides where each source ranks (Finance::Categorizer#categorize).
    def active_rules(user, tree)
      nodes = visible_nodes(tree)
      global = LearningScope.find_by(scope_key: "global")
      by_key = nodes.values.index_by(&:key)
      rules = public_rules(user, global).each_with_object({}) do |rule, result|
        node = by_key[rule[:key]]
        result[rule[:merchant]] = {name: node.name, source: "public", override: rule[:override] == true} if node&.kind == "expense"
      end
      return rules if user.finance_knowledge_version.zero?
      heads(user).where.not(category_id: nil).where(state: "active").where("expires_at > ?", Time.current).each_with_object(rules) do |row, result|
        node = nodes[row.category_id]
        result[row.match_key] = {name: node.name, source: "personal", override: false} if usable?(row, node)
      end
    end

    def active_categories(user, tree) = active_rules(user, tree).transform_values { |rule| rule[:name] }

    def maintain(user, limit:)
      heads(user).where("state = 'validated' OR (state <> 'expired' AND expires_at <= ?)", Time.current)
        .order(:version).limit(limit).each do |row|
        row.expires_at.past? ? expire(user, row) : evaluate(user, row)
      end
    end

    def snapshot(user, since: nil, digest: nil)
      user.with_lock do
        tree = CategoryTree.new(user)
        nodes = visible_nodes(tree)
        version = user.finance_knowledge_version
        owner = "id:#{user.finance_owner_uid}"
        rules = wire_rules(user, nodes)
        global = LearningScope.find_by(scope_key: "global")
        global_version = global&.knowledge_version.to_i
        if global_version.positive?
          keys = nodes.values.filter_map(&:key)
          shared = public_rules(user, global).select { |r| keys.include?(r[:key]) }.map { |r| r.merge(source: "public") }
          rules = (rules + shared).uniq { |r| r[:merchant] }.first(512)
          next {schema: SCHEMA_VERSION, owner: owner, version: version, global_version: global_version,
                digest: cache_digest(owner, version, rules), rules: rules}
        end
        envelope = {schema: SCHEMA_VERSION, owner: owner, version: version, digest: cache_digest(owner, version, rules)}
        if since&.between?(0, version) && digest.to_s.match?(/\A[0-9a-f]{64}\z/)
          previous = (since == version) ? rules : wire_rules(user, nodes, through: since)
          if cache_digest(owner, since, previous) == digest
            removed = previous.map { |item| item[:merchant] } - rules.map { |item| item[:merchant] }
            return envelope.merge(base: since, removed: removed, rules: rules - previous)
          end
        end
        envelope.merge(rules: rules)
      end
    end

    def cache_digest(owner, version, rules)
      Digest::SHA256.hexdigest([SCHEMA_VERSION, owner, version, rules].to_json)
    end

    def wire_rules(user, nodes, through: nil)
      heads(user, through: through).where.not(category_id: nil).where(state: "active").where("expires_at > ?", Time.current)
        .order(version: :desc).limit(512).filter_map do |row|
        node = nodes[row.category_id]
        next unless usable?(row, node) && node.key
        {merchant: row.match_key, key: node.key, expires: row.expires_at.to_i, source: "personal"}
      end
    end

    # Called while Ledger holds the owner's write lock. A second prediction adds no evidence.
    def discover(user, entry, tree, origin: nil)
      return unless entry.user_id == user.id && entry.category_source == "ai"
      key = merchant(entry.original_description)
      node = tree.node(entry.category)
      return unless key && entry.amount.negative? && node&.kind == "expense" && !node.hidden
      previous = head(user, key)
      return if previous && previous.state != "expired" && previous.expires_at.future?
      append(user, key, node.id, "candidate", "managed_decision", [], origin_id: origin&.id)
    end

    # Caller supplies a human-verified ledger entry under the same owner lock as the edit.
    def review(user, entry, tree, correction_only: false)
      return unless entry.user_id == user.id
      # Only a person's own confirmation is evidence; Uncategorized stays allowed so a rejection can revoke.
      return unless Array(entry.user_locked_fields).include?("category") || entry.category == Transaction::UNCATEGORIZED
      key = merchant(entry.original_description)
      return unless key && entry.amount.negative?
      previous = head(user, key)
      unless previous
        node = tree.node(entry.category)
        return if Categorizer.new(user: user).category_key(key, entry.amount)
        if !correction_only && node&.kind == "expense" && !node.hidden && entry.user_locked_fields.include?("category")
          append(user, key, node.id, "candidate", "user_review", [entry.id])
        end
        return
      end
      return unless previous.schema_version == SCHEMA_VERSION && previous.expires_at.future?
      if previous.state == "validated"
        evaluate(user, previous)
        previous = head(user, key)
      end
      node = tree.node(entry.category)
      if node&.id != previous.category_id || node&.kind != "expense" || node.hidden
        return if previous.state == "revoked"
        append(user, key, previous.category_id, "revoked", "correction", previous.evidence, origin_id: previous.origin_usage_event_id)
        append(user, key, node.id, "candidate", "correction", [entry.id]) if node&.kind == "expense" && !node.hidden
        return
      end
      return if correction_only
      return unless %w[candidate shadow].include?(previous.state) && !previous.evidence.include?(entry.id)
      evidence = previous.evidence + [entry.id]
      state = (evidence.size == 1) ? "candidate" : "validated"
      row = append(user, key, node.id, state, "user_review", evidence, origin_id: previous.origin_usage_event_id)
      FinanceKnowledgeJob.perform_later(user.id, row.version) if state == "validated"
    end

    def evidence_valid?(user, row)
      category = Category.find_by(user_id: user.id, id: row.category_id, category_kind: "expense")
      return false unless category && !category.hidden?
      entries = Transaction.live.where(user_id: user.id, id: row.evidence, category: category.name)
      entries = entries.where("jsonb_exists(user_locked_fields, 'category')")
      entries = entries.to_a
      distinct = entries.uniq { |entry| [entry.bank_account_id, entry.booked_on, entry.amount, entry.original_description] }
      distinct.size == row.evidence.size && entries.all? { |entry| entry.amount.negative? && merchant(entry.original_description) == row.match_key }
    end

    def invalidate_evidence(user, entry)
      return if user.finance_knowledge_version.zero?
      key = merchant(entry.original_description)
      return unless key
      row = head(user, key)
      return unless row && %w[candidate validated shadow active].include?(row.state) && row.evidence.include?(entry.id)
      append(user, key, row.category_id, "revoked", "evaluation", row.evidence, origin_id: row.origin_usage_event_id) unless evidence_valid?(user, row)
    end

    def evaluate(user, row)
      return unless row.state == "validated" && head(user, row.match_key)&.id == row.id
      state = if row.expires_at.past?
        "expired"
      elsif !evidence_valid?(user, row)
        "revoked"
      else
        (row.evidence.size == 3) ? "active" : "shadow"
      end
      append(user, row.match_key, row.category_id, state, "evaluation", row.evidence, origin_id: row.origin_usage_event_id)
    end

    def expire(user, row)
      return unless row.expires_at.past? && row.state != "expired" && head(user, row.match_key)&.id == row.id
      append(user, row.match_key, row.category_id, "expired", "expiry", row.evidence, origin_id: row.origin_usage_event_id)
    end

    def append(user, key, category_id, state, source, evidence, origin_id: nil)
      user.increment!(:finance_knowledge_version)
      LearningScope.for_user(user).record!(source)
      history(user).create!(version: user.reload.finance_knowledge_version, match_key: key, category_id: category_id,
        state: state, source: source, evidence: evidence, origin_usage_event_id: origin_id, expires_at: category_id ? 90.days.from_now : 1.year.from_now)
    end
    private_class_method :append

    # Pattern evidence for Finance::InsightPatterns consists of calendar months, represented as
    # YYYYMM; for Finance::ForecastPatterns (Data Loop D/E) it is Finance::ForecastOutcome ids. Either
    # way only a fixed read-only observation can be activated, never amounts or model prose.
    def record_pattern(user, key, state, source, evidence, origin_id: nil)
      raise ArgumentError unless InsightPatterns::KEYS.include?(key) || ForecastPatterns::ALL_KEYS.include?(key)
      append(user, key, nil, state, source, evidence, origin_id: origin_id)
    end

    # Restore one owner's published view. Later evidence remains immutable. Refuse
    # to resurrect a rule whose three independent current labels no longer agree.
    def restore_through!(user, version)
      raise ArgumentError unless version.zero? || history(user).exists?(version: version)
      previous = heads(user, through: version).index_by(&:match_key)
      tree = CategoryTree.new(user)
      heads(user).where("version > ?", version).order(:version).each do |current|
        old = previous[current.match_key]
        if old&.state == "active" && old.expires_at.future?
          next if current.state == "active" && current.category_id == old.category_id && current.evidence == old.evidence
          valid = if old.category_id
            category = Category.find_by(user_id: user.id, id: old.category_id)
            category && usable?(old, tree.node(category.name)) && evidence_valid?(user, old)
          else
            InsightPatterns::KEYS.include?(old.match_key) ? InsightPatterns.restorable?(user, old) : ForecastPatterns.restorable?(user, old)
          end
          raise ArgumentError unless valid
          append(user, old.match_key, old.category_id, "active", "rollback", old.evidence, origin_id: old.origin_usage_event_id)
        elsif !%w[revoked expired].include?(current.state)
          append(user, current.match_key, current.category_id, "revoked", "rollback", current.evidence, origin_id: current.origin_usage_event_id)
        end
      end
    end

    # User-initiated rejection of a pending candidate (Learning Center "Reject"). Immediately revokes it,
    # unlike the automatic revocation in `review`'s correction path which requires a category change. A
    # rejected key can start a new candidate later from new evidence (`discover`); it just isn't
    # reconsidered until something the person actually does starts it again. No-op outside candidate/shadow
    # (an active rule needs its own correction flow; an already-revoked/expired one has nothing to reject).
    def reject_candidate(user, match_key)
      row = head(user, match_key)
      return unless row && %w[candidate shadow].include?(row.state)
      append(user, match_key, row.category_id, "revoked", "user_review", row.evidence, origin_id: row.origin_usage_event_id)
    end

    def rollback!(user, version)
      user.with_lock do
        old = history(user).find_by!(version: version, state: "active")
        category = Category.find_by(user_id: user.id, id: old.category_id)
        raise ArgumentError, "review required" unless category && usable?(old, CategoryTree.new(user).node(category.name)) && evidence_valid?(user, old)
        current = head(user, old.match_key)
        return current if current.version == old.version || (current.state == "active" && current.category_id == old.category_id)
        append(user, old.match_key, old.category_id, "active", "rollback", old.evidence, origin_id: old.origin_usage_event_id)
      end
    end
  end
end
