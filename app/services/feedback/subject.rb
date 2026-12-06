module Feedback
  # Resolves the AI response a report is about, for its owner only (RecordNotFound for anyone else), and
  # builds two things from server-side rows, never from client input:
  #   context      short excerpts of the person's own request and Billie's response, shown back to the owner in
  #                the question form only; never stored and never part of diagnostics.
  #   diagnostics  the minimized operational snapshot (Feedback::Diagnostics vocabulary) stored with consent.
  class Subject
    EXCERPT = 160
    attr_reader :surface, :ref, :context, :diagnostics

    def self.resolve(user, surface:, ref:)
      raise ActiveRecord::RecordNotFound unless Report::SURFACES.include?(surface.to_s) && ref.to_s.match?(/\A[0-9a-f-]{1,64}\z/i)
      new(user, surface.to_s, ref.to_s).tap(&:load!)
    end

    def initialize(user, surface, ref)
      @user, @surface, @ref = user, surface, ref
    end

    def subject_type = Report::SUBJECTS.fetch(surface)

    # A pending clarification belongs to the person's ordinary task. It can be reported but never rewarded.
    def mandatory_clarification? = @mandatory_clarification == true

    def load!
      case surface
      when "ask_billie" then load_message
      when "command" then load_command
      when "insight" then load_insight
      end
      @diagnostics = Diagnostics.minimize(@diagnostics)
      self
    end

    private

    def load_message
      raise ActiveRecord::RecordNotFound unless ref.match?(/\A[1-9]\d{0,18}\z/)
      message = Finance::AssistantMessage.where(user_id: @user.id, role: "assistant").find(ref)
      question = Finance::AssistantMessage.where(user_id: @user.id, role: "user").where("id < ?", message.id).order(id: :desc).first
      @context = {request: excerpt(question&.content), response: excerpt(message.content), intent: nil, alternatives: [], plan: []}
      @diagnostics = {response_id: message.id.to_s, request_id: question&.id&.to_s, tier: tier(Ai::Tasks::CONVERSATION),
                      api_interface: "ask-billie/1", model_id: message.provider, financial_context: message.financial_context,
                      page: message.page, artifact: message.response_artifact.is_a?(Hash) ? message.response_artifact["version"] : nil}
    end

    def load_command
      row = BillieCommand::CommandRequest.where(user_id: @user.id).find_by!(request_id: ref)
      safe = BillieCommand::FeedbackDiagnostics.preview(@user, ref)
      execution = row.executions.order(created_at: :desc).first
      steps = Array(execution&.plan&.dig("steps") || execution&.plan&.dig("commands")).filter_map { |step| step.is_a?(Hash) ? BillieCommand::Registry.fetch(step["command"] || step["intent"] || step["id"])&.id : nil }
      tools = Array(row.intents).filter_map { |id| BillieCommand::Registry.fetch(id.is_a?(Hash) ? id["id"] : id)&.id }.uniq.first(8)
      @mandatory_clarification = !BillieCommand::ContributionQuestions.reward_quote_available?(safe)
      @suspected = BillieCommand::ContributionQuestions.infer(safe)
      @context = {request: excerpt(row.normalized_input), response: nil, intent: safe[:intent], alternatives: tools - [safe[:intent]], plan: steps.first(8)}
      @diagnostics = safe.merge(response_id: execution&.id, tier: command_tier(row.route), api_interface: "billie-command/#{row.schema_version}",
        model_id: row.model, tool_selection: tools, plan: steps.first(8), plan_risk: execution&.risk,
        error: row.error_code.to_s.match?(/\A[a-z0-9_.]{1,48}\z/) ? row.error_code : nil, client: row.client)
    end

    def load_insight
      raise ActiveRecord::RecordNotFound unless ref.match?(/\A[1-9]\d{0,18}\z/)
      insight = Finance::Insight.where(user_id: @user.id).find(ref)
      meta = insight.generation_meta.is_a?(Hash) ? insight.generation_meta : {}
      @context = {request: nil, response: excerpt(Finance::InsightCardPresentation.title_for(insight)), intent: nil, alternatives: [], plan: []}
      @diagnostics = {response_id: insight.id.to_s, tier: meta["tier"] || tier(Ai::Tasks::INSIGHTS), api_interface: "ai-insight/2",
                      model_id: meta["model"], instruction_version: meta["prompt_version"] || meta["instruction_version"],
                      insight_kind: insight.kind, insight_category: insight.category, source: insight.source}
    end

    public

    def suspected_failure = @suspected || ((surface == "insight") ? "financial_reasoning" : "unhelpful")

    private

    def excerpt(text) = text.to_s.squish.truncate(EXCERPT).presence

    def tier(task)
      Ai::Router.respond_to?(:tier) ? Ai::Router.tier(task) : nil
    rescue
      nil
    end

    def command_tier(route)
      case route
      when "system1_client", "system1_server" then "S0"
      when "system2" then tier(Ai::Tasks::COMMAND)
      when "agent" then tier(Ai::Tasks::AGENT)
      end
    end
  end
end
