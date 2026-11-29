namespace :billie do
  namespace :ai do
    desc "Print an OpenClaw SKILL.md from the BillieWeather financial skill registry"
    task :skill, [:id] => :environment do |_task, args|
      puts Ai::Skills.openclaw_markdown(args.fetch(:id))
    end
  end
end
