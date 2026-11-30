namespace :ai do
  desc "Explicit synthetic Development managed-provider test on the operator-selected S2 route"
  task test_managed_provider: :environment do
    abort "Development operator authorization required" unless Ai::Managed.development_infrastructure? &&
      ENV["BILLIE_DEV_AI_LIVE"] == "1" && ENV["BILLIE_CONFIRM_SYNTHETIC_PROBE"] == "1"
    user = User.find_by!(finance_owner_uid: ENV.fetch("BILLIE_PROBE_OWNER_UID"))
    abort "Development operator required" unless user.developer?
    pref = Ai::Preference.for(user)
    abort "Positive token and spending allowances required" unless pref.monthly_token_limit.to_i.positive? && pref.monthly_spend_limit_micros.to_i.positive?
    task = Ai::Tasks::INSIGHTS
    target = Ai::Router.candidates(user, task).first
    abort "Configured processor or model differs" unless target && target.processor == ENV.fetch("BILLIE_PROBE_PROVIDER") &&
      target.model == ENV.fetch("BILLIE_PROBE_MODEL")
    probe = Ai::Request.new(task: task, instructions: "Return only OK.", messages: [{role: "user", content: "Synthetic connection test."}],
      max_output_tokens: 32, timeout: 10)
    result = Ai::Gateway.complete(user: user, request: probe, target: target)
    abort "Synthetic result invalid" unless result.response.completed? && result.text.to_s.strip.casecmp?("OK")
    puts JSON.generate(status: "live_verified", provider: target.processor, model: target.model)
  rescue Ai::Error => error
    abort "Managed probe failed (#{error.code})"
  end
end
