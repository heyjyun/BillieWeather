require "test_helper"
require_relative "feedback_test_support"

class Feedback::SanitizerTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic Platinum Card", bank_name: "Synthbank")
  end

  def report(**attrs)
    Feedback::Report.new(user: @user, surface: "ask_billie", subject_type: "assistant_message", subject_ref: "1", kind: "issue", **attrs)
  end

  test "corrections that point at the owner's records are personal; patterns are generalizable" do
    assert_equal "personal", Feedback::Sanitizer.scope_for(report(failure_type: "entity", expected_behavior: "Use the card"))
    assert_equal "personal", Feedback::Sanitizer.scope_for(report(failure_type: "classification", corrections: {"category" => "category:4"}))
    assert_equal "generalizable", Feedback::Sanitizer.scope_for(report(failure_type: "financial_reasoning", expected_behavior: "A credit limit is not an account balance."))
  end

  test "sanitizing replaces identifiers and the privacy check rejects what is left" do
    text, outcome = Feedback::Sanitizer.generalize(report(failure_type: "financial_reasoning",
      expected_behavior: "My Synthetic Platinum Card at Synthbank has a limit of $5,000 on 2026-11-02; mail me at a@b.example"))
    assert_equal "accepted", outcome
    refute_match(/\d|Synthbank|Platinum|@/, text)
    assert_includes text, "<name>"
    _, rejected = Feedback::Sanitizer.generalize(report(failure_type: "context", expected_behavior: "Ask Jane Mary Ann Smith Doe about it"))
    assert_equal "residual_identifier", rejected
  end
end
