module ClientAccountClassification
  extend ActiveSupport::Concern

  private

  def classification_revision(record)
    Digest::SHA256.hexdigest(record.attributes.to_json)
  end

  def render_collection(key, rows)
    digest = Digest::SHA256.hexdigest(rows.to_json)
    response.set_header("ETag", %("#{digest}"))
    if request.get_header("HTTP_IF_NONE_MATCH") == %("#{digest}")
      head :not_modified
    else
      render json: {key => rows}
    end
  end

  def create_classification(scope, attributes)
    return scope.create!(attributes) unless params.key?(:uuid)
    uuid = params[:uuid].to_s
    raise ActionController::BadRequest unless uuid.match?(/\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z/i)
    scope.find_by(uuid: uuid) || scope.create_or_find_by!(uuid: uuid) { |record| record.assign_attributes(attributes) }
  end

  # A device edits the version it reviewed. The same row lock also serializes writes from the Web.
  def guard_classification(record)
    return yield unless params.key?(:revision)
    record.class.transaction do
      ids = [record.id]
      target_id = params[:target_id].presence || params[:parent_id].presence
      ids << target_id if target_id
      records = record.class.where(user_id: current_user.id, id: ids).order(:id).lock.index_by(&:id)
      record.reload
      target = records[target_id.to_i] if target_id
      if params.key?(:target_revision) && (!target || classification_revision(target) != params[:target_revision])
        render json: {error: "changed"}, status: :conflict
      elsif params[:revision] != classification_revision(record)
        render json: {error: "changed"}, status: :conflict
      else
        yield
      end
    end
  end
end
