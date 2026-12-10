# VL2-a: the Puma half of the row-14 probe. Usage: ruby row14_puma_underscore.rb   (repo Ruby; puma 8.1.2 and
# actionpack 8.1.4.1 as in Gemfile.lock). Starts Puma on a free loopback port in-process, behind
# ActionDispatch::RequestId as Rails runs it, sends raw requests with header spellings the Worker does not strip, and
# prints the request_id the app saw. Stops the server before exiting.
gem "puma", "8.1.2"; gem "actionpack", "8.1.4.1"
require "puma"; require "puma/server"; require "socket"; require "action_dispatch"

app = ->(env) { [200, {"content-type" => "text/plain"}, [ActionDispatch::Request.new(env).request_id.to_s]] }
stack = ActionDispatch::RequestId.new(app, header: "X-Request-Id")
server = Puma::Server.new(stack, nil, min_threads: 1, max_threads: 1, log_writer: Puma::LogWriter.null)
port = server.add_tcp_listener("127.0.0.1", 0).addr[1]
server.run
begin
  ["X-Request-Id: forged-dash", "X_Request_Id: forged-underscore", "x-request_id: forged-mixed"].each do |line|
    s = TCPSocket.new("127.0.0.1", port)
    s.write("GET / HTTP/1.1\r\nHost: x\r\n#{line}\r\nConnection: close\r\n\r\n")
    body = s.read.split("\r\n\r\n", 2).last.to_s
    s.close
    puts format("%-34s -> request_id %s%s", line, body, body.start_with?("forged") ? "   <== adopted" : "")
  end
ensure
  server.stop(true)
end
