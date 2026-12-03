module Ai
  # Request-scoped AI context. `purpose` names the product surface making the AI calls in this request, so
  # Ai::Policy can apply that surface's own consent (today only :ask_billie, see Finance::AskBilliePermission).
  # Rails resets it after every request and job; set it only with Ai::Current.set(purpose: ...) { ... }.
  class Current < ActiveSupport::CurrentAttributes
    attribute :purpose, :evaluation_budget
  end
end
