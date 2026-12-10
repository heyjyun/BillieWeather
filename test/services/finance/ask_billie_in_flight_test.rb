require "test_helper"
require "support/billie_method_stub"

# One attempt per Ask Billie request id at a time (WS09): a double submit never asks the provider twice or stores the
# turn twice, and the retry replays the stored turn. The answer is MOCKED (the provider path is stubbed out).
class Finance::AskBillieInFlightTest < ActiveSupport::TestCase
  include BillieMethodStub

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    @original_cache = Rails.cache
    Rails.cache = ActiveSupport::Cache::MemoryStore.new
    @request_id = SecureRandom.uuid
    @calls = 0
  end

  teardown { Rails.cache = @original_cache }

  def assistant = Finance::AskBillieGlobal.new(@user)

  def ask(inside: nil, fail_with: nil)
    subject = assistant
    answer = ->(*_args, &_block) {
      @calls += 1
      inside&.call
      raise Ai::Error, fail_with if fail_with
      {answer: "MOCKED answer", provider: "mock", usage: {}}
    }
    stub_method(subject, :general, answer) { subject.ask(question: "What can you do?", request_id: @request_id) }
  end

  test "a second attempt with the same request id while the first is running is refused without a provider call" do
    nested = nil
    first = ask(inside: -> { nested = assert_raises(Ai::Error) { ask } })
    assert_equal :rate_limited, nested.code
    assert_equal 1, @calls, "the provider path ran once"
    assert_equal "MOCKED answer", first.answer
    assert_equal 2, Finance::AssistantMessage.where(user_id: @user.id).count, "one question and one answer are stored"
    # The retry after the first attempt finished replays the stored turn.
    again = ask
    assert_equal ["MOCKED answer", 1], [again.answer, @calls]
    assert_equal 2, Finance::AssistantMessage.where(user_id: @user.id).count
  end

  test "a failed attempt releases the request id at once, so the retry runs" do
    assert_equal :unavailable, assert_raises(Ai::Error) { ask(fail_with: :unavailable) }.code
    assert_equal "MOCKED answer", ask.answer
    assert_equal 2, @calls
  end

  test "a retry that claims the id just after the first attempt stored its turn replays it instead of asking again" do
    subject = assistant
    real_claim = subject.method(:claim_in_flight)
    # The first attempt finishes (stores its turn, releases the marker) between the retry's replay check and its claim.
    race = ->(key) { ask && real_claim.call(key) }
    answer = ->(*_args, &_block) { @calls += 1 and {answer: "MOCKED second answer", provider: "mock", usage: {}} }
    retried = stub_method(subject, :claim_in_flight, race) do
      stub_method(subject, :general, answer) { subject.ask(question: "What can you do?", request_id: @request_id) }
    end
    assert_equal ["MOCKED answer", 1], [retried.answer, @calls], "the stored turn is replayed; the provider ran once"
    assert_equal 2, Finance::AssistantMessage.where(user_id: @user.id).count
  end

  test "a cache that cannot answer does not block Ask Billie" do
    Rails.cache = ActiveSupport::Cache::NullStore.new
    stub_method(Rails.cache, :write, false) { assert_equal "MOCKED answer", ask.answer }
  end
end
