module DemoStudio
  # A fingerprint of one account's financial records (row count and latest change per table). The
  # generator takes it for the operator before and after writing a workspace: equal fingerprints show the
  # operator's own records were not touched. Other accounts are covered by the scoped write paths and by
  # test/services/demo_studio (which fingerprints every non-workspace account in the test database).
  module Isolation
    TABLES = %w[Finance::Transaction Finance::BankAccount Finance::Statement Finance::Receipt Finance::Budget Finance::RecurringRule
      Finance::ReceivableInvoice Finance::ReceivablePayment Finance::ReceivableCustomer Finance::FixedAsset Finance::AuditEvent].freeze

    module_function

    def fingerprint(user, except: nil)
      TABLES.to_h do |name|
        model = name.constantize
        scope = user ? model.where(user_id: user.id) : model.where.not(user_id: except)
        column = model.column_names.include?("updated_at") ? :updated_at : :created_at
        [name, [scope.count, scope.maximum(column)&.utc&.iso8601(6)]]
      end
    end
  end
end
