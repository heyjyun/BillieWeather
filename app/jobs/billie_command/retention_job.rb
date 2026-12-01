module BillieCommand
  # Daily command-record retention (BillieCommand::Observability::Retention).
  class RetentionJob < ApplicationJob
    queue_as :default

    def perform = Observability::Retention.call
  end
end
