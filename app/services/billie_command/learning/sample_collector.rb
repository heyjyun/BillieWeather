module BillieCommand
  module Learning
    # Records learning samples (Phase 7.2). Raw command text is never stored: a sample is only the sanitized
    # template (Sanitizer) plus a label of what the command meant, and only while the text is in memory during
    # the request. Signals and what they are worth:
    #   confirmed          the person confirmed the preview and the change was committed (not proof of meaning —
    #                      a later undo removes the sample)
    #   correction         the person answered a clarification (the answer is ground truth for that field)
    #   system2_candidate  a System 2 interpretation — a candidate label only, never ground truth
    #   deterministic      a System 1 rule's own match (used for coverage statistics, not to learn new rules)
    # Personal samples belong to the person and expire after Policy::SAMPLE_DAYS. A global copy (no person link)
    # is kept only for sources Policy allows (synthetic/human-reviewed; confirmed/corrections only when
    # cross-user learning is authorized).
    module SampleCollector
      OUTCOMES = {confirmed: "confirmed", correction: "correction", system2: "system2_candidate", deterministic: "deterministic"}.freeze

      module_function

      # request: CommandRequest; text: the normalized input (in memory); plan: the validated plan (Protocol shape);
      # outcome: one of OUTCOMES keys. Returns the samples created (never raises into the command path).
      def record(request:, text:, plan:, outcome:)
        source = OUTCOMES.fetch(outcome.to_sym)
        step = plan.is_a?(Hash) ? Array(plan["steps"]).first : nil
        return [] unless step && Registry.known?(step["intent"]) && text.present?
        user = request.user
        names = user.finance_bank_accounts.flat_map { |a| [a.display_name, a.custom_name, a.name, a.bank_name] }.compact +
          Preference.where(user_id: user.id, kind: "account_alias").pluck(:key)
        sanitized = Sanitizer.new(account_names: names).call(text)
        return [] unless sanitized
        label = {"intent" => step["intent"], "parameters" => step["parameters"].to_h.keys.sort, "route" => request.route}
        attrs = {source: source, locale: request.locale, intent: step["intent"], template: sanitized.template, template_digest: sanitized.digest,
                 slots: sanitized.slots, label: label, negative: false}
        samples = [Sample.create!(attrs.merge(scope: "personal", user_id: user.id, expires_at: Policy::SAMPLE_DAYS.days.from_now))]
        if Policy.global?(source) && !Sample.where(scope: "global", template_digest: sanitized.digest, intent: step["intent"]).exists?
          samples << Sample.create!(attrs.merge(scope: "global", user_id: nil, expires_at: Policy::SAMPLE_DAYS.days.from_now))
        end
        samples
      rescue => error
        Rails.logger.warn("[billie_command] sample not recorded: #{error.class}")
        []
      end

      # The sanitized form of a command, computed while its text is in memory (interpret) and stashed on the
      # execution, so a later confirmation or clarification (separate requests, no text) can still be learned from.
      def sanitize(user, text)
        names = user.finance_bank_accounts.flat_map { |a| [a.display_name, a.custom_name, a.name, a.bank_name] }.compact +
          Preference.where(user_id: user.id, kind: "account_alias").pluck(:key)
        sanitized = Sanitizer.new(account_names: names).call(text.to_s)
        sanitized && {"template" => sanitized.template, "digest" => sanitized.digest, "slots" => sanitized.slots}
      rescue => error
        Rails.logger.warn("[billie_command] sanitize failed: #{error.class}")
        nil
      end

      # Records a personal sample from a stashed sanitized form (see #sanitize). Linked to the execution so an
      # undo can withdraw it.
      #
      # feedback (personal only, never copied to the global pool): what the person changed in an editable preview —
      # field NAMES, entity kinds and the intent kind, never values, balances, names or account identifiers. A
      # cancelled preview is not a negative label (its reason is unknown); it stays as the request's
      # confirmation_outcome only.
      def record_stashed(request:, execution:, outcome:, feedback: nil)
        stash = execution.plan.is_a?(Hash) ? execution.plan["learning"] : nil
        step = Array(execution.plan["steps"]).find { |s| Registry.fetch(s["intent"])&.mutation? } || Array(execution.plan["steps"]).first
        return [] unless stash.is_a?(Hash) && step && Registry.known?(step["intent"])
        source = OUTCOMES.fetch(outcome.to_sym)
        label = {"intent" => step["intent"], "parameters" => step["parameters"].to_h.keys.sort, "route" => request.route, "execution_id" => execution.id}
        label["feedback"] = feedback.slice("edited_fields", "deselected", "intent_kind") if feedback.is_a?(Hash)
        attrs = {source: source, locale: request.locale, intent: step["intent"], template: stash["template"], template_digest: stash["digest"],
                 slots: stash["slots"], label: label, negative: false}
        samples = [Sample.create!(attrs.merge(scope: "personal", user_id: request.user_id, expires_at: Policy::SAMPLE_DAYS.days.from_now))]
        if feedback.nil? && Policy.global?(source) && !Sample.where(scope: "global", template_digest: stash["digest"], intent: step["intent"]).exists?
          samples << Sample.create!(attrs.merge(scope: "global", user_id: nil, expires_at: Policy::SAMPLE_DAYS.days.from_now))
        end
        samples
      rescue => error
        Rails.logger.warn("[billie_command] sample not recorded: #{error.class}")
        []
      end

      # An undone execution's confirmation samples are withdrawn.
      def forget_execution(user_id, execution_id)
        Sample.where(user_id: user_id, source: "confirmed").where("label->>'execution_id' = ?", execution_id.to_s).delete_all
      end

      # An undone command was not what the person wanted: its samples stop counting as confirmations.
      def forget_undone(request, text)
        sanitized = Sanitizer.new.call(text.to_s)
        return 0 unless sanitized
        Sample.where(user_id: request.user_id, template_digest: sanitized.digest, source: "confirmed").delete_all
      end

      # Synthetic, developer-authored examples from the corpus TRAIN split (never heldout) into the global pool.
      def seed_synthetic!(version: Evals::Corpus::CURRENT)
        sanitizer = Sanitizer.new
        Evals::Corpus.load(version: version, split: "train").sum do |kase|
          sanitized = sanitizer.call(kase.text)
          next 0 unless sanitized
          intent = kase.expect["intent"].presence || "none"
          negative = kase.expect["status"] != "plan"
          next 0 if intent == "none" && !negative
          next 0 if Sample.where(scope: "global", source: "synthetic", template_digest: sanitized.digest).exists?
          Sample.create!(scope: "global", source: "synthetic", locale: kase.locale, intent: negative ? (kase.expect["intent"].presence || "none") : intent,
            template: sanitized.template, template_digest: sanitized.digest, slots: sanitized.slots, negative: negative,
            label: {"intent" => kase.expect["intent"], "status" => kase.expect["status"], "family" => kase.family, "corpus" => version})
          1
        end
      end
    end
  end
end
