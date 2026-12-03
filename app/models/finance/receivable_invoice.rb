module Finance
  # An invoice the person issued and expects to be paid (accounts receivable).
  #
  # Status is one of:
  # - open: money is still expected (current, overdue, or on a temporary collection hold);
  # - paid: payments cover the amount (`paid_on` is the date of the payment that completed it);
  # - written_off: the person explicitly wrote the remaining balance off. This is the only way an
  #   invoice becomes actual bad debt; nothing is ever written off automatically.
  #
  # Every money change goes through record_payment! / write_off! so status, paid_on and the payment
  # rows stay consistent (the database checks the same invariants).
  class ReceivableInvoice < ActiveRecord::Base
    self.table_name = "finance_receivable_invoices"
    include JournalSource

    STATUSES = %w[open paid written_off].freeze
    HOLD_REASONS = %w[dispute payment_plan other].freeze
    MONEY_LIMIT = 10_000_000_000_000

    class InvalidOperation < StandardError; end

    belongs_to :user
    belongs_to :customer, class_name: "Finance::ReceivableCustomer", inverse_of: :invoices
    has_many :payments, -> { order(:received_on, :id) }, class_name: "Finance::ReceivablePayment", foreign_key: :invoice_id, inverse_of: :invoice

    validates :amount, numericality: {greater_than: 0, less_than: MONEY_LIMIT}
    validates :currency, format: {with: /\A[A-Z]{3}\z/}
    validates :issued_on, :due_on, presence: true
    validates :status, inclusion: {in: STATUSES}
    validates :hold_reason, inclusion: {in: HOLD_REASONS}, allow_nil: true
    validates :number, length: {maximum: 60}
    validates :write_off_reason, length: {maximum: 200}
    validate :due_after_issue
    validate :same_owner
    validate :amount_covers_payments, if: -> { persisted? && will_save_change_to_amount? }
    validate :preserve_payment_currency, if: -> { persisted? && will_save_change_to_currency? }

    before_validation do
      self.currency = currency.to_s.upcase.presence
      self.number = number.to_s.squish.presence
      self.hold_reason = nil if collection_hold_until.blank?
    end

    scope :for_user, ->(user) { where(user_id: user.id) }

    # Payments received on or before `as_of` (all payments when nil).
    def paid_amount(as_of = nil)
      list = as_of ? payments.select { |payment| payment.received_on <= as_of } : payments
      list.sum(BigDecimal(0)) { |payment| payment.amount.to_d }
    end

    # What is still owed. A written-off or paid invoice owes nothing.
    def outstanding(as_of = nil)
      return BigDecimal(0) if status == "written_off" && (as_of.nil? || written_off_on <= as_of)
      [amount.to_d - paid_amount(as_of), BigDecimal(0)].max
    end

    def open? = status == "open"

    def written_off? = status == "written_off"

    def on_hold?(as_of) = open? && collection_hold_until.present? && collection_hold_until >= as_of

    def display_name
      [number.presence, customer&.name].compact.join(" · ")
    end

    # Records money received. Refuses more than is owed and payments on closed invoices.
    def record_payment!(amount:, received_on:, note: nil, ledger_transaction_id: nil)
      transaction do
        lock!
        raise InvalidOperation, "not_open" unless open?
        value = BigDecimal(amount.to_s)
        raise InvalidOperation, "invalid_amount" unless value.positive? && value <= outstanding
        date = received_on.is_a?(Date) ? received_on : Date.iso8601(received_on.to_s)
        raise InvalidOperation, "before_issue" if date < issued_on
        payment = payments.create!(user: user, amount: value, received_on: date, note: note.to_s.squish.first(200).presence,
          ledger_transaction_id: ledger_transaction_id)
        payments.reset
        refresh_status!
        payment
      end
    rescue ArgumentError, TypeError
      raise InvalidOperation, "invalid_amount"
    end

    # Explicit write-off of the remaining balance (actual bad debt).
    def write_off!(on:, reason: nil)
      transaction do
        lock!
        raise InvalidOperation, "not_open" unless open?
        remaining = outstanding
        raise InvalidOperation, "nothing_owed" unless remaining.positive?
        date = on.is_a?(Date) ? on : Date.iso8601(on.to_s)
        raise InvalidOperation, "before_issue" if date < issued_on
        update!(status: "written_off", written_off_on: date, written_off_amount: remaining, write_off_reason: reason.to_s.squish.first(200).presence,
          collection_hold_until: nil, hold_reason: nil)
      end
    rescue ArgumentError, TypeError
      raise InvalidOperation, "invalid_date"
    end

    # A recorded history (an import of past invoices, Demo Data Studio's library) replayed on new, unsaved
    # invoices with the same rules as record_payment!, write_off! and a credit note (amount reduced by
    # update!), then written in bulk: two INSERTs for any number of invoices and payments instead of about
    # nine queries per invoice. Every invoice and payment passes its model validations first.
    # `histories`: [[invoice attributes, [[event, attributes], ...]], ...] with events
    # :payment (amount:, received_on:, note:), :write_off (on:, reason:), :credit_note (amount:, append_note:) and
    # :hold (hold_reason:, collection_hold_until:). Raises InvalidOperation or RecordInvalid; nothing is
    # written unless every history is valid. Returns the invoices.
    def self.import_histories!(user:, histories:)
      invoices = histories.map do |attributes, events|
        invoice = new(attributes.merge(user: user))
        invoice.validate!
        events.each { |event, options| invoice.send(:replay, event, **options) }
        invoice.validate!
        invoice.payments.each(&:validate!)
        invoice
      end
      Finance::BulkInsert.insert!(invoices)
      payments = invoices.flat_map { |invoice| invoice.payments.each { |payment| payment.invoice_id = invoice.id }.to_a }
      Finance::BulkInsert.insert!(payments)
      invoices
    end

    # Settles the status from the payment rows (open <-> paid). Never touches a write-off.
    def refresh_status!
      return if written_off?
      if paid_amount >= amount.to_d
        update!(status: "paid", paid_on: payments.map(&:received_on).max, collection_hold_until: nil, hold_reason: nil)
      elsif status == "paid"
        update!(status: "open", paid_on: nil)
      end
    end

    private

    def replay(event, **options)
      case event
      when :payment
        raise InvalidOperation, "not_open" unless open?
        value = BigDecimal(options.fetch(:amount).to_s)
        raise InvalidOperation, "invalid_amount" unless value.positive? && value <= outstanding
        date = options[:received_on].is_a?(Date) ? options[:received_on] : Date.iso8601(options.fetch(:received_on).to_s)
        raise InvalidOperation, "before_issue" if date < issued_on
        payments.build(user: user, amount: value, received_on: date, note: options[:note].to_s.squish.first(200).presence)
        # refresh_status!, in memory
        if paid_amount >= amount.to_d
          assign_attributes(status: "paid", paid_on: payments.map(&:received_on).max, collection_hold_until: nil, hold_reason: nil)
        end
      when :write_off
        raise InvalidOperation, "not_open" unless open?
        remaining = outstanding
        raise InvalidOperation, "nothing_owed" unless remaining.positive?
        date = options[:on].is_a?(Date) ? options[:on] : Date.iso8601(options.fetch(:on).to_s)
        raise InvalidOperation, "before_issue" if date < issued_on
        assign_attributes(status: "written_off", written_off_on: date, written_off_amount: remaining,
          write_off_reason: options[:reason].to_s.squish.first(200).presence, collection_hold_until: nil, hold_reason: nil)
      when :credit_note
        self.amount = amount - BigDecimal(options.fetch(:amount).to_s)
        # The credit note's text joins the invoice note, as the importer's update! did.
        self.note = [note, options[:append_note]].compact.join(" · ").first(1000)
        # amount_covers_payments, which update! runs on a saved invoice
        errors.add(:amount, :invalid) if amount.to_d < paid_amount
        raise ActiveRecord::RecordInvalid, self if errors.any?
      when :hold
        assign_attributes(options.slice(:hold_reason, :collection_hold_until))
      else
        raise ArgumentError, "unknown event #{event}"
      end
      validate!
    rescue ArgumentError, TypeError => error
      raise if error.message.start_with?("unknown event")
      raise InvalidOperation, (event == :write_off) ? "invalid_date" : "invalid_amount"
    end

    def due_after_issue
      errors.add(:due_on, :invalid) if issued_on && due_on && due_on < issued_on
    end

    def same_owner
      errors.add(:customer, :invalid) if customer && customer.user_id != user_id
    end

    def preserve_payment_currency
      errors.add(:currency, :invalid) if payments.exists?
    end

    def amount_covers_payments
      errors.add(:amount, :invalid) if amount.to_d < paid_amount
    end
  end
end
