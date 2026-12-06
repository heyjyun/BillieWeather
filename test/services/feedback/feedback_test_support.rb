# Shared helpers for the Universal Feedback System tests (synthetic data only, no model or provider calls).
module FeedbackTestSupport
  def founding_member!(user)
    Community::Honor.grant!(user: user, kind: "founding_member", by: nil)
  end

  def answer_for(user, question: "How much did I spend on groceries?", answer: "You spent a synthetic amount.")
    Finance::AssistantMessage.create!(user: user, role: "user", content: question, page: "dashboard")
    Finance::AssistantMessage.create!(user: user, role: "assistant", content: answer, page: "dashboard", provider: "mocked-provider")
  end

  def preview_digest(user, message)
    Feedback::Diagnostics.digest(Feedback::Subject.resolve(user, surface: "ask_billie", ref: message.id.to_s).diagnostics)
  end
end
