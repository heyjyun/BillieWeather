module ApplicationCable
  class Connection < ActionCable::Connection::Base
    identified_by :current_user

    def connect
      self.current_user = env["warden"].user || reject_unauthorized_connection
      # What the edge granted when this socket was opened (BillieStandby, trusted headers only). A socket opened in
      # failover-write keeps the epoch it was opened under; see ApplicationCable::Channel.
      state = BillieStandby.of(env)
      reject_unauthorized_connection if state&.readonly?
      @billie_fence_epoch = (state&.mode == :write) ? state.epoch : nil
    end

    attr_reader :billie_fence_epoch
  end
end
