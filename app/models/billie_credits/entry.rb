module BillieCredits
  # An immutable ledger line. Corrections are new lines (release, reverse_charge, revoke) that point
  # back through reverses_entry_id or the reservation, never edits of an existing line.
  class Entry < ActiveRecord::Base
    self.table_name = "billie_credit_entries"

    KINDS = %w[issue reserve release settle reverse_charge revoke expire].freeze
    # How each kind moves units between a grant's buckets (reconciliation replays exactly this).
    DELTAS = {
      "issue" => {available_units: 1},
      "reserve" => {available_units: -1, reserved_units: 1},
      "release" => {available_units: 1, reserved_units: -1},
      "settle" => {reserved_units: -1, consumed_units: 1},
      "reverse_charge" => {consumed_units: -1, available_units: 1},
      "revoke" => {available_units: -1, revoked_units: 1},
      "expire" => {available_units: -1, expired_units: 1}
    }.freeze

    belongs_to :wallet, class_name: "BillieCredits::Wallet", inverse_of: :entries
    belongs_to :operation, class_name: "BillieCredits::Operation", inverse_of: :entries
    belongs_to :grant, class_name: "BillieCredits::Grant", inverse_of: :entries
    belongs_to :reservation, class_name: "BillieCredits::Reservation", optional: true
    belongs_to :reverses_entry, class_name: "BillieCredits::Entry", optional: true

    validates :kind, inclusion: {in: KINDS}
    validates :units, numericality: {only_integer: true, greater_than: 0}

    before_destroy { raise ActiveRecord::ReadOnlyRecord, "credit ledger entries are immutable" }

    def readonly? = persisted? || super
  end
end
