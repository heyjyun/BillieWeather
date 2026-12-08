# Financial materialization engine (Finance::Materialization, docs/campaigns/task-01/ARCHITECTURE.md).
#
# db/schema.rb cannot carry the change-signal triggers (lib/billie_finance_signal.rb), so a database loaded
# from the schema would lack them. In the test environment they are installed right after every schema load
# (db:schema:load, db:test:prepare, parallel test databases), so tests always run with the signal. Other
# environments install them with `rake finance:materialization:install`; until then the engine reports the
# signal as missing and every reader computes live.
require Rails.root.join("lib/billie_finance_signal").to_s

module BillieFinanceSignalSchemaLoad
  def load_schema(db_config, *arguments)
    result = super
    if db_config.env_name == "test" || ENV["BILLIE_FINANCE_SIGNAL_ON_SCHEMA_LOAD"] == "1"
      migration_connection_pool.with_connection do |connection|
        BillieFinanceSignal.install!(connection) if connection.table_exists?(BillieFinanceSignal::LOG)
      end
    end
    result
  end
end

ActiveSupport.on_load(:active_record) do
  ActiveRecord::Tasks::DatabaseTasks.singleton_class.prepend(BillieFinanceSignalSchemaLoad)
end
