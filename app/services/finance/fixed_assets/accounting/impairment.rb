require "bigdecimal"

module Finance
  module FixedAssets
    module Accounting
      # Impairment indicator for display only. Nothing is recorded or posted automatically: an impairment is
      # recognised only by a person's explicit decision elsewhere.
      module Impairment
        module_function

        # indicated: true when recoverable_amount < carrying_amount; loss = carrying − recoverable then, else nil.
        # A missing input gives indicated: false, loss: nil, known: false.
        def evaluate(carrying_amount:, recoverable_amount:)
          carrying = Disposal.amount(carrying_amount)
          recoverable = Disposal.amount(recoverable_amount)
          return {indicated: false, loss: nil, known: false, posted: false} if carrying.nil? || recoverable.nil?
          indicated = recoverable < carrying
          {indicated: indicated, loss: indicated ? carrying - recoverable : nil, known: true, posted: false}
        end
      end
    end
  end
end
