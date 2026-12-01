module BillieCommand
  module Learning
    # Who may learn from what (Phase 7.3 / 5.4). Personal learning (one person's own samples and preferences)
    # always stays with that person. Cross-user learning — turning one person's commands into rules that serve
    # others — is OFF until the owner authorizes it (BILLIE_COMMAND_CROSS_USER_LEARNING=1) and even then uses only
    # sanitized templates. Until then global rules learn only from synthetic, developer-authored or human-reviewed
    # examples.
    module Policy
      GLOBAL_SOURCES = %w[synthetic human_reviewed].freeze
      SAMPLE_DAYS = 90

      module_function

      def cross_user? = ENV["BILLIE_COMMAND_CROSS_USER_LEARNING"] == "1"

      # May a sample from this source enter the global (cross-user) pool?
      def global?(source) = GLOBAL_SOURCES.include?(source.to_s) || (cross_user? && %w[confirmed correction].include?(source.to_s))

      # Samples that may feed global rule generation.
      def global_scope = Sample.where(scope: "global")

      def summary = {cross_user: cross_user?, global_sources: cross_user? ? GLOBAL_SOURCES + %w[confirmed correction] : GLOBAL_SOURCES, sample_days: SAMPLE_DAYS}
    end
  end
end
