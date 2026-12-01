namespace :finance do
  namespace :receivables do
    desc "Backtest a receivables scorer on one person's own history (reports metrics only with enough labeled outcomes)"
    task :backtest, [:user_id, :scorer] => :environment do |_task, args|
      user = User.find(args.fetch(:user_id))
      result = Finance::Receivables::Backtest.new(user: user, scorer: args[:scorer].presence || Finance::Receivables::Scorers::DEFAULT).call
      puts JSON.pretty_generate(result)
    end
  end
end
