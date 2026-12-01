module DemoStudio
  # Every Demo Data Studio page and operation. Checked on the server for every request: anyone who is not
  # the one authorized account (DemoStudio::Access) gets 404, signed in or not, administrator or not.
  class BaseController < ApplicationController
    layout "billie"
    before_action :require_operator
    after_action { response.headers["Cache-Control"] = "no-store, private" }

    private

    def require_operator
      not_found unless user_signed_in? && Access.authorized?(current_user)
    end

    def not_found
      head :not_found
    end

    def workspace
      @workspace ||= Workspace.owned_by(current_user).find(params[:id])
    end

    rescue_from ActiveRecord::RecordNotFound, with: :not_found
  end
end
