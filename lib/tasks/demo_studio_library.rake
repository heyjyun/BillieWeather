# Imports Demo Data Studio library profiles for the operator from a shell (DemoStudio::LibraryBatch), through the
# Studio's own steps and without a request timeout. Used for authorized Production preparation.
#   bin/rails demo_studio:library:import PROFILES=D1,D2,D3,D4            ready workspaces are kept, others reset/created
#   bin/rails demo_studio:library:import PROFILES=D2 RESET=1             re-import a ready workspace
# OPERATOR_EMAIL defaults to DemoStudio::Access::EMAIL; the account must be an authorized administrator.
namespace :demo_studio do
  namespace :library do
    task import: :environment do
      email = ENV.fetch("OPERATOR_EMAIL", DemoStudio::Access::EMAIL)
      operator = User.find_by!(email: email)
      profiles = ENV.fetch("PROFILES", "D1,D2,D3,D4,D5,D6,D7").split(",").map(&:strip).reject(&:empty?)
      results = DemoStudio::LibraryBatch.new(operator, reset: ENV["RESET"] == "1", log: ->(line) {
        puts line
        $stdout.flush
      }).import!(profiles)
      abort "not every profile is ready" unless results.all? { |result| result.state == "ready" }
    end
  end
end
