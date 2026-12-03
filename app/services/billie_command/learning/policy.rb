module BillieCommand
  module Learning
    # The command workflow has no separate grant of contributor consent for
    # global improvement. Its personal confirmations and corrections stay local
    # to the owner, including when the legacy deployment switch is present.
    module Policy
      GLOBAL_SOURCES = %w[synthetic human_reviewed].freeze
      SAMPLE_DAYS = 90

      module_function

      def cross_user? = false

      # May a sample from this source enter the global (cross-user) pool?
      def global?(source) = GLOBAL_SOURCES.include?(source.to_s)

      # Samples that may feed global rule generation.
      def global_scope = Sample.where(scope: "global", user_id: nil, source: GLOBAL_SOURCES)

      def summary = {cross_user: cross_user?, global_sources: GLOBAL_SOURCES, sample_days: SAMPLE_DAYS}
    end
  end
end
