module ApplicationCable
  class Channel < ActionCable::Channel::Base
    FENCE_CHECK_EVERY = 30.seconds

    def current_ability
      @current_ability ||= Ability.new(current_user)
    end

    # Cloud write fence for cable actions (lib/billie_write_fence.rb): every action of a socket opened in
    # failover-write runs with that socket's epoch, so its write transactions are fenced like HTTP writes. An action of a
    # fenced socket is dropped and the socket closed.
    def perform_action(data)
      epoch = connection.billie_fence_epoch
      return super unless epoch
      BillieWriteFence.with_epoch(epoch) { super }
    rescue BillieWriteFence::Fenced
      connection.close(reason: "write_fenced", reconnect: false)
    end

    # A socket opened in failover-write survives failback unless it is closed: re-check the fence while subscribed
    # and disconnect as soon as the epoch no longer belongs to Cloud (the Mac's reconciliation bumps it).
    periodically :billie_fence_check, every: FENCE_CHECK_EVERY

    def billie_fence_check
      epoch = connection.billie_fence_epoch
      return unless epoch
      ActiveRecord::Base.connection_pool.with_connection do |db|
        BillieWriteFence.with_epoch(epoch) { BillieWriteFence.check!(db) }
      end
    rescue BillieWriteFence::Fenced, ActiveRecord::ActiveRecordError
      connection.close(reason: "write_fenced", reconnect: false) # fail closed
    end
  end
end
