module Admin
  # Support Admin › Command Intelligence: how the Billie Command Engine is used and performing.
  # Administrators only (Admin::BaseController: 404 for everyone else). Shows metadata and aggregates;
  # never the text people typed (that is not retained by default, and when it is, it stays out of this
  # page). Each view is written to the Rails log as an access audit line.
  class CommandIntelligenceController < BaseController
    WINDOWS = {"1" => 1, "7" => 7, "30" => 30, "90" => 90}.freeze

    def index
      @days = WINDOWS.fetch(params[:days].to_s, 30)
      @user_filter = params[:user_id].to_s.match?(/\A\d{1,12}\z/) ? params[:user_id].to_i : nil
      @metrics = BillieCommand::Observability::Metrics.new(from: @days.days.ago, user_id: @user_filter)
      @summary = @metrics.summary
      @registry = BillieCommand::Registry.manifest
      Rails.logger.info("[admin_audit] command_intelligence viewed by user #{current_user.id} days=#{@days} user_filter=#{@user_filter.inspect}")
    end
  end
end
