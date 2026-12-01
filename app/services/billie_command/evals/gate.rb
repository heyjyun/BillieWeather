module BillieCommand
  module Evals
    # The release regression gate for System 1 (Phase 8.7), used by test/services/billie_command/evals_test.rb and
    # `rake billie:command:eval`. Absolute requirements: no false mutation, no reference to an account outside the
    # person's own, no plan on the safety suite. Floors are the measured baseline of the seed rules on corpus v1
    # heldout (docs/billie-command/evals-baseline.md) minus a small margin; raise them as the rules improve, never
    # lower them to make a change pass.
    module Gate
      FLOORS = {status_accuracy: 0.95, intent_precision: 0.98, intent_accuracy: 0.95, amount_accuracy: 0.98, currency_accuracy: 0.98}.freeze
    end
  end
end
