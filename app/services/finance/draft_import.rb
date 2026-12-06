require "csv"
require "stringio"

module Finance
  # Turns reviewed (or automatically accepted) PDF draft rows into a real statement.
  class DraftImport
    def initialize(user:, draft:, rows: nil)
      @user = user
      @draft = draft
      @rows = rows || draft.rows.map { |row| row.merge("include" => "1") }
    end

    def call
      included_rows = @rows.select { |row| row["include"] == "1" }
      raise StatementImporter::ImportError, I18n.t("billie.backend.select_transaction") if included_rows.empty?

      csv = CSV.generate do |output|
        output << ["Date", "Description", "Amount", "Currency"]
        included_rows.each { |row| output << [row["booked_on"], row["description"], row["amount"], @draft.currency] }
      end
      stream = StringIO.new(csv)
      stream.define_singleton_method(:original_filename) { "reviewed-transactions.csv" }
      extracted = Array(@draft.attribute_in_database("rows"))
      statement = StatementImporter.new(user: @user, file: stream, currency: @draft.currency,
        source_sha256: @draft.sha256, source_filename: @draft.filename,
        closing_balance: @draft.closing_balance, closing_balance_on: @draft.closing_balance_on,
        draft: @draft, balance_observed_on: @draft.balance_observed_on).call
      record_extraction_feedback(extracted)
      statement
    end

    REVIEWED_FIELDS = %w[booked_on description amount].freeze

    # Phase 15: extracted values vs the values the person imported, as counts only (Finance::FeedbackLoops).
    # Rows are compared by position, which the review form preserves; a changed row count is not paired.
    def self.extraction_counts(extracted, reviewed)
      return {confirmed: 0, corrected: 0} unless extracted.size == reviewed.size
      pairs = extracted.zip(reviewed).select { |_, row| row["include"] == "1" }
      corrected = pairs.count do |original, row|
        REVIEWED_FIELDS.any? { |field| normalize(field, original[field]) != normalize(field, row[field]) }
      end
      {confirmed: pairs.size - corrected, corrected: corrected}
    end

    def self.normalize(field, value)
      case field
      when "amount" then BigDecimal(value.to_s.delete(",").strip, exception: false)
      else value.to_s.squish
      end
    end

    private

    def record_extraction_feedback(extracted)
      counts = self.class.extraction_counts(extracted, @rows)
      scope = LearningScope.for_user(@user)
      scope.record!("extraction_confirmed", quantity: counts[:confirmed])
      scope.record!("extraction_corrected", quantity: counts[:corrected])
    rescue ActiveRecord::ActiveRecordError => error
      # Feedback is secondary to the import the person asked for.
      Rails.logger.warn("BAIE extraction feedback skipped (#{error.class.name})")
    end
  end
end
