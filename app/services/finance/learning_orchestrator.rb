module Finance
  module LearningOrchestrator
    class Conflict < StandardError; end
    LEASE = 5.minutes
    LIMIT = 32
    UUID = /\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/

    module_function

    def scope_for(user, kind)
      case kind
      when "tenant" then LearningScope.for_user(user)
      when "global" then ReviewedKnowledge.refresh!
      else raise ArgumentError
      end
    end

    def now = LearningScope.server_time

    def locked(scope, skip_busy: false)
      LearningScope.transaction do
        # All financial writers take the owner lock before the scope lock.
        lock = skip_busy ? "FOR UPDATE SKIP LOCKED" : true
        unless scope.global?
          owner_id = LearningQueue.where(id: scope.learning_queue_id).pick(:user_id)
          user = User.lock(lock).find(owner_id)
        end
        scope.lock!(lock)
        yield user
      end
    end

    def available(scope, user)
      if scope.global?
        return ReviewedKnowledge::CATALOG.map do |id, (merchant, _, key)|
          {version: id, state: "candidate", evidence_count: 2, public_merchant: merchant, category_key: key}
        end
      end
      Knowledge.heads(user).where(state: %w[validated shadow candidate]).order(
        Arel.sql("CASE state WHEN 'validated' THEN 0 WHEN 'shadow' THEN 1 ELSE 2 END, version DESC")
      ).limit(LIMIT).map do |r|
        {version: r.version, state: r.state, evidence_count: r.evidence.size, origin: r.source,
         rule_kind: r.category_id ? "merchant classification" : "monthly observation"}
      end
    end

    def clear_active(scope)
      scope.update!(active_learning_run_id: nil, active_learning_source: nil, learning_lease_expires_at: nil)
    end

    def reap(scope, time)
      return unless scope.active_learning_run_id && scope.learning_lease_expires_at <= time
      scope.runs.where(id: scope.active_learning_run_id, status: "running").update_all(status: "expired", completed_at: time)
      clear_active(scope)
    end

    def held_failures(scope)
      scope.runs.held_cloud_failures.where(from_cursor: scope.last_processed_evidence_cursor, to_cursor: scope.evidence_cursor)
    end

    def max_cloud_failures
      limit = Integer(ENV.fetch("BILLIE_LEARNING_MAX_CLOUD_FAILURES", "3"), exception: false)
      limit&.between?(1, 100) ? limit : 3
    end

    def replayable_run(scope, user)
      return if scope.active_learning_run_id
      run = scope.runs.order(started_at: :desc, id: :desc).first
      return unless run&.status == "failed" && run.source == "cloud" && run.catalog_digest == scope.catalog_digest
      return unless run.statistics["input_knowledge_version"] == (user ? user.finance_knowledge_version : scope.knowledge_version)
      run if run.from_cursor == scope.last_processed_evidence_cursor && run.to_cursor == scope.evidence_cursor
    end

    def claim(scope, source:, actor:, request_id:, replay_of: nil)
      raise ArgumentError unless UUID.match?(request_id.to_s) && %w[local cloud].include?(source)
      raise ArgumentError if !replay_of.nil? && !(source == "local" && replay_of.is_a?(String) && UUID.match?(replay_of))
      locked(scope, skip_busy: source == "cloud") do |user|
        raise Conflict if source == "local" && (!actor&.persisted? || (user && user.id != actor.id))
        raise Conflict if source == "cloud" && actor
        time = now
        reap(scope, time)
        previous = scope.runs.find_by(request_id: request_id)
        if previous
          raise Conflict unless previous.source == source && previous.actor_id == actor&.id
          raise Conflict unless previous.statistics["replay_of"] == replay_of
          next previous
        end
        raise Conflict if scope.active_learning_run_id || scope.evidence_cursor <= scope.last_processed_evidence_cursor
        raise Conflict if replay_of && replayable_run(scope, user)&.id != replay_of
        if source == "cloud"
          eligible = scope.cloud_fallback_enabled && scope.next_cloud_learning_due_at <= time &&
            (!scope.retry_at || scope.retry_at <= time) && (!user || user.active_for_authentication?)
          raise Conflict unless eligible && !held_failures(scope).exists?
        end
        run = scope.runs.create!(id: SecureRandom.uuid, source: source, actor_id: actor&.id, request_id: request_id,
          started_at: time, heartbeat_at: time, status: "running", from_cursor: scope.last_processed_evidence_cursor,
          to_cursor: scope.evidence_cursor, candidates: available(scope, user), catalog_digest: scope.catalog_digest,
          statistics: {input_knowledge_version: user ? user.finance_knowledge_version : scope.knowledge_version, replay_of: replay_of}.compact)
        scope.update!(active_learning_run_id: run.id, active_learning_source: source, learning_lease_expires_at: time + LEASE)
        run
      end
    end

    def owned(scope, id, source, actor)
      raise Conflict unless UUID.match?(id.to_s)
      run = scope.runs.find_by(id: id, source: source, actor_id: actor&.id)
      raise Conflict unless run
      run
    end

    def active!(scope, run)
      raise Conflict unless run.status == "running" && scope.active_learning_run_id == run.id && scope.learning_lease_expires_at > now
    end

    def heartbeat(scope, id, actor, accounting = nil)
      raise ArgumentError unless [nil, "deterministic", "personal_unmetered"].include?(accounting)
      locked(scope) do
        run = owned(scope, id, "local", actor)
        active!(scope, run)
        time = now
        run.update!(cost_micros: nil) if accounting == "personal_unmetered"
        run.update!(heartbeat_at: time)
        scope.update!(learning_lease_expires_at: time + LEASE)
      end
    end

    def cancel(scope, id, actor)
      locked(scope) do
        run = scope.runs.find_by!(id: id)
        # A developer can stop the cloud run servicing the authorized scope.
        raise Conflict if run.source == "local" && run.actor_id != actor.id
        next if run.status == "cancelled"
        active!(scope, run)
        run.update!(status: "cancelled", completed_at: now)
        clear_active(scope)
      end
    end

    def configure(scope, interval, enabled)
      raise ArgumentError unless interval.is_a?(Integer) && interval.between?(3600, 90.days.to_i) && [true, false].include?(enabled)
      locked(scope) do
        anchor = scope.last_successful_learning_at || (scope.next_cloud_learning_due_at - scope.learning_interval_seconds)
        scope.update!(learning_interval_seconds: interval, cloud_fallback_enabled: enabled, next_cloud_learning_due_at: anchor + interval)
      end
    end

    def proposal_for(run)
      {"action" => "validate_candidates", "versions" => run.candidates.pluck("version")}
    end

    def validate_proposal!(proposal, run)
      valid = proposal.is_a?(Hash) && (proposal.keys - %w[action versions pattern]).empty? &&
        proposal["action"] == "validate_candidates" && proposal["versions"].is_a?(Array) &&
        proposal["versions"].all? { |n| n.is_a?(Integer) && n.positive? } &&
        proposal["versions"].sort == run.candidates.pluck("version").sort &&
        (!proposal.key?("pattern") || InsightPatterns::KEYS.include?(proposal["pattern"]))
      raise ArgumentError unless valid
    end

    def complete(scope, id, source:, actor:, proposal:, accounting: nil)
      raise ArgumentError unless [nil, "deterministic", "personal_unmetered"].include?(accounting)
      locked(scope) do |user|
        run = owned(scope, id, source, actor)
        validate_proposal!(proposal, run)
        digest = Digest::SHA256.hexdigest([proposal.fetch("action"), proposal.fetch("versions").sort, proposal["pattern"]].to_json)
        if %w[succeeded partial].include?(run.status)
          raise Conflict unless run.proposal_digest == digest
          next run
        end
        active!(scope, run)
        raise Conflict if source == "cloud" && !scope.cloud_fallback_enabled
        run.update!(cost_micros: nil) if source == "local" && accounting == "personal_unmetered"
        if scope.global?
          raise Conflict unless scope.catalog_digest == run.catalog_digest && !proposal.key?("pattern")
          assessment = ReviewedKnowledge.assess(proposal.fetch("versions"))
          rules = ReviewedKnowledge.validated_rules(proposal.fetch("versions"))
          scope.update!(published_rules: rules, published_until: now + 1.year, knowledge_version: scope.knowledge_version + 1)
        else
          yield if block_given?
          evaluate_book(user, run, proposal)
          scope.update!(knowledge_version: user.reload.finance_knowledge_version)
        end
        if source == "local"
          scope.runs.held_cloud_failures.where(from_cursor: run.from_cursor, to_cursor: run.to_cursor).each do |failure|
            failure.update!(statistics: failure.statistics.merge("resolved_by" => run.id))
          end
        end
        # New evidence after the claim belongs to the next cycle. A bounded batch
        # with remaining validated heads is progress, never a successful cycle reset.
        partial = user && Knowledge.heads(user).where(state: "validated").exists?
        time = now
        active!(scope, run)
        unless partial
          scope.update!(:last_successful_learning_at => time, "last_successful_#{source}_learning_at" => time,
            :last_processed_evidence_cursor => run.to_cursor, :next_cloud_learning_due_at => time + scope.learning_interval_seconds)
        end
        # Provenance of a public publication: which reviewed entries System 0 already covers or contradicts.
        stats = run.statistics.merge(statistics(scope, run))
        stats = stats.merge(reviewed: assessment.map { |entry| entry.slice("id", "status", "system0_key") }) if scope.global?
        run.update!(status: partial ? "partial" : "succeeded", completed_at: time,
          proposal_digest: digest, statistics: stats, knowledge_version: scope.knowledge_version, published_rules: scope.published_rules)
        scope.update!(retry_at: nil) if scope.retry_at
        scope.learning_queue&.update!(checked_at: time, failures: 0, processed_version: scope.knowledge_version)
        clear_active(scope)
        run
      end
    end

    def evaluate_book(user, run, proposal)
      Knowledge.heads(user).where(version: run.candidates.pluck("version"), state: "validated").each { |r| Knowledge.evaluate(user, r) }
      Knowledge.heads(user).where.not(state: "expired").where(expires_at: ..now).limit(LIMIT).each { |r| Knowledge.expire(user, r) }
      pattern = proposal["pattern"]
      return unless pattern || Knowledge.heads(user).where(category_id: nil, state: %w[shadow active]).exists?
      first = user.finance_today.beginning_of_month
      snapshot = Snapshot.new(user: user, start_date: first - 2.months, end_date: first.yesterday).to_h
      InsightPatterns.observe(user, snapshot, proposal: pattern, tier: pattern ? "local_review" : nil)
    end

    def rollback(scope, version, actor)
      raise ArgumentError unless version.is_a?(Integer) && version >= 0
      locked(scope) do |user|
        reap(scope, now)
        raise Conflict if scope.active_learning_run_id
        if scope.global?
          old = scope.runs.where(status: %w[succeeded rolled_back], knowledge_version: version).order(:completed_at).last! unless version.zero?
          restored = old&.published_rules || []
          raise Conflict unless version < scope.knowledge_version
          # A rule restored from an older version is re-assessed against today's System 0: rules it now covers or
          # contradicts are not republished (they would only shadow or fight the built-in rules).
          restored &= ReviewedKnowledge.validated_rules(ReviewedKnowledge::CATALOG.keys) if restored.any?
          scope.update!(published_rules: restored, published_until: now + 1.year, knowledge_version: scope.knowledge_version + 1)
        else
          Knowledge.restore_through!(user, version)
          scope.update!(knowledge_version: user.reload.finance_knowledge_version)
        end
        time = now
        scope.runs.create!(id: SecureRandom.uuid, source: "local", actor_id: actor.id, request_id: SecureRandom.uuid,
          started_at: time, completed_at: time, heartbeat_at: time, status: "rolled_back",
          knowledge_version: scope.knowledge_version, published_rules: scope.published_rules, statistics: {restored_through: version},
          from_cursor: scope.last_processed_evidence_cursor, to_cursor: scope.last_processed_evidence_cursor)
      end
    end

    def tick(limit: LIMIT) = tick_report(limit: limit).fetch(:completed_batches)

    def tick_report(limit: LIMIT)
      ReviewedKnowledge.refresh!
      time = now
      eligible = LearningScope.where(cloud_fallback_enabled: true, next_cloud_learning_due_at: ..time)
        .where("evidence_cursor > last_processed_evidence_cursor AND (learning_lease_expires_at IS NULL OR learning_lease_expires_at <= ?)", time)
        .where("retry_at IS NULL OR retry_at <= ?", time)
        .where.not(id: LearningRun.held_cloud_failures
          .where("finance_learning_runs.learning_scope_id = finance_learning_scopes.id AND from_cursor = last_processed_evidence_cursor AND to_cursor = evidence_cursor")
          .select(:learning_scope_id))
        # A failed book goes behind books already eligible when its backoff ends.
        .order(Arel.sql("GREATEST(next_cloud_learning_due_at, retry_at)"), :id)
      counts = {completed_batches: 0, skipped_batches: 0, failed_batches: 0}
      eligible.limit(Integer(limit).clamp(1, LIMIT)).each { |scope| counts[cloud_run_outcome(scope)] += 1 }
      counts
    end

    def cloud_run_outcome(scope)
      run = claim(scope, source: "cloud", actor: nil, request_id: SecureRandom.uuid)
      nomination = nil
      if !scope.global? && scope.learning_queue.authorization.present?
        user = scope.learning_queue.user
        valid_lease = -> {
          LearningScope.exists?(id: scope.id, active_learning_run_id: run.id, cloud_fallback_enabled: true,
            learning_lease_expires_at: now..)
        }
        LearningRun::Context.set(run: run) { nomination = CloudLearning.nominate(user, now, valid_lease) }
      end
      complete(scope, run.id, source: "cloud", actor: nil, proposal: proposal_for(run)) { nomination&.call }
      :completed_batches
    rescue Conflict, ActiveRecord::RecordNotFound
      fail_run(scope, run) if run
      :skipped_batches
    rescue => error
      fail_run(scope, run) if run
      Rails.logger.warn("BAIE fallback failed (#{error.class.name})")
      :failed_batches
    end

    def fail_run(scope, run)
      locked(scope) do
        next unless scope.active_learning_run_id == run.id
        previous = scope.runs.where.not(id: run.id).order(started_at: :desc, id: :desc).first
        failures = 1
        if previous&.status == "failed" && previous.source == "cloud" && previous.from_cursor == run.from_cursor && previous.to_cursor == run.to_cursor
          failures += previous.statistics.fetch("cloud_failure_count", 1)
        end
        hold = failures >= max_cloud_failures
        time = now
        stats = run.statistics.merge("cloud_failure_count" => failures, "retry_state" => hold ? "awaiting_local_review" : "backoff")
        run.update!(status: "failed", completed_at: time, statistics: stats)
        scope.update!(retry_at: hold ? nil : time + 5.minutes)
        scope.learning_queue&.increment!(:failures)
        clear_active(scope)
      end
    rescue ActiveRecord::RecordNotFound
      # Financial erasure cascades to the lease and its history.
      nil
    end

    def report(scope)
      locked(scope) do |user|
        time = now
        reap(scope, time)
        active = scope.runs.find_by(id: scope.active_learning_run_id) if scope.active_learning_run_id
        events = scope.events.where("cursor > ?", scope.last_processed_evidence_cursor)
        events = events.where(cursor: ..active.to_cursor) if active
        previous = scope.runs.where(status: "succeeded").order(completed_at: :desc).limit(2).to_a
        metrics = %w[local cloud].to_h do |source|
          totals = scope.runs.where(source: source)
          amount = totals.where(cost_micros: nil).exists? ? nil : totals.sum(:cost_micros)
          ["#{source}_cost_micros", amount]
        end
        if previous.size == 2
          a, b = previous.map(&:statistics)
          metrics["s0_coverage_delta"] = a["s0_coverage"] - b["s0_coverage"] if a["s0_coverage"] && b["s0_coverage"]
          metrics["external_inference_reduction"] = b["external_rate"] - a["external_rate"] if a["external_rate"] && b["external_rate"]
        end
        scope.slice(:last_successful_local_learning_at, :last_successful_cloud_learning_at, :last_successful_learning_at,
          :next_cloud_learning_due_at, :learning_interval_seconds, :active_learning_run_id, :active_learning_source,
          :learning_lease_expires_at, :last_processed_evidence_cursor, :cloud_fallback_enabled).merge(
            cloud_retry_held: held_failures(scope).exists?, replayable_cloud_run_id: replayable_run(scope, user)&.id,
            cloud_retry_after: (scope.retry_at if scope.cloud_fallback_enabled && scope.retry_at && scope.retry_at > time),
            scope: scope.global? ? "global" : "tenant", mode: scope.active_learning_source || "collecting",
            knowledge_version: user ? user.finance_knowledge_version : scope.knowledge_version,
            pending_evidence: scope.evidence_cursor - scope.last_processed_evidence_cursor, evidence: events.group(:kind).sum(:quantity),
            candidates: active ? active.candidates : available(scope, user),
            history: scope.runs.order(started_at: :desc).limit(50).map { |r|
              r.slice(:id, :source, :status, :started_at, :completed_at, :knowledge_version, :cost_micros)
                .merge(restored_through: r.statistics["restored_through"], replay_of: r.statistics["replay_of"], retry_state: r.statistics["retry_state"], resolved_by: r.statistics["resolved_by"])
            },
            metrics: {"s0_coverage_delta" => nil, "external_inference_reduction" => nil}.merge(metrics)
          )
      end
    end

    def statistics(scope, run)
      signals = scope.events.where(cursor: (run.from_cursor + 1)..run.to_cursor).group(:kind).sum(:quantity)
      attempted = signals.fetch("s0_classified", 0) + signals.fetch("s0_abstained", 0)
      return {} unless attempted.positive?
      {s0_coverage: signals.fetch("s0_classified", 0).fdiv(attempted),
       external_rate: signals.fetch("external_classification", 0).fdiv(attempted)}
    end
  end
end
