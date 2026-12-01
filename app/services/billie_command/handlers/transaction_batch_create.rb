module BillieCommand
  module Handlers
    class TransactionBatchCreate < TransactionCreate
      def prepare(step, lock: false)
        drafts, clarifications = drafts_for(step.params["items"], step.params)
        return Outcome.new(clarifications: clarifications) if clarifications.any?
        cards = drafts.map { |draft| expense_card(draft) }
        Outcome.new(card: batch_card(cards), operations: drafts.map { |draft| operation(draft) }, data: {drafts: drafts.map { |draft| serialize(draft) }})
      end
    end
  end
end
