module BillieCredits
  # Every refusal the credit services raise. `code` is the stable, language-independent error id the
  # JSON APIs return (docs/architecture/billie-credits-api.md).
  module Errors
    class Base < StandardError
      def code = self.class.name.demodulize.underscore
    end

    class Disabled < Base; end              # feature flag off
    class Invalid < Base; end               # malformed request
    class Conflict < Base; end              # idempotency key reused for a different request
    class Forbidden < Base; end             # caller may not do this (non-developer reviewer, bypass attempt)
    class Ineligible < Base; end            # no active Founding Member grant (contribution rewards only)
    class InsufficientCredits < Base; end
    class ReservationClosed < Base; end
    class ReservationExpired < Base; end
    class InvalidTransition < Base; end     # reward claim is not in a state that allows this
    class PolicyMismatch < Base; end        # quote was made under another reward policy version
    class RateLimited < Base; end
    class CapReached < Base; end
    class Duplicate < Base; end
  end
end
