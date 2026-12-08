module Finance
  # Whether the recognized text of a new receipt is kept in finance_receipts.ocr_text.
  #
  #   BILLIE_OCR_TEXT_RETENTION=keep             (default, and any unknown value) today's behaviour: the text is stored
  #   BILLIE_OCR_TEXT_RETENTION=structured_only  the parsed fields and line items (extraction) are stored; the raw text is not
  #
  # Only rows created after the setting changes are affected. Existing rows are never touched, and turning the
  # setting back to keep restores the old behaviour. Nothing in the application reads the column back
  # (docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md), so structured_only loses no product feature; a receipt can be
  # re-read from its stored file or by scanning again. The text is still parsed in memory before it is dropped.
  module OcrTextRetention
    MODES = %w[keep structured_only].freeze

    def self.mode
      value = ENV["BILLIE_OCR_TEXT_RETENTION"].to_s.strip.downcase
      MODES.include?(value) ? value : "keep"
    end

    def self.keep? = mode == "keep"

    def self.stored(text) = keep? ? text : nil
  end
end
