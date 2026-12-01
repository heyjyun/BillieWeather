module BillieCommand
  module Handlers
    class SpendingQuery < AmountQuery
      def self.sign = -1
      def self.metric = "spending"
    end
  end
end
