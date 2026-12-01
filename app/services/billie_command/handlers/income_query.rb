module BillieCommand
  module Handlers
    class IncomeQuery < AmountQuery
      def self.sign = 1
      def self.metric = "income"
    end
  end
end
