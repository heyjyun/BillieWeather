module Finance
  # One tolerant ISO 8601 date parser for request params and loosely typed input (PWA-005).
  # Returns a Date, or nil when the value is not a valid date. Only ArgumentError (Date::Error is a
  # subclass; Date.iso8601 raises a plain ArgumentError for input over 128 characters) and TypeError
  # are rescued, so a programming error (NoMethodError and the like) still surfaces. Callers that must
  # distinguish "bad" from "absent", or that raise a domain error, keep their own parser.
  module IsoDate
    def self.parse(value)
      return value if value.is_a?(Date)
      return nil unless value.is_a?(String)
      Date.iso8601(value)
    rescue ArgumentError, TypeError
      nil
    end
  end
end
