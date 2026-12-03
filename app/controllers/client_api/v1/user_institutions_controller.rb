module ClientApi
  module V1
    # Native/mobile parity for Finance::UserInstitutionsController (accounts-redesign §18) — same JSON
    # contract, so a client written against one works against the other. Personal institutions are
    # account-scoped and server-synced (packages/shared-types/schema/settings-registry.json), unlike
    # the global registry, which every client already has offline (institutions.ts).
    class UserInstitutionsController < BaseController
      include ClientAccountClassification

      before_action :authenticate_client!
      before_action :load_institution, only: [:update, :destroy, :merge]
      around_action(only: [:update, :destroy, :merge]) { |_controller, action| guard_classification(@institution, &action) }
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def index
        render_collection(:institutions, current_user.finance_user_institutions.order(:name).map { |i| institution_json(i) })
      end

      def create
        institution = create_classification(current_user.finance_user_institutions, institution_params)
        render json: institution_json(institution), status: :created
      rescue ActiveRecord::RecordInvalid => error
        render json: {errors: error.record.errors.full_messages}, status: :unprocessable_entity
      rescue ActiveRecord::RecordNotUnique
        render json: {error: "changed"}, status: :conflict
      end

      def update
        if @institution.update(institution_params)
          render json: institution_json(@institution)
        else
          render json: {errors: @institution.errors.full_messages}, status: :unprocessable_entity
        end
      end

      def merge
        other = current_user.finance_user_institutions.find(params[:target_id])
        @institution.merge_into!(other)
        render json: institution_json(other)
      rescue ActiveRecord::RecordNotFound
        render json: {error: "target_not_found"}, status: :unprocessable_entity
      end

      def destroy
        @institution.bank_accounts.update_all(user_institution_id: nil)
        @institution.destroy!
        head :no_content
      end

      private

      def load_institution
        @institution = current_user.finance_user_institutions.find(params[:id])
      end

      def institution_params
        params.permit(:name, :country, :institution_type)
      end

      def institution_json(institution)
        {revision: classification_revision(institution), id: institution.id, name: institution.name, country: institution.country, institution_type: institution.institution_type,
         account_count: institution.bank_accounts.size}
      end
    end
  end
end
