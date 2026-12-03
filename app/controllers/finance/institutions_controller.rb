module Finance
  # Institution search for the Quick Add Account picker (spec §4): global registry + the person's own
  # personal institutions + their recently used ones, ranked by Finance::InstitutionSearch. Read-only
  # except for #create_custom, which creates-or-reuses a personal institution by typed name.
  class InstitutionsController < BaseController
    def search
      results = InstitutionSearch.new(user: current_user, locale: I18n.locale).call(params[:q].to_s)
      render json: {results: results.map { |r| r.to_h }}
    end

    def create_custom
      institution = InstitutionSearch.resolve_custom!(user: current_user, name: params[:name],
        institution_type: params[:institution_type], country: params[:country])
      if institution
        render json: {id: "user:#{institution.id}", name: institution.name}
      else
        render json: {error: "name_required"}, status: :unprocessable_entity
      end
    end
  end
end
