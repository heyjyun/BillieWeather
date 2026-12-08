module Finance
  # Flags and shared wording of accounting semantics V3 (ADR-009). Everything defaults to off; the defaults live in
  # packages/finance-core/schema/semantics-v3.json, which the TypeScript port (semanticsV3.ts) reads as well.
  module SemanticsV3
    DATA = JSON.parse(File.read(Rails.root.join("packages/finance-core/schema/semantics-v3.json"))).freeze
    FLAGS = DATA.fetch("flags").freeze
    LOAN_PROCEEDS_PHRASES = DATA.dig("loan_proceeds", "phrases").freeze
    LOAN_LABEL_KEY = DATA.fetch("loan_label_key").freeze

    module_function

    def defaults = FLAGS

    # `overrides` (a Hash of flag name => true/false) beats the environment, which beats the file. The environment
    # override BILLIE_SEMV3_<NAME>=1 exists outside production only.
    def enabled?(name, overrides = nil)
      name = name.to_s
      raise ArgumentError, "unknown semantics V3 flag #{name}" unless FLAGS.key?(name)
      if overrides && overrides.key?(name) || overrides&.key?(name.to_sym)
        return overrides.fetch(name) { overrides[name.to_sym] } == true
      end
      if !Rails.env.production?
        value = ENV["BILLIE_SEMV3_#{name.delete_prefix("semv3_").upcase}"]
        return %w[1 true].include?(value.to_s.downcase) unless value.nil? || value.empty?
      end
      FLAGS.fetch(name)
    end

    # Does the engine's folded text name loan proceeds (money borrowed and paid out to the account)?
    def loan_proceeds?(folded)
      text = folded.to_s
      return false if text.empty?
      padded = " #{text} "
      LOAN_PROCEEDS_PHRASES.any? do |phrase|
        phrase.ascii_only? ? padded.include?(" #{phrase} ") : text.include?(phrase)
      end
    end
  end
end
