namespace :finance do
  desc "Synchronize the latest FX batch and its pending historical dates"
  task fx_sync_batch: :environment do
    status = Finance::Fx::Synchronizer.new(store: Finance::Fx::Store.new).sync_with_history
    Finance::PendingAccountingPost.retry_available if %i[ok cached].include?(status)
    abort "No provider supplied a valid batch" if status == :unavailable
  end

  desc "Synchronize the shared FX archive. Optional DATE is an ISO historical date."
  task fx_sync: :environment do
    status = Finance::Fx::Synchronizer.new(store: Finance::Fx::Store.new).sync(on: ENV["DATE"].presence)
    puts "FX synchronization #{status}"
    Finance::PendingAccountingPost.retry_available if %i[ok cached].include?(status)
    abort "No provider supplied a valid batch" if status == :unavailable
  end
end
