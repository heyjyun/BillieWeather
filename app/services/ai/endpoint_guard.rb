require "ipaddr"
require "resolv"

module Ai
  # Keeps a person-supplied endpoint from reaching this server's own network (SSRF). Public
  # endpoints must use HTTPS and resolve only to public addresses. Loopback and private addresses are
  # accepted only for local AI and OpenClaw, and only when this server runs on the person's own
  # machine (development, test, or BILLIE_AI_ALLOW_PRIVATE_ENDPOINTS=1); a hosted server never
  # connects to them. Cloud metadata addresses are always refused.
  module EndpointGuard
    BLOCKED = %w[169.254.0.0/16 fd00:ec2::/32 100.100.100.200/32 0.0.0.0/8].map { |cidr| IPAddr.new(cidr) }.freeze
    PRIVATE = %w[127.0.0.0/8 ::1/128 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7 fe80::/10].map { |cidr| IPAddr.new(cidr) }.freeze

    module_function

    def private_allowed?
      Rails.env.local? || ENV["BILLIE_AI_ALLOW_PRIVATE_ENDPOINTS"] == "1"
    end

    # Returns [URI, resolved address] or raises Ai::Error(:invalid_endpoint).
    def validate!(url, allow_private:)
      uri = URI.parse(url.to_s.strip)
      raise Error.new(:invalid_endpoint) unless uri.is_a?(URI::HTTP) && uri.host.present? && uri.userinfo.nil?
      private_ok = allow_private && private_allowed?
      addresses = resolve(uri.host)
      raise Error.new(:invalid_endpoint) if addresses.empty?
      addresses.each do |address|
        ip = IPAddr.new(address)
        raise Error.new(:invalid_endpoint) if BLOCKED.any? { |range| range.include?(ip) }
        is_private = PRIVATE.any? { |range| range.include?(ip) }
        raise Error.new(:invalid_endpoint) if is_private && !private_ok
      end
      raise Error.new(:invalid_endpoint) if uri.scheme == "http" && !private_ok
      [uri, addresses.first]
    rescue URI::InvalidURIError, IPAddr::InvalidAddressError
      raise Error.new(:invalid_endpoint)
    end

    def resolve(host)
      host = host.delete_prefix("[").delete_suffix("]")
      return [host] if IPAddr.new(host) rescue false
      Resolv.getaddresses(host).uniq.first(8)
    rescue Resolv::ResolvError
      []
    end
  end
end
