module BillieCommand
  module SystemOne
    # Layer 4 — one person's own aliases and defaults (BillieCommand::Preference), strictly scoped to that person.
    # Only CONFIRMED preferences are trusted (used to fill a command); SUGGESTED ones are only offered (shown
    # first among choices, marked as a suggestion). Nothing here ever reads another person's preferences.
    class Personalization
      def initialize(user)
        @user = user
      end

      def confirmed = @confirmed ||= Preference.where(user_id: @user.id).confirmed.to_a
      def suggested = @suggested ||= Preference.where(user_id: @user.id, status: "suggested").to_a

      # {"小蓝卡" => 12} for accounts the person still has (an alias to a closed account is ignored).
      def account_aliases
        aliases = confirmed.select { |preference| preference.kind == "account_alias" }
        return {} if aliases.empty?

        ids = @user.finance_bank_accounts.pluck(:id).map(&:to_s)
        aliases.select { |preference| ids.include?(preference.value) }.to_h { |preference| [preference.key, preference.value.to_i] }
      end

      def category_aliases = confirmed.select { |p| p.kind == "category_alias" }.to_h { |p| [p.key, p.value] }
      def merchant_category(merchant) = confirmed.find { |p| p.kind == "merchant_category" && p.key == Preference.normalize_key(merchant) }&.value
      def default_account(kind) = confirmed.find { |p| p.kind == "default_account" && p.key == kind }&.value
      def suggested_account(kind) = suggested.find { |p| p.kind == "default_account" && p.key == kind }&.value
      def default_currency = confirmed.find { |p| p.kind == "default_currency" }&.value

      # Records a suggestion (never a confirmed preference) from something the person did, e.g. picking the same
      # account for an expense. Confirming happens only by an explicit action of the person.
      def suggest!(kind, key, value)
        record = Preference.find_or_initialize_by(user_id: @user.id, kind: kind, key: Preference.normalize_key(key))
        return record if record.persisted? && record.status == "confirmed"
        record.assign_attributes(value: value.to_s.first(120), status: "suggested", provenance: "inferred")
        record.uses += 1
        record.last_used_at = Time.current
        record.save!
        record
      end

      def touch_used!(kind, key)
        Preference.where(user_id: @user.id, kind: kind, key: key).update_all(["uses = uses + 1, last_used_at = ?", Time.current])
      end
    end
  end
end
