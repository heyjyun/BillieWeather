module ClientApi
  module V1
    class RecurringMatchesController < BaseController
      before_action :authenticate_client!
      rate_limit to: 40, within: 1.minute, by: -> { request.remote_ip }, with: -> { head :too_many_requests }
      rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }
      rescue_from ArgumentError, TypeError, with: -> { head :unprocessable_entity }

      def show
        matcher = Finance::RecurringMatcher.new(current_user)
        suggestions = matcher.suggestions(repair_stale: false).map do |s|
          {rule: s.rule_id, name: s.rule_name, on: s.date, primary: s.transaction_id, companions: s.partial_with_ids,
           description: s.transaction_label, amount: s.combined_amount || s.transaction_amount, currency: s.currency}
        end
        groups = Finance::RecurringMatchMember.where(user_id: current_user.id).order(:transaction_id).group_by(&:primary_transaction_id)
        linked = current_user.finance_transactions.live.where(id: groups.keys).preload(:recurring_rule).order(:id).filter_map do |row|
          next unless row.recurring_rule && row.recurring_on
          {rule: row.recurring_rule_id, name: row.recurring_rule.name, on: row.recurring_on.iso8601, primary: row.id,
           companions: groups.fetch(row.id).map(&:transaction_id) - [row.id], description: row.description, revision: row.updated_at.utc.iso8601(6)}
        end
        render json: {suggestions: suggestions, linked: linked}
      end

      def create
        rule = current_user.finance_recurring_rules.find(params[:rule])
        on = Date.iso8601(params[:on].to_s)
        primary = Integer(params[:primary].to_s, 10)
        other = params[:companions]
        return head :unprocessable_entity unless other.is_a?(Array) && other.size < Finance::RecurringMatcher::COMBINATION_SIZE
        companions = other.map { |id| Integer(id.to_s, 10) }
        return head :unprocessable_entity unless ([primary] + companions).uniq.size == companions.size + 1
        matcher = Finance::RecurringMatcher.new(current_user)
        applied = rule.with_lock do
          case params[:decision]
          when "confirm", "reject"
            matcher.review!(rule, on, primary, companions, reject: params[:decision] == "reject")
          when "unlink"
            row = current_user.finance_transactions.live.lock.find_by(id: primary, recurring_rule_id: rule.id, recurring_on: on)
            members = Finance::RecurringMatchMember.where(user_id: current_user.id, primary_transaction_id: primary).pluck(:transaction_id)
            next false unless row && row.updated_at.utc.iso8601(6) == params[:revision] && members.sort == ([primary] + companions).sort
            matcher.unlink!(row, source: "user_correction")
            true
          else false
          end
        end
        return head :conflict unless applied
        show
      end
    end
  end
end
