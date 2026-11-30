module Finance
  class LearningScope < ActiveRecord::Base
    self.table_name = "finance_learning_scopes"
    belongs_to :learning_queue, class_name: "Finance::LearningQueue", optional: true
    has_many :runs, class_name: "Finance::LearningRun"
    has_many :events, class_name: "Finance::LearningEvent"

    def self.server_time
      connection.select_value("SELECT clock_timestamp()").to_time.utc
    end

    def self.for_user(user)
      queue = LearningQueue.find_by(user_id: user.id) || LearningQueue.create_or_find_by!(user_id: user.id) { |q| q.due_at = server_time }
      find_by(learning_queue_id: queue.id) || create_or_find_by!(learning_queue_id: queue.id) { |s| s.scope_key = "tenant/#{user.id}" }
    end

    def self.global
      find_by(scope_key: "global") || create_or_find_by!(scope_key: "global")
    end

    def global? = scope_key == "global"

    def record!(kind, quantity: 1)
      return if quantity.zero?
      with_lock do
        if evidence_cursor.zero? && last_successful_learning_at.nil?
          update!(next_cloud_learning_due_at: self.class.server_time + learning_interval_seconds)
        end
        increment!(:evidence_cursor)
        events.create!(cursor: evidence_cursor, kind: kind, quantity: quantity)
      end
    end
  end
end
