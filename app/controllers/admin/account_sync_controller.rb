module Admin
  class AccountSyncController < BaseController
    before_action :set_environment
    rescue_from OfficialAccountSync::Refused, with: :refused
    rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }
    rescue_from ActiveRecord::SerializationFailure, ActiveRecord::Deadlocked, with: -> { refused("Concurrent changes detected. Review the destination again.") }
    rescue_from ActiveRecord::RecordNotUnique, ActiveRecord::InvalidForeignKey, ActiveRecord::RecordInvalid, with: -> { refused("The destination has conflicting records. No changes were applied.") }

    def show
      @recent = OfficialAccountSyncRun.order(created_at: :desc).limit(50)
    end

    def export
      blob = workflow.export(params.require(:account), params.fetch(:groups, []))
      send_data blob, type: "application/octet-stream", filename: "billieweather-official-transfer.bwsync"
    end

    def preview
      file = params[:archive]
      raise OfficialAccountSync::Refused, "Choose an encrypted transfer archive." unless file.respond_to?(:read)
      blob = file.read(OfficialAccountSync::Archive::MAX_BYTES + 1)
      run = workflow.preview(blob, params[:mode])
      redirect_to run_admin_account_sync_path(run), status: :see_other
    end

    def inspect_run
      @run = OfficialAccountSyncRun.find(params[:id])
      if @run.status == "preview"
        details = @run.contents.fetch("details")
        @page = [params[:page].to_i, 1].max
        @pages = (details.length / 50.0).ceil
        @details = details.slice((@page - 1) * 50, 50) || []
      end
    end

    def apply
      redirect_to run_admin_account_sync_path(workflow.apply(params[:id])), status: :see_other
    end

    def rollback
      redirect_to run_admin_account_sync_path(workflow.rollback(params[:id])), status: :see_other
    end

    private

    def workflow = OfficialAccountSync::Workflow.new(current_user)

    def set_environment
      @environment = OfficialAccountSync::Archive.environment
      @peer = OfficialAccountSync::Archive.peer(@environment)
    end

    def refused(error)
      message = error.is_a?(OfficialAccountSync::Refused) ? error.message : error.to_s
      render plain: message, status: :unprocessable_entity
    end
  end
end
