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
    has_many :prediction_snapshots, class_name: "Finance::ReceivablePredictionSnapshot", foreign_key: :invoice_id, inverse_of: :invoice
    has_many :collection_events, class_name: "Finance::ReceivableCollectionEvent", foreign_key: :invoice_id, inverse_of: :invoice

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
    validate :written_off_amount_is_final, if: -> { persisted? && status_in_database == "written_off" }
    validate :amounts_are_exact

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

    CLIENT_REQUEST_ID = /\A[A-Za-z0-9][A-Za-z0-9._:-]{7,63}\z/

    # Records money received. Refuses more than is owed and payments on closed invoices.
    #
    # `client_request_id` (optional, 8 to 64 characters of A-Z a-z 0-9 . _ : -, chosen once per user action by the
    # caller) makes the call idempotent (PWA-156): a second call with the same id on this invoice returns the
    # payment the first call stored (`replayed?` is true) and writes nothing: no payment, no collection event, no
    # promise change. The same id with a different amount or date is refused ("client_request_id_reused"). The
    # invoice row lock serializes two concurrent calls, and a partial unique index (user, invoice, id) backs it.
    # The replay check comes before the open check, because the retry of a completing payment finds the invoice
    # already paid.
    #
    # Emits a
    # partial_payment_recorded or full_payment_recorded collection event (for the invoice as a
    # whole), and separately resolves any active payment promise -- but only as genuinely fulfilled
    # when the promise actually specified no amount, or enough has now been paid since the promise
    # was recorded to cover the amount that was promised (audit fix: a payment used to mark ANY
    # active promise "fulfilled" regardless of amount, so a $10 payment against a $500 promise
    # looked identical, to the learning loop and to Customer Intelligence, to the customer actually
    # paying what they said they would). A payment that covers less than the promised amount keeps
    # the promise active (#promise_status reports "partially_fulfilled") instead of closing it, so a
    # later payment can still complete it and the sweep can still mark it missed if the date passes
    # unresolved. See Finance::ReceivableCollectionEvent.
    def record_payment!(amount:, received_on:, note: nil, ledger_transaction_id: nil, client_request_id: nil)
      request_id = client_request_id.presence
      raise InvalidOperation, "invalid_client_request_id" if request_id && !(request_id.is_a?(String) && request_id.match?(CLIENT_REQUEST_ID))
      attempts = 0
      begin
        record_payment_in_transaction(amount, received_on, note, ledger_transaction_id, request_id)
      rescue ActiveRecord::RecordNotUnique
        # The unique index on (user, invoice, client_request_id) refused a second insert that got past the row
        # lock (it should not): the second pass finds the stored payment. Anything else is the caller's to handle.
        raise unless request_id && (attempts += 1) == 1 && payments.where(user_id: user_id, client_request_id: request_id).exists?
        retry
      end
    rescue ArgumentError, TypeError
      raise InvalidOperation, "invalid_amount"
    end

    def record_payment_in_transaction(amount, received_on, note, ledger_transaction_id, request_id)
      # A savepoint when a caller already holds a transaction: the unique index refusal must not abort the caller's
      # transaction, or the lookup and the retry in record_payment! would fail with InFailedSqlTransaction.
      transaction(requires_new: true) do
        lock!
        # More decimals than the currency and the numeric(15,2) column hold would be rounded silently (PWA-161):
        # refused, as statement uploads refuse them.
        value = Finance::Receivables::ExactAmount.parse(amount, currency)
        date = received_on.is_a?(Date) ? received_on : Date.iso8601(received_on.to_s)
        if request_id && (stored = payments.find_by(user_id: user_id, client_request_id: request_id))
          same = stored.amount == value && stored.received_on == date && stored.ledger_transaction_id == ledger_transaction_id.presence&.to_i
          raise InvalidOperation, "client_request_id_reused" unless same
          stored.replayed = true
          next stored
        end
        raise InvalidOperation, "not_open" unless open?
        raise InvalidOperation, "invalid_amount" unless value.positive? && value <= outstanding
        raise InvalidOperation, "before_issue" if date < issued_on
        had_promise = promise_active?
        promised_on = promised_payment_on
        promised_amount = promised_payment_amount
        recorded_on = promise_recorded_on
        payment = payments.create!(user: user, amount: value, received_on: date, note: note.to_s.squish.first(200).presence,
          ledger_transaction_id: ledger_transaction_id, client_request_id: request_id)
        payments.reset
        refresh_status!
        Finance::ReceivableCollectionEvent.record!(self, (status == "paid") ? "full_payment_recorded" : "partial_payment_recorded",
          metadata: {payment_id: payment.id, amount: value.to_s}, effective_on: date, source: "user")
        if had_promise
          paid_toward_promise = payments.select { |p| p.received_on >= recorded_on }.sum(BigDecimal(0)) { |p| p.amount.to_d }
          # A paid invoice has nothing left to promise: the promise is resolved even when the completing payment
          # is dated before the promise was recorded (it used to stay "unresolved" on a paid invoice forever,
          # because the sweep only looks at open invoices).
          if promised_amount.nil? || paid_toward_promise >= promised_amount || status == "paid"
            update!(promised_payment_on: nil, promised_payment_amount: nil, promise_recorded_on: nil)
            Finance::ReceivableCollectionEvent.record!(self, "payment_promise_fulfilled",
              metadata: {payment_id: payment.id, paid_toward_promise: paid_toward_promise.to_s, late: date > promised_on},
              effective_on: date, source: "user")
          end
          # else: partially fulfilled -- the promise stays active, deliberately no "fulfilled" event.
        end
        payment
      end
    end
    private :record_payment_in_transaction

    # How much has been paid since the active promise was recorded, toward that promise specifically
    # (not the invoice's lifetime total, which may include payments made before the promise existed).
    def paid_toward_active_promise
      return BigDecimal(0) unless promise_active?
      payments.select { |payment| payment.received_on >= promise_recorded_on }.sum(BigDecimal(0)) { |payment| payment.amount.to_d }
    end

    # One of six genuinely distinct states (audit item: promise outcomes must not collapse into a
    # single boolean): "none" (never promised, or already resolved with no trace left on the
    # invoice -- see the collection-event history for what happened), "unresolved" (active, not yet
    # due), "overdue_unresolved" (active, past its date, not yet swept as missed and no payment at
    # all received toward it), "partially_fulfilled" (active, some but not enough paid toward the
    # promised amount). "fulfilled"/"fulfilled_late"/"missed"/"corrected" are not reachable from this
    # method once resolved -- they live in the immutable Finance::ReceivableCollectionEvent timeline
    # (payment_promise_fulfilled with metadata "late", payment_promise_missed, outcome_corrected).
    def promise_status
      return "none" unless promise_active?
      paid = paid_toward_active_promise
      return "partially_fulfilled" if paid.positive?
      (user.finance_today > promised_payment_on) ? "overdue_unresolved" : "unresolved"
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
          collection_hold_until: nil, hold_reason: nil, promised_payment_on: nil, promised_payment_amount: nil, promise_recorded_on: nil)
        Finance::ReceivableCollectionEvent.record!(self, "invoice_written_off", metadata: {written_off_amount: remaining.to_s, reason: reason},
          effective_on: date, source: "user")
      end
    rescue ArgumentError, TypeError
      raise InvalidOperation, "invalid_date"
    end

    def promise_active? = promised_payment_on.present?

    # Records that the customer promised to pay by a date (optionally for a specific amount). The
    # Collection Assistant's "Record payment promise" action and the Invoice Intelligence drawer's
    # "Payment promised" outcome both go through here. Replacing an already-active, unresolved
    # promise (the customer renegotiated before the old date arrived) is recorded as an explicit
    # correction (kind "outcome_corrected", an existing, already learning-signal-bearing kind) rather
    # than silently overwriting it as a fresh "payment_promise_recorded" — the old promise's
    # on/amount are preserved in that event's metadata, genuinely distinct from a first-time promise.
    def record_payment_promise!(on:, amount: nil, note: nil)
      transaction do
        lock!
        raise InvalidOperation, "not_open" unless open?
        date = on.is_a?(Date) ? on : Date.iso8601(on.to_s)
        # promised_payment_amount is numeric(15,2) too: "10.005" was stored as 10.01 while the event said 10.005.
        value = amount.nil? ? nil : Finance::Receivables::ExactAmount.parse(amount, currency)
        raise InvalidOperation, "invalid_amount" if value && (!value.positive? || value > outstanding)
        correcting = promise_active?
        previous_on = promised_payment_on
        previous_amount = promised_payment_amount
        update!(promised_payment_on: date, promised_payment_amount: value, promise_recorded_on: user.finance_today)
        if correcting
          Finance::ReceivableCollectionEvent.record!(self, "outcome_corrected",
            metadata: {subject: "payment_promise", previous_promised_payment_on: previous_on.iso8601, previous_promised_payment_amount: previous_amount&.to_s,
                       promised_payment_on: date.iso8601, promised_payment_amount: value&.to_s, note: note.to_s.squish.first(200).presence}.compact,
            effective_on: date, source: "user")
        else
          Finance::ReceivableCollectionEvent.record!(self, "payment_promise_recorded",
            metadata: {promised_payment_on: date.iso8601, promised_payment_amount: value&.to_s, note: note.to_s.squish.first(200).presence}.compact,
            effective_on: date, source: "user")
        end
      end
    rescue ArgumentError, TypeError
      raise InvalidOperation, "invalid_amount"
    end

    # Called by the outcome sweep once a promised date has passed with no payment. Never inferred
    # from silence alone before the date arrives.
    def payment_promise_missed!
      transaction do
        lock!
        # Checked under the lock: a second request that read the invoice before the first one finished used to
        # crash on the cleared date.
        raise InvalidOperation, "no_active_promise" unless promise_active?
        promised_on = promised_payment_on
        update!(promised_payment_on: nil, promised_payment_amount: nil, promise_recorded_on: nil)
        Finance::ReceivableCollectionEvent.record!(self, "payment_promise_missed", metadata: {promised_payment_on: promised_on.iso8601},
          effective_on: promised_on, source: "system")
      end
    end

    # Places the invoice on a temporary collection hold (dispute, agreed payment plan, or other) —
    # the Invoice Intelligence drawer's "Disputed / On hold" outcome action.
    def place_on_hold!(reason:, until_date:)
      transaction do
        lock!
        raise InvalidOperation, "not_open" unless open?
        raise InvalidOperation, "invalid_reason" unless HOLD_REASONS.include?(reason)
        date = until_date.is_a?(Date) ? until_date : Date.iso8601(until_date.to_s)
        update!(hold_reason: reason, collection_hold_until: date)
        Finance::ReceivableCollectionEvent.record!(self, "invoice_disputed", metadata: {hold_reason: reason, collection_hold_until: date.iso8601},
          effective_on: user.finance_today, source: "user")
      end
    rescue ArgumentError, TypeError
      raise InvalidOperation, "invalid_date"
    end

    def release_hold!
      transaction do
        lock!
        raise InvalidOperation, "no_active_hold" unless collection_hold_until.present?
        update!(hold_reason: nil, collection_hold_until: nil)
      end
    end

    # Marks every promise whose date has passed with no payment as missed (the daily outcome sweep;
    # see finance:receivables_sweep). Never inferred before the promised date arrives.
    def self.sweep_missed_promises!(user, as_of: user.finance_today)
      missed = 0
      for_user(user).where(status: "open").where.not(promised_payment_on: nil).where(promised_payment_on: ...as_of).find_each do |invoice|
        invoice.payment_promise_missed!
        missed += 1
      end
      missed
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

    # Settles the status from the payment rows (open <-> paid). Never touches a write-off. A paid invoice keeps
    # no hold and no promise (record_payment! records the promise's outcome before this clears the fields; an
    # edit that lowers the amount to what was paid clears them without an outcome event).
    def refresh_status!
      return if written_off?
      if paid_amount >= amount.to_d
        update!(status: "paid", paid_on: payments.map(&:received_on).max, collection_hold_until: nil, hold_reason: nil,
          promised_payment_on: nil, promised_payment_amount: nil, promise_recorded_on: nil)
      elsif status == "paid"
        update!(status: "open", paid_on: nil)
      end
    end

    # A payment was removed (a confirmed match was reversed). An open or paid invoice settles from its payment
    # rows. A written-off invoice owes nothing by definition, so the money that turns out not to have arrived
    # joins the write-off: amount == payments + written_off_amount keeps holding.
    def payment_removed!(removed_amount)
      payments.reset
      if written_off?
        update!(written_off_amount: written_off_amount + removed_amount)
      else
        refresh_status!
      end
    end

    private

    def replay(event, **options)
      case event
      when :payment
        raise InvalidOperation, "not_open" unless open?
        value = Finance::Receivables::ExactAmount.parse(options.fetch(:amount), currency)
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
        self.amount = amount - Finance::Receivables::ExactAmount.parse(options.fetch(:amount), currency)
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

    # written_off_amount is what was owed on the day of the write-off. Changing the invoice amount or currency
    # afterwards left amount != payments + written_off_amount (or tripped the database check with a 500).
    def written_off_amount_is_final
      errors.add(:amount, :invalid) if will_save_change_to_amount?
      errors.add(:currency, :invalid) if will_save_change_to_currency?
    end

    # See Finance::Receivables::ExactAmount. Reads the value as it was assigned, because the decimal type has
    # already rounded `amount` by the time a validation sees it. Runs for every writer that validates, which
    # includes import_histories! (it validates each record before BulkInsert). Stored rows are not re-checked
    # unless the amount or the currency changes.
    def amounts_are_exact
      {amount: new_record? || will_save_change_to_amount? || will_save_change_to_currency?,
       promised_payment_amount: will_save_change_to_promised_payment_amount?}.each do |attribute, check|
        raw = read_attribute_before_type_cast(attribute.to_s)
        next if !check || raw.nil? || (raw.is_a?(String) && raw.blank?)
        next if Finance::Receivables::ExactAmount.exact?(raw, currency)
        errors.add(attribute, :amount_precision, message: I18n.t("billie.receivables.errors.amount_precision"))
      end
    end
  end
end
