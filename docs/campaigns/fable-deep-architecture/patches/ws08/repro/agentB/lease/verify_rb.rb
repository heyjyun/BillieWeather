require "json"
require ENV.fetch("REPO") + "/lib/billie_job_guard"
dir = ARGV[0]
res = JSON.parse(File.read(dir + "/vectors.json")).map do |v|
  env = {"BILLIE_JOB_EPOCH_MODE" => v["mode"]}
  env["BILLIE_JOB_LEASE_KEY"] = v["key"] if v["key"]
  begin
    BillieJobGuard.verify_lease!(v["file"], epoch: v["epoch"], now: Time.at(v["now"]), env: env); "ok"
  rescue BillieJobGuard::Refused => e
    e.message
  rescue StandardError => e
    "EXC #{e.class}"
  end
end
File.write(dir + "/rb.json", JSON.generate(res))
