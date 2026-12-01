namespace :billie do
  namespace :command do
    desc "Billie Command retention: erase expired input text, scrub 30-day-old plans, delete 180-day-old request metadata"
    task retention: :environment do
      puts JSON.generate(BillieCommand::Observability::Retention.call)
    end

    desc "Print the Billie Command Registry (protocol billie-command/1.0) as JSON"
    task registry: :environment do
      puts JSON.pretty_generate(BillieCommand::Registry.manifest)
    end
  end
end
