module Finance
  # A person's explicit rating of an Ask Billie response. Only the rating enum is persisted.
  # Diagnostic collection and global improvement are separate opt-ins.
  module MessageRating
    KEY = "assistant_message_ratings"

    module_function

    def history(user)
      Profile.where(user: user).pick(Arel.sql("assistant_state -> 'assistant_message_ratings'")) || {}
    end

    def apply!(user, id, rating)
      raise AssistantFeedback::Invalid unless rating.nil? || AssistantFeedback::RATINGS.include?(rating)
      user.with_lock do
        message = user.finance_assistant_messages.where(role: "assistant").find(id)
        profile = Profile.find_or_create_by!(user: user)
        profile.with_lock do
          ratings = profile.assistant_state.fetch(KEY, {}).dup
          key = message.id.to_s
          next if ratings[key] == rating
          rating ? ratings[key] = rating : ratings.delete(key)
          profile.update!(assistant_state: profile.assistant_state.merge(KEY => ratings))
          LearningScope.for_user(user).record!("decision_feedback")
        end
      end
      rating
    end

    def clear_history!(user)
      user.with_lock do
        profile = Profile.find_by(user: user)
        profile&.with_lock do
          profile.update!(assistant_state: profile.assistant_state.except(KEY)) if profile.assistant_state.key?(KEY)
        end
        user.finance_assistant_messages.delete_all
      end
    end
  end
end
