module ClientApi
  module V1
    # Native/mobile institution search (spec §4) — same ranking as the website's
    # Finance::InstitutionsController, for clients that do not carry the institutions.json seed
    # locally (clients/universal reads it directly offline; see packages/finance-core/src/institutions.ts).
    class InstitutionsController < BaseController
      before_action :authenticate_client!

      def search
        results = Finance::InstitutionSearch.new(user: current_user, locale: I18n.locale).call(params[:q].to_s)
        render json: {results: results.map { |r| r.to_h }}
      end
    end
  end
end
