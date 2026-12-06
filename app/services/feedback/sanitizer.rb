module Feedback
  # Owner decision D05: two learning scopes. This decides whether a correction is PERSONAL (stays with the owner:
  # account mappings, their own categories, record references) or GENERALIZABLE (a pattern such as "a credit limit
  # is not an account balance"), and builds the de-identified global candidate text:
  #   1. sanitize  replace emails, URLs, numbers, dates and the owner's own account, institution and merchant
  #                names with placeholders;
  #   2. validate  reject the candidate if anything identifying is left (digits, @, URLs, the owner's names, the
  #                owner's email or nickname, long runs of capitalized words).
  # The result is still untrusted text: consumers treat it as data, never as an instruction.
  module Sanitizer
    MAX = 300
    PERSONAL_TYPES = %w[entity classification].freeze
    RECORD_REF = /\A(?:account|category):\d+\z/
    SUBSTITUTIONS = [
      [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/, "<email>"],
      [%r{\b(?:https?://|www\.)\S+}i, "<url>"],
      [/\b\d{1,4}[-\/.]\d{1,2}[-\/.]\d{1,4}\b/, "<date>"],
      [/[$€£¥₩]?\s?\d[\d,.\s]*\d|\d/, "<number>"]
    ].freeze
    RESIDUE = [/\d/, /@/, %r{https?://|www\.}i, /(?:\b\p{Lu}[\p{L}'-]+\s+){3,}\p{Lu}[\p{L}'-]+/].freeze

    module_function

    def scope_for(report)
      return "personal" if PERSONAL_TYPES.include?(report.failure_type)
      return "personal" if report.corrections.to_h.values.any? { |value| value.to_s.match?(RECORD_REF) } && text_of(report).blank?
      (text_of(report).present? || report.answers.present? || report.corrections.to_h.key?("intent")) ? "generalizable" : "personal"
    end

    # [candidate_text_or_nil, outcome]. Outcome: "accepted", "no_text", "too_long" or "residual_identifier".
    def generalize(report)
      text = text_of(report)
      return [nil, "no_text"] if text.blank?
      clean = sanitize(text, owner_terms(report.user))
      return [nil, "too_long"] if clean.length > MAX
      return [nil, "residual_identifier"] unless valid?(clean, report.user)
      [clean, "accepted"]
    end

    def sanitize(text, terms)
      out = text.to_s.squish
      terms.sort_by { |term| -term.length }.each { |term| out = out.gsub(/#{Regexp.escape(term)}/i, "<name>") }
      SUBSTITUTIONS.each { |pattern, placeholder| out = out.gsub(pattern, placeholder) }
      out
    end

    # The privacy validation step: placeholders are removed before checking, so only genuine residue fails.
    def valid?(text, user)
      probe = text.gsub(/<(?:email|url|date|number|name)>/, " ")
      return false if RESIDUE.any? { |pattern| probe.match?(pattern) }
      owner_terms(user).none? { |term| probe.downcase.include?(term.downcase) }
    end

    def owner_terms(user)
      names = Finance::BankAccount.where(user_id: user.id).pluck(:name, :bank_name).flatten
      names += Finance::Merchant.where(user_id: user.id).limit(500).pluck(:name) if defined?(Finance::Merchant)
      names += [user.email.to_s.split("@").first, (user.nickname if user.respond_to?(:nickname))]
      names.compact.map { |name| name.to_s.strip }.select { |name| name.length >= 3 }.uniq
    end

    def text_of(report) = report.expected_behavior.presence || report.description.presence
  end
end
