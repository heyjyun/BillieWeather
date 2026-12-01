require "test_helper"

class SentryInitializerTest < ActiveSupport::TestCase
  INITIALIZER = Rails.root.join("config/initializers/sentry.rb").to_s

  def with_dsn(value)
    saved = ENV["SENTRY_DSN"]
    ENV["SENTRY_DSN"] = value
    yield
  ensure
    ENV["SENTRY_DSN"] = saved
  end

  def capture_log
    io = StringIO.new
    saved = Rails.logger
    Rails.logger = ActiveSupport::Logger.new(io)
    yield
    io.string
  ensure
    Rails.logger = saved
  end

  test "a DSN without the sentry gem logs a warning instead of crashing the boot" do
    skip "sentry-ruby is installed in this bundle" if defined?(Sentry)
    log = with_dsn("https://public@sentry.invalid/1") { capture_log { load INITIALIZER } }
    assert_match(/SENTRY_DSN is set but the sentry-ruby gem is not installed/, log)
    refute_includes log, "sentry.invalid"
  end

  test "no DSN does nothing" do
    log = with_dsn(nil) { capture_log { load INITIALIZER } }
    assert_empty log
  end

  test "with the gem present the DSN is passed to Sentry.init and events are filtered" do
    skip "sentry-ruby is installed in this bundle" if defined?(Sentry)
    config = Struct.new(:dsn, :breadcrumbs_logger, :before_send).new
    fake = Module.new
    fake.define_singleton_method(:init) { |&block| block.call(config) }
    Object.const_set(:Sentry, fake)
    with_dsn("https://public@sentry.invalid/1") { load INITIALIZER }
    assert_equal "https://public@sentry.invalid/1", config.dsn
    filtered = config.before_send.call({password: "synthetic", level: "kept"}, nil)
    assert_equal "kept", filtered[:level]
    refute_equal "synthetic", filtered[:password]
  ensure
    Object.send(:remove_const, :Sentry) if fake && defined?(Sentry) && fake.equal?(Sentry)
  end
end
