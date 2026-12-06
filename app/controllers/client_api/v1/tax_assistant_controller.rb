module ClientApi
  module V1
    # Billie in the Tax Department for the apps (Tax::Assistant; same contract as the website's JSON):
    #   POST tax/assistant              {text, year, subject, locale, ai_consent, revision}
    #     → {"kind": "answer" | "proposal" | "clarification", "answer", "proposal", "question", "message", "revision"}
    #   POST tax/assistant/:id/confirm  {revision, items: [{ref, value, selected}]} → {"kind": "applied", "summary", "revision"}
    # Answers never write. A proposal is pending until confirmed; edited values are re-validated on the server.
    # AI is used only when ai_consent is true for this request (and the account's BillieWeather AI allows it).
    class TaxAssistantController < BaseController
      before_action :authenticate_client!
      around_action :use_locale
      rate_limit to: 20, within: 1.minute, by: -> { current_user.id }, only: :create, with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def create
        result = assistant.ask(params[:text], ai_consent: ActiveModel::Type::Boolean.new.cast(params[:ai_consent]) == true, expected_revision: params[:revision].presence)
        render json: result.to_h.merge("revision" => assistant.workspace.revision)
      rescue Tax::WorkspaceStore::Conflict
        render json: {error: "conflict"}, status: :conflict
      end

      def confirm
        edits = Array(params[:items]).first(50).each_with_object({}) do |item, map|
          item = item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item.to_h
          next if item["ref"].to_s.empty?
          map[item["ref"].to_s] = {"selected" => item["selected"] != false && item["selected"].to_s != "false"}.tap { |edit| edit["value"] = item["value"] if item.key?("value") }
        end
        proposal = assistant.confirm(params[:id], edits: edits, expected_revision: params[:revision].presence)
        action = Tax::Proposals.action(proposal).tr(".", "_")
        render json: {"kind" => "applied", "summary" => I18n.t("billie.tax.assistant.applied.#{action}", count: Array(proposal["accepted"]).size), "revision" => Tax::WorkspaceStore.new(current_user).load.revision}
      rescue Tax::WorkspaceStore::Conflict
        render json: {error: "conflict"}, status: :conflict
      rescue ActiveRecord::RecordNotFound
        render json: {error: "not_found"}, status: :not_found
      rescue Tax::Profile::InvalidValue, Tax::Profile::ConfirmationRequired, ArgumentError
        render json: {error: "invalid"}, status: :unprocessable_entity
      end

      private

      def store = @store ||= Tax::WorkspaceStore.new(current_user)

      def today = Time.find_zone(current_user.time_zone.presence || "UTC")&.today || Date.current

      def assistant
        @assistant ||= begin
          workspace = store.load
          subject = workspace.subject(params[:subject].to_s) || workspace.active_subject
          year = Integer(params[:year].to_s, exception: false)
          year = today.year unless year && ((today.year - 4)..(today.year + 1)).cover?(year)
          Tax::Assistant.new(user: current_user, store: store, subject_id: subject["id"], tax_year: year, today: today)
        end
      end

      def use_locale(&)
        requested = params[:locale].to_s
        available = I18n.available_locales.map(&:to_s)
        locale = if available.include?(requested)
          requested
        else
          (available.include?(current_user.locale.to_s) ? current_user.locale : I18n.default_locale)
        end
        I18n.with_locale(locale, &)
      end
    end
  end
end
