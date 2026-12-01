# Demo Data Studio import runs (DemoStudio::ImportRun) from a shell, without the Studio page:
#   bin/rails demo_studio:imports:status        every workspace with a run, its state and step
#   bin/rails demo_studio:imports:work          continues every queued or interrupted run to the end
# Each step is committed with its checkpoint, so stopping this task loses at most the step in progress.
namespace :demo_studio do
  namespace :imports do
    task status: :environment do
      DemoStudio::Workspace.where.not(status: "ready").or(DemoStudio::Workspace.where("jsonb_exists(summary, 'import')")).order(:id).each do |workspace|
        run = DemoStudio::ImportRun.new(workspace).status["import"]
        puts [workspace.id, workspace.profile_key, workspace.status, run["state"], run["stage"], run.values_at("done", "total").compact.join("/"), run["error"].to_s.first(120)].join("\t")
      end
    end

    task work: :environment do
      DemoStudio::ImportRun.pending.each do |workspace|
        status = DemoStudio::ImportRun.new(workspace).work!(budget: nil)
        puts "#{workspace.id} #{workspace.profile_key}: #{status.dig("import", "state")} #{status.dig("import", "error")}"
      rescue DemoStudio::ImportRun::Busy
        puts "#{workspace.id} #{workspace.profile_key}: running elsewhere"
      end
    end
  end
end
