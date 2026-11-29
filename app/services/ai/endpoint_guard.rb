require "ipaddr"
require "resolv"

module Ai
  # Keeps a person-supplied endpoint from reaching this server's own network (SSRF). Public
  # endpoints must use HTTPS and resolve only to public addresses. Loopback and private addresses are
  # accepted only for local AI and OpenClaw in Development or Test. A connection classified as
  # local must resolve exclusively to private addresses. Only loopback allows plaintext HTTP.
  module EndpointGuard
    LOOPBACK = %w[127.0.0.0/8 ::1/128].map { |cidr| IPAddr.new(cidr) }.freeze
    PRIVATE = (LOOPBACK + %w[10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7].map { |cidr| IPAddr.new(cidr) }).freeze
    BLOCKED = %w[0.0.0.0/8 169.254.0.0/16 192.0.0.0/24 198.18.0.0/15 224.0.0.0/3 100.100.100.200/32
      ::/128 ::/96 64:ff9b::/96 64:ff9b:1::/48 2002::/16 fd00:ec2::/32 fe80::/10 fec0::/10 ff00::/8]
      .map { |cidr| IPAddr.new(cidr) }.freeze

    module_function

    def private_allowed?
      Rails.env.local?
    end

    # Returns [URI, resolved address] or raises Ai::Error(:invalid_endpoint).
    def validate!(url, allow_private:)
      uri = URI.parse(url.to_s.strip)
      unless uri.is_a?(URI::HTTP) && uri.host.present? && uri.userinfo.nil? && uri.query.nil? && uri.fragment.nil?
        raise Error, :invalid_endpoint
      end
      raise Error, :invalid_endpoint if allow_private && !private_allowed?
      addresses = resolve(uri.hostname)
      raise Error.new(:invalid_endpoint) if addresses.empty?
      addresses.each do |address|
        ip = IPAddr.new(address).native
        loopback = LOOPBACK.any? { |range| range.include?(ip) }
        raise Error, :invalid_endpoint if !loopback && BLOCKED.any? { |range| range.include?(ip) }
        is_private = PRIVATE.any? { |range| range.include?(ip) }
        raise Error, :invalid_endpoint unless is_private == allow_private
        raise Error, :invalid_endpoint if uri.scheme == "http" && !loopback
      end
      [uri, addresses.first]
    rescue URI::InvalidURIError, IPAddr::InvalidAddressError
      raise Error.new(:invalid_endpoint)
    end

    def resolve(host)
      begin
        IPAddr.new(host)
        return [host]
      rescue IPAddr::InvalidAddressError
        Resolv.getaddresses(host).uniq
      end
    rescue Resolv::ResolvError
      []
    end
  end
end
