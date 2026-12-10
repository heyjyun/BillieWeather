module Ai
  # One wall-clock budget for a whole AI operation (an agent conversation with several rounds, a command
  # interpretation with its repair call), carried through every provider call it makes.
  #
  # Before this existed each provider call only had its own timeout (Ai::Request#timeout), so an agent could run
  # MAX_STEPS x (timeout + retries + fallback) and outlive the request that asked for it, the load balancer in front
  # of it and the person waiting. Now:
  #
  #   Ai::Deadline.with(90) { agent.run }          # starts a budget (monotonic clock); nested budgets only shrink it
  #   Ai::Deadline.current&.remaining              # seconds left, never negative
  #   Ai::Deadline.clamp(request.timeout)          # the per-call timeout, cut to what is left; raises when too little
  #   Ai::Deadline.check!                          # raises Ai::Error(:timeout) once the budget is spent
  #
  # Ai::Gateway.complete applies it to every attempt, retry and fallback target (docs/architecture/ai-runtime.md
  # §Time budgets). It is cooperative: nothing is interrupted mid-statement, so a database transaction is never
  # killed half-way; the next provider call simply does not start. Stored in Ai::Current, which Rails resets after
  # every request and job, and restored when the block ends.
  class Deadline
    # Below this a provider call cannot do anything useful; it is not started.
    MINIMUM_CALL_SECONDS = 2

    attr_reader :at, :budget

    def self.clock = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    def self.current = Current.deadline

    # Runs the block under a budget of `seconds`. Inside an existing budget the earlier deadline wins.
    def self.with(seconds)
      previous = Current.deadline
      candidate = new(clock + seconds.to_f, seconds.to_f)
      Current.deadline = (previous && previous.at <= candidate.at) ? previous : candidate
      yield Current.deadline
    ensure
      Current.deadline = previous
    end

    def self.check! = current&.check!

    # The timeout for one provider call: `timeout` without a budget, otherwise at most what is left.
    def self.clamp(timeout) = current ? current.clamp(timeout) : timeout

    def self.remaining = current&.remaining

    # True when a budget is running and too little of it is left to start another provider call: a timeout seen now
    # is the budget's doing, not the provider's (Ai::Gateway does not open its circuit for it).
    def self.spent? = !!current && current.remaining < MINIMUM_CALL_SECONDS

    def initialize(at, budget)
      @at = at
      @budget = budget
    end

    def remaining = [@at - self.class.clock, 0.0].max

    def expired? = remaining <= 0

    def check!
      raise Error, :timeout if expired?
      self
    end

    def clamp(timeout)
      left = remaining.floor
      raise Error, :timeout if left < MINIMUM_CALL_SECONDS
      [timeout, left].min
    end
  end
end
