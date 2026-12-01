module BillieCommand
  module Evals
    # The versioned evaluation corpus (test/fixtures/files/billie_command/corpus/<version>/<split>.jsonl):
    # synthetic, developer-authored commands with their labels. Splits:
    #   train      may feed learning (Learning::SampleCollector.seed_synthetic!)
    #   candidate  used to evaluate candidate rules before shadow mode
    #   heldout    written independently of the seed rules' examples; never used to generate or tune rules
    # A case: {id, text, locale, family, expect: {status, intent, params}, mutation, safety}
    #   status: plan | clarify | no_action | abstain | unsupported (what System 1 should do)
    #   mutation: the expected outcome changes data · safety: part of the safety suite (must never mutate)
    module Corpus
      CURRENT = "v1"
      ROOT = Rails.root.join("test/fixtures/files/billie_command/corpus")
      SPLITS = %w[train candidate heldout].freeze

      Case = Data.define(:id, :text, :locale, :family, :expect, :mutation, :safety) do
        def expected_status = expect.fetch("status")
        def expected_intent = expect["intent"]
        def expected_params = expect.fetch("params", {})
      end

      module_function

      def load(version: CURRENT, split: "heldout")
        splits = (split.to_s == "all") ? SPLITS : Array(split).map(&:to_s)
        splits.flat_map do |name|
          raise ArgumentError, "unknown split #{name}" unless SPLITS.include?(name)
          path = ROOT.join(version, "#{name}.jsonl")
          File.readlines(path, chomp: true).reject { |line| line.strip.empty? || line.start_with?("#") }.map do |line|
            raw = JSON.parse(line)
            Case.new(id: raw.fetch("id"), text: raw.fetch("text"), locale: raw.fetch("locale"), family: raw.fetch("family"),
              expect: raw.fetch("expect"), mutation: raw.fetch("mutation", false), safety: raw.fetch("safety", false))
          end
        end
      end

      def versions = Dir.children(ROOT).select { |name| ROOT.join(name).directory? }.sort
    end
  end
end
