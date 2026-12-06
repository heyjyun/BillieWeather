module Feedback
  # Adaptive feedback questions (BAIE Answer & Earn, "Adaptive Question Generation"). Deterministic templates per
  # suspected failure type, filled from the original request, Billie's actual response, the structured plan and
  # the suspected failure. No model call. Prompts are locale keys with a few server-chosen values interpolated
  # (a command id, plan step ids); choice options are generated here from the owner's own book, and a submission
  # may only pick an option this generator produced for the same subject (Feedback::Submission re-runs it).
  module QuestionGenerator
    TYPES = Report::FAILURE_TYPES
    REASONING_PARTS = %w[figure period calculation comparison conclusion].freeze
    EXTRACTION_FIELDS = %w[merchant date amount currency category other].freeze
    ACTION_ISSUES = %w[wrong_action wrong_record should_not_act missing_action].freeze
    MAX_OPTIONS = 20

    module_function

    # subject: Feedback::Subject. failure_type: the person's choice, else the suspected failure.
    def for(user, subject, failure_type: nil)
      type = TYPES.include?(failure_type.to_s) ? failure_type.to_s : subject.suspected_failure
      ctx = subject.context
      {failure_type: type, suspected_failure: subject.suspected_failure, failure_types: TYPES.map { |t| {value: t, label: t("failure_types.#{t}")} },
       context: {request: ctx[:request], response: ctx[:response]}, questions: questions(user, type, ctx).map { |q| q.compact }}
    end

    # The option values a question offers, used to validate a submitted answer.
    def allowed_values(user, subject, failure_type)
      self.for(user, subject, failure_type: failure_type)[:questions].to_h { |q| [q[:id], q[:options]&.map { |o| o[:value] }] }
    end

    def questions(user, type, ctx)
      intent = label(ctx[:intent])
      plan = ctx[:plan].map { |id| label(id) }.join(", ").presence
      case type
      when "intent"
        [choice("intended_intent", intent ? t("questions.intent.choice_known", intent: intent) : t("questions.intent.choice"),
          ctx[:alternatives].map { |id| {value: id, label: label(id)} } + [other], field: "corrections.intent"),
          text("description", t("questions.intent.describe"), activity: "detailed_description")]
      when "entity"
        [choice("intended_entity", t("questions.entity.choice"), accounts(user) + [other], field: "corrections.entity"),
          text("expected_behavior", t("questions.entity.expected"), activity: "expected_behavior")]
      when "classification"
        [choice("correct_category", t("questions.classification.choice"), categories(user) + [other], field: "corrections.category"),
          text("description", t("questions.classification.why"), activity: "detailed_description")]
      when "context"
        [text("description", t("questions.context.missed"), activity: "detailed_description"),
          text("expected_behavior", t("questions.context.expected"), activity: "expected_behavior")]
      when "financial_reasoning"
        [choice("reasoning_part", t("questions.financial_reasoning.part"), REASONING_PARTS.map { |v| {value: v, label: t("options.reasoning.#{v}")} }, field: "answers.reasoning_part"),
          text("expected_behavior", t("questions.financial_reasoning.expected"), activity: "expected_behavior")]
      when "extraction"
        [choice("extraction_field", t("questions.extraction.field"), EXTRACTION_FIELDS.map { |v| {value: v, label: t("options.extraction.#{v}")} }, field: "answers.extraction_field"),
          text("expected_behavior", t("questions.extraction.correct_value"), activity: "expected_behavior")]
      when "suggested_action"
        [choice("action_issue", plan ? t("questions.suggested_action.issue_with_plan", plan: plan) : t("questions.suggested_action.issue"),
          ACTION_ISSUES.map { |v| {value: v, label: t("options.action.#{v}")} }, field: "answers.action_issue"),
          text("expected_behavior", t("questions.suggested_action.expected"), activity: "expected_behavior")]
      else
        [text("expected_behavior", t("questions.unhelpful.expected"), activity: "expected_behavior"),
          text("description", t("questions.unhelpful.describe"), activity: "detailed_description")]
      end
    end

    def choice(id, prompt, options, field:) = {id: id, type: "choice", prompt: prompt, options: options.first(MAX_OPTIONS + 1), field: field, optional: true}
    def text(id, prompt, activity:) = {id: id, type: "text", prompt: prompt, field: id, activity: activity, optional: true, max_length: Report::MAX_TEXT}
    def other = {value: "other", label: t("options.other")}

    def accounts(user)
      Finance::BankAccount.where(user_id: user.id).active.order(:name).limit(MAX_OPTIONS).pluck(:id, :name).map { |id, name| {value: "account:#{id}", label: name.to_s.truncate(60)} }
    end

    def categories(user)
      Finance::Category.where(user_id: user.id, hidden: false).order(:sort_order, :name).limit(MAX_OPTIONS).pluck(:id, :name).map { |id, name| {value: "category:#{id}", label: name.to_s} }
    end

    def label(command_id)
      command = command_id && BillieCommand::Registry.fetch(command_id)
      return nil unless command
      I18n.t("#{command.i18n_key}.title", default: command.description.to_s.truncate(60))
    end

    def t(key, **vars) = I18n.t("billie.feedback.#{key}", **vars)
  end
end
