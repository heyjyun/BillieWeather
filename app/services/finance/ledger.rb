module Finance
  # Manual bookkeeping (finance-domain-spec §2): every create, edit, delete, restore and batch change of
  # an entry goes through here, inside the person's row lock and one database transaction, and writes
  # an audit event with the values before and after (so it can be traced and undone).
  #
  # Kinds: expense, income, refund (linked to the original expense, partial allowed), transfer (two legs
  # plus a link; card_payment when the destination is a credit card or loan), adjustment (moves an
  # account to the balance the person sees). Amounts are typed as positive numbers and stored signed
  # from the account's point of view.
  class Ledger
    class Invalid < StandardError
      attr_reader :codes

      def initialize(codes)
        @codes = Array(codes)
        super(@codes.join(", "))
      end
    end

    MANUAL_KINDS = %w[expense income transfer refund adjustment].freeze
    # Fields of an imported entry a person may change (the amount, date and account are the bank's).
    DISPLAY_FIELDS = %w[description category kind merchant_id project_id note excluded tax_review occurred_at_time].freeze
    AUDITED = %w[booked_on occurred_at_time amount kind category description note bank_account_id merchant_id project_id excluded tax_review deleted_at category_source user_locked_fields].freeze

    attr_reader :user

    def initialize(user)
      @user = user
    end

    def tree
      @tree ||= CategoryTree.new(@user)
    end

    # Many creates as one operation (a large import, Demo Data Studio's library ledger): the person's row
    # lock once instead of once per entry, accounts and merchants read once, and the entries, transfer links
    # and audit events written in a few bulk INSERTs when the block ends. Every entry is still checked as
    # it is created, with the same rules and model validations as #create: a refused entry raises
    # Ledger::Invalid at its own #create call and is not written; the others are. Expense, income, refund
    # (without a refund target), transfer and adjustment entries are deferred; anything else (tags, refund
    # targets, recurring rules) is saved immediately as usual. Returns the block's value.
    def bulk
      return yield if @bulk
      locked do
        @bulk = {entries: [], links: [], audits: [], accounts: {}, dimensions: {}, touch: false}
        Category.with_lookup_cache do
          result = yield
          flush_bulk!
          result
        end
      ensure
        @bulk = nil
      end
    end

    # Creates one manual entry (two legs for a transfer). Returns the entry (the outflow leg for transfers).
    # Every transfer into a `loan` account states how the payment is allocated (financial invariant, docs/handoff/
    # fixed-assets/REPAYMENTS.md § Ledger invariant). An ordinary loan repayment is never silently all principal:
    #   allocated       the principal part of a repayment Financing::RepaymentRecorder split (interest / fees / escrow are
    #                   separate expenses written in the same transaction)
    #   principal_only  the person explicitly designated the whole payment as principal (an extra / early repayment)
    #   gross           the loan account records its own interest and fee charges (statement-style or synthetic data),
    #                   so the full payment reduces a balance that already includes them
    #   restore         an undo puts back exactly what was recorded before (Financing::RepaymentRecorder#undo of a split)
    # Without one of these the transfer is refused ("loan_allocation_required"); the person records it through the
    # Financing Engine (split now, principal-only, or a pending repayment allocated later).
    LOAN_PAYMENT_MODES = %w[allocated principal_only gross restore].freeze

    def create(params = {}, actor: "user", batch_id: nil, origin: "manual", recurring: nil, loan_payment: nil, **attributes)
      p = normalize(params.to_h.merge(attributes))
      locked do
        account = find_account(p[:account_id])
        created = case p[:kind]
        when "transfer"
          to = find_account(p[:to_account_id])
          guard_loan_payment!(to, loan_payment)
          # The chosen mode is recorded in the legs' audit ("loan_payment"), so it stays explicit and reviewable.
          @loan_mode = (to&.account_type == "loan") ? {"loan_payment" => loan_payment.to_s} : {}
          begin
            create_transfer(p, account, to, actor, batch_id, origin, recurring)
          ensure
            @loan_mode = nil
          end
        when "adjustment"
          create_adjustment(p, account, actor, batch_id)
        else
          create_single(p, account, actor, batch_id, origin, recurring)
        end
        if created.persisted?
          apply_standing_tags(group(created).map(&:id))
          created.association(:tags).reset
        end
        created
      end
    end

    # Edits an entry. Manual entries: every field. Imported entries: display fields only.
    def update(entry, params = {}, actor: "user", verify_category: false, loan_payment: nil, **attributes)
      p = normalize(params.to_h.merge(attributes), partial: true)
      @loan_payment = loan_payment
      locked do
        entry = own(entry.id).lock!
        before = snapshot(entry)
        if entry.manual?
          leg = transfer_partner(entry)
          if leg
            update_transfer(entry, leg, p)
          else
            apply_manual(entry, p)
          end
        else
          apply_display(entry, p)
        end
        # Category validation may normalize kind; check relations against the final kind.
        if (entry.settlement_fx.present? || entry.confirmed_fx.present?) && (entry.will_save_change_to_booked_on? || entry.will_save_change_to_amount?)
          raise Invalid, "invalid_entry"
        end
        entry.validate!
        entry.outgoing_links.where(link_type: "refund_of").destroy_all if entry.kind != "refund"
        validate_refund_integrity!(entry)
        entry.lock_fields!(*locked_fields_for(p, entry))
        entry.save!
        if actor == "user" && p.key?(:category) && (verify_category || before["category"] != entry.category)
          ClassificationOutcome.review(@user, entry, tree.node(entry.category)&.id) if before["category_source"] == "ai"
          Knowledge.review(@user, entry, tree)
        end
        Knowledge.invalidate_evidence(@user, entry) if entry.saved_change_to_amount? || entry.saved_change_to_booked_on?
        if actor == "user" && (p.key?(:tag_ids) || p.key?(:tag_names))
          (before.fetch("tag_ids") - entry.tag_ids).each do |id|
            TagRuleApplier.suppress!(user: @user, transaction: entry, tag_id: id)
          end
        end
        audit("update", entry, before, snapshot(entry), actor: actor)
        apply_standing_tags([entry.id, leg&.id].compact)
        entry.association(:tags).reset
        entry
      end
    end

    # Soft delete into the trash (both legs of a transfer).
    def delete(entry, actor: "user", batch_id: nil)
      locked do
        group(own(entry.id)).each do |record|
          next if record.deleted_at
          before = snapshot(record)
          record.update_columns(deleted_at: Time.current, updated_at: Time.current)
          # An entry the bank settled leaves: its settlement is reversed so the bank row counts again (offered back
          # as a suggestion if the entry is restored). Multi-currency-ledger.md §5.
          Settlements::Recorder.release_for_removal!(record, actor: actor, detach_evidence: false) if record.settlement_status.in?(%w[settled partially_settled])
          Knowledge.invalidate_evidence(@user, record)
          audit("delete", record, before, snapshot(record), actor: actor, batch_id: batch_id)
          # A bank row that stood for a receipt's purchase leaves: the receipt entry counts again.
          ReceiptReconciler.new(@user, actor: actor).release_superseded(record)
          Receipt.where(user_id: @user.id, transaction_id: record.id).find_each(&:refresh_status!)
        end
        touch
      end
    end

    def restore(entry, actor: "user")
      locked do
        group(own(entry.id, trashed: true)).each do |record|
          next unless record.deleted_at
          before = snapshot(record)
          record.deleted_at = nil
          validate_refund_integrity!(record)
          record.update_columns(deleted_at: nil, updated_at: Time.current)
          audit("restore", record, before, snapshot(record), actor: actor)
          ReceiptReconciler.new(@user, actor: actor).resupersede(record)
          if TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: record.id).exists?
            record.update_columns(reconciliation_status: "suggested", updated_at: Time.current)
          end
          Receipt.where(user_id: @user.id, transaction_id: record.id).find_each(&:refresh_status!)
        end
        touch
      end
    end

    # Permanently removes a manual entry from the trash. Imported rows stay with their statement.
    def purge(entry, actor: "user")
      locked do
        record = own(entry.id, trashed: true)
        raise Invalid, "not_in_trash" unless record.deleted_at
        raise Invalid, "imported_entry" unless record.manual?
        group(record).each do |item|
          audit("purge", item, snapshot(item), {}, actor: actor)
          item.destroy!
        end
      end
    end

    # Applies one change to many entries: category, project, merchant, tag (added) or delete.
    def batch(ids, change, actor: "user")
      batch_id = SecureRandom.uuid
      entries = Transaction.live.where(user_id: @user.id, id: Array(ids).first(500)).order(:id).to_a
      raise Invalid, "nothing_selected" if entries.empty?
      if change[:action] == "delete"
        entries.each { |entry| delete(entry, actor: actor, batch_id: batch_id) }
        return entries.length
      end
      locked do
        entries.each do |entry|
          entry.lock!
          before = snapshot(entry)
          case change[:action]
          when "category"
            category = known_category!(change[:value])
            next if entry.transfer_like?
            entry.category = category
            entry.lock_fields!("category")
          when "project" then entry.project = change[:value].present? ? @user.finance_projects.find(change[:value]) : nil
          when "merchant" then entry.merchant = change[:value].present? ? @user.finance_merchants.find(change[:value]) : nil
          when "tag"
            tag = @user.finance_tags.find(change[:value])
            entry.tags << tag unless entry.tags.include?(tag)
          else raise Invalid, "unknown_action"
          end
          entry.save!
          if actor == "user" && change[:action] == "category" && before["category"] != entry.category
            ClassificationOutcome.review(@user, entry, tree.node(entry.category)&.id) if before["category_source"] == "ai"
            Knowledge.review(@user, entry, tree, correction_only: true)
          end
          audit("batch_update", entry, before, snapshot(entry), actor: actor, batch_id: batch_id)
        end
        touch
      end
      entries.length
    end

    # Fields an AI categorization may change, recorded so the batch can be undone exactly.
    AI_AUDITED = (AUDITED + %w[category_model]).freeze

    # Applies AI category suggestions as one audited, undoable batch (actor "ai", action "ai_apply").
    # assignments: [{ids: [...], category: "..."}]. Only rows that are still automatic (Uncategorized,
    # category not locked by a person) are touched, so a person's choice is never overwritten.
    # All or nothing: on any error no row and no audit event is written.
    # Returns {updated:, batch_id:} (batch_id is nil when nothing changed).
    def apply_ai_categories(assignments, model: "openai", usage_event_id: nil)
      batch_id = SecureRandom.uuid
      updated = 0
      locked do
        origins = {}
        origin_for = lambda do |id|
          next nil if id.blank?
          origins.fetch(id.to_s) { origins[id.to_s] = @user.ai_usage_events.where(intelligence_layer: "S1", task: Ai::Tasks::CATEGORIZE, status: "ok").find_by(id: id) }
        end
        rows = []
        now = Time.current
        assignments.each do |assignment|
          category = assignment[:category]
          # An assignment may carry its own model and usage event (L4 mixes cached and fresh answers in one batch).
          row_model = assignment[:model].presence || model
          origin = origin_for.call(assignment[:usage_event_id].presence || usage_event_id)
          scope = Categorizer.automatic(@user).where(id: Array(assignment[:ids]))
          entries = scope.lock.order(:id).to_a
          next if entries.empty?
          before = entries.to_h { |entry| [entry.id, ai_snapshot(entry)] }
          attributes = {category: category, category_source: "ai", category_model: row_model, updated_at: now}
          attributes[:tax_review] = true if tree.business?(category)
          ids = entries.map(&:id)
          locked_scope = Transaction.where(user_id: @user.id, id: ids)
          Transaction.sync_kinds_for_category!(locked_scope, category, @user.id)
          updated += locked_scope.update_all(attributes)
          ClassificationOutcome.where(user_id: @user.id, entry_id: ids, current_prediction: true).update_all(current_prediction: false)
          category_id = tree.node(category)&.id
          if origin && category_id
            ClassificationOutcome.insert_all!(ids.map { |id|
              {user_id: @user.id, entry_id: id, usage_event_id: origin.id,
               predicted_category_id: category_id, created_at: now}
            })
          end
          Transaction.where(user_id: @user.id, id: ids).order(:id).each do |entry|
            Knowledge.discover(@user, entry, tree, origin: origin)
            after = ai_snapshot(entry)
            changed = (before[entry.id].keys | after.keys).reject { |key| before[entry.id][key] == after[key] }
            next if changed.empty?
            # Only the changed classification fields are stored: no amounts, dates or descriptions.
            rows << {user_id: @user.id, actor: "ai", action: "ai_apply", subject_type: "Transaction", subject_id: entry.id.to_s,
                     batch_id: batch_id, summary: nil, created_at: now,
                     changes_data: {"before" => before[entry.id].slice(*changed), "after" => after.slice(*changed)}, undo_data: nil}
          end
        end
        AuditEvent.insert_all!(rows) if rows.any?
        touch if updated.positive?
      end
      {updated: updated, batch_id: updated.positive? ? batch_id : nil}
    end

    # Undoes every audited change of one batch (AI apply, batch edit) that has not changed since.
    def undo_batch(batch_id, actor: "user")
      events = AuditEvent.where(user_id: @user.id, batch_id: batch_id).where(subject_type: "Transaction").where.not(action: "ai_undo").order(id: :desc).to_a
      raise Invalid, "nothing_to_undo" if events.empty?
      skipped = 0
      locked do
        events.each do |event|
          entry = Transaction.where(user_id: @user.id).find_by(id: event.subject_id)
          after = event.changes_data["after"] || {}
          if entry.nil? || after.any? { |field, value| current_value(entry, field) != value }
            skipped += 1
            next
          end
          before = snapshot(entry)
          (event.changes_data["before"] || {}).each do |field, value|
            if field == "tag_ids"
              entry.tag_ids = value
            else
              entry.public_send("#{field}=", (field == "deleted_at" && value) ? Time.zone.parse(value) : value)
            end
          end
          validate_refund_integrity!(entry)
          entry.save!(validate: false)
          if event.action == "ai_apply"
            ClassificationOutcome.where(user_id: @user.id, entry_id: entry.id, current_prediction: true).update_all(current_prediction: false)
          end
          audit("ai_undo", entry, before, snapshot(entry), actor: actor, batch_id: batch_id)
        end
        touch
      end
      {undone: events.length - skipped, skipped: skipped}
    end

    # Sets an account to the balance the person sees with an adjustment entry (余额).
    def adjust_balance(account, target, on: @user.finance_today, note: nil)
      target = money!(target, allow_negative: true, allow_zero: true)
      locked do
        account = @user.finance_bank_accounts.find(account.id)
        raise Invalid, "date_invalid" if account.balance_snapshot? && on < account.opening_balance_on
        current = account.balance(as_of: on)
        delta = current.nil? ? target : target - current
        raise Invalid, "no_change" if current && delta.zero?
        if account.balance_pending? || (account.balance_snapshot? && on == account.opening_balance_on)
          account.update!(opening_balance: target, opening_balance_on: on, balance_pending: false, balance_snapshot: true)
          AuditEvent.record!(user: @user, action: "update", subject: account, changes: {before: current&.to_s("F"), balance_confirmed: target.to_s("F"), date: on.iso8601})
          Struct.new(:amount).new(delta)
        else
          create({kind: "adjustment", amount: delta.to_s("F"), booked_on: on.iso8601, account_id: account.id, note: note})
        end
      end
    end

    private

    def guard_loan_payment!(to_account, mode)
      return unless to_account&.account_type == "loan"
      raise Invalid, "loan_allocation_required" unless LOAN_PAYMENT_MODES.include?(mode.to_s)
    end

    def locked(&block)
      @bulk ? yield : User.find(@user.id).with_lock(&block)
    rescue ActiveRecord::RecordInvalid => error
      raise Invalid, error.record.errors.details.flat_map { |field, details| details.map { |d| "#{field}_#{d[:error]}" } }
    rescue ActiveRecord::RecordNotFound
      raise Invalid, "not_found"
    end

    def own(id, trashed: false)
      scope = Transaction.where(user_id: @user.id)
      scope = scope.live unless trashed
      scope.find(id)
    end

    def find_account(id)
      return nil if id.blank?
      return @user.finance_bank_accounts.find(id) unless @bulk
      @bulk[:accounts][id.to_s] ||= @user.finance_bank_accounts.find(id)
    end

    def normalize(params, partial: false)
      p = params.to_h.symbolize_keys
      p[:kind] = p[:kind].to_s if p.key?(:kind)
      p[:kind] = "expense" if !partial && p[:kind].blank?
      p
    end

    def money!(value, allow_negative: false, allow_zero: false)
      amount = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s.strip.delete(","), exception: false)
      raise Invalid, "amount_required" if amount.nil? || !amount.finite?
      raise Invalid, "amount_precision" if amount != amount.round(2)
      raise Invalid, "amount_too_large" if amount.abs >= 10**13
      raise Invalid, "amount_zero" if amount.zero? && !allow_zero
      allow_negative ? amount : amount.abs
    end

    def date!(value)
      value.is_a?(Date) ? value : Date.iso8601(value.to_s)
    rescue Date::Error
      raise Invalid, "date_invalid"
    end

    def known_category!(name)
      name = name.to_s
      raise Invalid, "category_unknown" unless tree.include?(name)
      name
    end

    def validate!(p, account, to_account: nil, refund_of: :unset, account_optional: false)
      codes = Domain.entry_problems(kind: p[:kind], amount: p[:amount], occurred_on: p[:booked_on], account_id: account&.id,
        to_account_id: to_account&.id, category_kind: p[:category].present? ? tree.kind_of(p[:category].to_s) : nil, refund_of: refund_of)
      if account&.currency && (units = Fx::Registry::UNITS[account.currency])
        amount = BigDecimal(p[:amount].to_s.delete(","), exception: false)
        codes << "amount_precision" if amount&.finite? && amount != amount.round(units)
      end
      codes.delete("account_required") if account_optional && account.nil?
      codes << "kind_invalid" unless MANUAL_KINDS.include?(p[:kind]) || p[:kind] == "card_payment"
      raise Invalid, codes.uniq if codes.any?
    end

    def dimensions(p)
      merchant = if p[:merchant_id].present? then @user.finance_merchants.find(p[:merchant_id])
      elsif p[:merchant_name].present? then find_or_create_dimension(Merchant, p[:merchant_name])
      end
      project = p[:project_id].present? ? @user.finance_projects.find(p[:project_id]) : nil
      tags = Array(p[:tag_ids]).compact_blank.map { |id| @user.finance_tags.find(id) }
      tags += p[:tag_names].to_s.split(/[,，]/).map(&:squish).compact_blank.map { |name| find_or_create_dimension(Tag, name) }
      {merchant: merchant, project: project, tags: tags.uniq}
    end

    def find_or_create_dimension(model, name)
      name = name.to_s.squish.first(60)
      return @bulk[:dimensions][[model.name, name.downcase]] ||= find_or_create_dimension_now(model, name) if @bulk
      find_or_create_dimension_now(model, name)
    end

    def find_or_create_dimension_now(model, name)
      model.where(user_id: @user.id).where("lower(name) = ?", name.downcase).first || model.create!(user: @user, name: name).tap do |record|
        audit("create", record, {}, {"name" => record.name})
      end
    end

    def create_single(p, account, actor, batch_id, origin, recurring)
      refund_target = (p[:kind] == "refund" && p[:refund_of_id].present?) ? own(p[:refund_of_id]) : nil
      refund_info = if p[:kind] != "refund" then :unset
      elsif refund_target then {amount: refund_target.amount, refunded: refunded_total(refund_target)}
      end
      # An entry recorded from a receipt may not know the account yet (the bank row will).
      validate!(p, account, refund_of: (p[:kind] == "refund" && p[:refund_of_id].present?) ? refund_info : :unset, account_optional: origin == "receipt")
      raise Invalid, "refund_target_invalid" if refund_target && !%w[expense].include?(refund_target.kind)
      if refund_target && account && refund_target.denominated_currency != account.currency
        raise Invalid, "refund_target_invalid"
      end
      amount = Domain.signed_amount(p[:kind], money!(p[:amount]))
      category = p[:category].presence || refund_target&.category || Transaction::UNCATEGORIZED
      known_category!(category)
      category = Transaction::UNCATEGORIZED if tree.kind_of(category) == "transfer"
      dims = dimensions(p)
      entry = Transaction.new(user: @user, bank_account: account, entry_origin: origin, kind: p[:kind], amount: amount,
        booked_on: date!(p[:booked_on]), occurred_at_time: p[:occurred_at_time].presence, category: category,
        description: description_for(p, dims[:merchant], category), note: p[:note].presence, merchant: dims[:merchant] || refund_target&.merchant,
        project: dims[:project] || refund_target&.project, category_source: (origin == "receipt") ? (p[:category_source].presence_in(%w[user auto]) || "auto") : "user",
        tax_review: tree.business?(category), recurring_rule: recurring&.first, recurring_on: recurring&.last)
      # A person typed these; a receipt entry's category may be an automatic suggestion (only a person's choice is locked).
      entry.user_locked_fields = (origin == "receipt" && entry.category_source != "user") ? [] : %w[category kind]
      entry.tags = dims[:tags]
      if @bulk && !refund_target && dims[:tags].empty? && recurring.nil?
        entry.validate!
        return defer(entry, actor: actor, batch_id: batch_id)
      end
      entry.save!
      if refund_target
        TransactionLink.create!(user: @user, link_type: "refund_of", from_transaction: entry, to_transaction: refund_target, amount: amount.abs, status: "confirmed", decided_by: "user")
      end
      audit("create", entry, {}, snapshot(entry), actor: actor, batch_id: batch_id)
      touch
      entry
    end

    def create_transfer(p, from, to, actor, batch_id, origin, recurring)
      validate!(p.merge(category: nil), from, to_account: to)
      amount = money!(p[:amount])
      kind = Domain.transfer_kind(to.account_type)
      dims = dimensions(p)
      date = date!(p[:booked_on])
      received, details = transfer_amounts(from, to, amount, p)
      build = (@bulk && recurring.nil?) ? Transaction.method(:new) : Transaction.method(:create!)
      legs = [[from, -amount], [to, received]].map do |account, signed|
        build.call(user: @user, bank_account: account, entry_origin: origin, kind: kind, amount: signed, booked_on: date,
          occurred_at_time: p[:occurred_at_time].presence, category: tree.transfer_category(p[:category]), category_source: "user", note: p[:note].presence,
          description: p[:description].presence || transfer_description(from, to), project: dims[:project], user_locked_fields: %w[kind],
          recurring_rule: recurring&.first, recurring_on: recurring&.last)
      end
      if legs[0].new_record?
        legs.each(&:validate!)
        link = TransactionLink.new(user: @user, link_type: kind, from_transaction: legs[0], to_transaction: legs[1], status: "confirmed", decided_by: "user", fx_details: details)
        link.validate!
        @bulk[:links] << link
        legs.each { |leg| defer(leg, actor: actor, batch_id: batch_id) }
        @bulk[:audits].last(2).each { |audit_row| audit_row[1].merge!(@loan_mode) } if @loan_mode.present?
        return legs[0]
      end
      TransactionLink.create!(user: @user, link_type: kind, from_transaction: legs[0], to_transaction: legs[1], status: "confirmed", decided_by: "user", fx_details: details)
      legs.each { |leg| audit("create", leg, {}, snapshot(leg).merge(@loan_mode || {}), actor: actor, batch_id: batch_id) }
      touch
      legs[0]
    end

    # The source leg includes the fee. The exchange rate applies to the principal.
    def transfer_amounts(from, to, amount, params)
      raise Invalid, "invalid_entry" unless [from.currency, to.currency].all? { |c| Fx::Registry::UNITS.key?(c) }
      return [amount, nil] if from.currency == to.currency && params[:destination_amount].blank? && params[:fee].blank?
      fee = params[:fee].present? ? money!(params[:fee], allow_zero: true, allow_negative: true) : 0.to_d
      raise Invalid, "invalid_entry" unless fee >= 0 && fee < amount
      received = params[:destination_amount].present? ? money!(params[:destination_amount], allow_negative: true) : nil
      received ||= amount - fee if from.currency == to.currency
      raise Invalid, "invalid_entry" unless received&.positive?
      raise Invalid, "amount_precision" unless fee == fee.round(Fx::Registry::UNITS.fetch(from.currency)) &&
        received == received.round(Fx::Registry::UNITS.fetch(to.currency))
      raise Invalid, "invalid_entry" if from.currency == to.currency && received != amount - fee
      rate = Fx::Registry.fixed(received.to_r / (amount - fee).to_r, 20)
      [received, {source_currency: from.currency, destination_currency: to.currency, source_amount: amount.to_s("F"),
                  destination_amount: received.to_s("F"), fee: fee.to_s("F"), fee_currency: from.currency, actual_rate: rate}]
    end

    def create_adjustment(p, account, actor, batch_id)
      validate!(p.merge(category: nil), account)
      amount = money!(p[:amount], allow_negative: true)
      entry = (@bulk ? Transaction.method(:new) : Transaction.method(:create!)).call(user: @user, bank_account: account, entry_origin: "manual", kind: "adjustment", amount: amount,
        booked_on: date!(p[:booked_on]), category: tree.transfer_category, category_source: "user", note: p[:note].presence,
        description: p[:description].presence || I18n.t("billie.ledger.kinds.adjustment"), user_locked_fields: %w[kind])
      if entry.new_record?
        entry.validate!
        return defer(entry, actor: actor, batch_id: batch_id)
      end
      audit("create", entry, {}, snapshot(entry), actor: actor, batch_id: batch_id)
      touch
      entry
    end

    def apply_manual(entry, p)
      kind = p[:kind].presence || entry.kind
      account = p.key?(:account_id) ? find_account(p[:account_id]) : entry.bank_account
      typed = p.key?(:amount) ? money!(p[:amount], allow_negative: kind == "adjustment") : entry.amount.abs
      date = p.key?(:booked_on) ? date!(p[:booked_on]) : entry.booked_on
      category = p.key?(:category) ? known_category!(p[:category]) : entry.category
      if Transaction::TRANSFER_LIKE.include?(kind)
        category = tree.transfer_category(category)
      else
        category = Transaction::UNCATEGORIZED if tree.kind_of(category) == "transfer"
        validate!({kind: kind, amount: typed.to_s("F"), booked_on: date.iso8601, category: category}, account)
      end
      if kind == "refund" && (link = entry.outgoing_links.find_by(link_type: "refund_of"))
        cap = Domain.refundable(link.to_transaction.amount, [refunded_total(link.to_transaction) - link.amount.to_d])
        raise Invalid, "refund_too_large" if typed > cap
        link.update!(amount: typed)
      end
      raise Invalid, "invalid_entry" if entry.source_currency.present? && account && entry.source_currency != account.currency
      entry.assign_attributes(kind: kind, bank_account: account, booked_on: date, category: category,
        amount: (kind == "adjustment") ? typed : Domain.signed_amount(kind, typed))
      apply_common(entry, p)
    end

    def update_transfer(entry, leg, p)
      from, to = entry.amount.negative? ? [entry, leg] : [leg, entry]
      amount = p.key?(:amount) ? money!(p[:amount]) : from.amount.abs
      date = p.key?(:booked_on) ? date!(p[:booked_on]) : from.booked_on
      from_account = p[:account_id].present? ? find_account(p[:account_id]) : from.bank_account
      to_account = p[:to_account_id].present? ? find_account(p[:to_account_id]) : to.bank_account
      raise Invalid, "accounts_same" if from_account == to_account
      # Changing what a transfer pays into a loan (amount, accounts) is a loan-payment allocation decision too.
      changes_loan = amount != from.amount.abs || from_account != from.bank_account || to_account != to.bank_account
      guard_loan_payment!(to_account, @loan_payment) if changes_loan && (to_account.account_type == "loan" || to.bank_account&.account_type == "loan")
      link = TransactionLink.find_by!(user_id: @user.id, from_transaction_id: from.id, to_transaction_id: to.id, link_type: %w[transfer card_payment])
      raise Invalid, "invalid_entry" if [from, to].zip([from_account, to_account]).any? { |record, account| record.source_currency && record.source_currency != account.currency }
      existing = (link.fx_details || {}).symbolize_keys.slice(:destination_amount, :fee)
      received, details = transfer_amounts(from_account, to_account, amount, existing.merge(p))
      kind = Domain.transfer_kind(to_account.account_type)
      leg_before = snapshot(leg)
      from.assign_attributes(bank_account: from_account, amount: -amount, booked_on: date, kind: kind)
      to.assign_attributes(bank_account: to_account, amount: received, booked_on: date, kind: kind)
      [from, to].each { |record| apply_common(record, p.except(:merchant_id, :merchant_name)) }
      leg.save!
      link.assign_attributes(link_type: kind, fx_details: details, from_transaction: from, to_transaction: to)
      link.save!
      audit("update", leg, leg_before, snapshot(leg).merge((changes_loan && @loan_payment) ? {"loan_payment" => @loan_payment.to_s} : {}))
    end

    def apply_display(entry, p)
      if p.key?(:category)
        entry.category = known_category!(p[:category])
      end
      if p[:kind].present? && p[:kind] != entry.kind
        raise Invalid, "kind_invalid" unless Transaction::KINDS.include?(p[:kind])
        entry.kind = p[:kind]
        entry.category = tree.transfer_category(entry.category) if entry.transfer_like?
        entry.category = Transaction::UNCATEGORIZED if !entry.transfer_like? && tree.kind_of(entry.category) == "transfer"
      end
      apply_common(entry, p)
    end

    def apply_common(entry, p)
      entry.description = p[:description].to_s.squish.first(500) if p[:description].present?
      entry.note = p[:note].presence if p.key?(:note)
      entry.occurred_at_time = p[:occurred_at_time].presence if p.key?(:occurred_at_time)
      %i[excluded tax_review].each { |flag| entry.public_send("#{flag}=", ActiveModel::Type::Boolean.new.cast(p[flag]) || false) if p.key?(flag) }
      if p.key?(:merchant_id) || p.key?(:merchant_name) || p.key?(:project_id) || p.key?(:tag_ids) || p.key?(:tag_names)
        dims = dimensions(p)
        entry.merchant = dims[:merchant] if p.key?(:merchant_id) || p.key?(:merchant_name)
        entry.project = dims[:project] if p.key?(:project_id)
        entry.tags = dims[:tags] if p.key?(:tag_ids) || p.key?(:tag_names)
      end
      entry.category_source = "user" if entry.will_save_change_to_category?
    end

    def locked_fields_for(p, entry)
      fields = []
      fields << "category" if entry.will_save_change_to_category? || p.key?(:category)
      fields << "kind" if entry.will_save_change_to_kind?
      fields << "description" if entry.will_save_change_to_description?
      fields << "excluded" if entry.will_save_change_to_excluded?
      fields << "merchant" if entry.will_save_change_to_merchant_id?
      fields << "project" if entry.will_save_change_to_project_id?
      fields << "account" if entry.will_save_change_to_bank_account_id?
      fields
    end

    def refunded_total(expense)
      TransactionLink.confirmed.joins(:from_transaction).where(link_type: "refund_of", to_transaction_id: expense.id, finance_transactions: {deleted_at: nil, superseded_by_id: nil}).sum("finance_transactions.amount")
    end

    # Creation is only one way the cap can change: restoring a trashed refund and reducing or
    # reclassifying its expense must satisfy the same invariant, under the same per-user lock.
    def validate_refund_integrity!(entry)
      received = refunded_total(entry)
      if received.positive? && (entry.kind != "expense" || entry.amount >= 0 || received > -entry.amount)
        raise Invalid, "refund_too_large"
      end
      return if entry.deleted_at || entry.kind != "refund"
      entry.outgoing_links.confirmed.where(link_type: "refund_of").each do |link|
        target = link.to_transaction
        other_refunds = TransactionLink.confirmed.joins(:from_transaction).where(link_type: "refund_of", to_transaction_id: target.id,
          finance_transactions: {deleted_at: nil, superseded_by_id: nil}).where.not(from_transaction_id: entry.id).sum("finance_transactions.amount")
        if target.kind != "expense" || entry.amount <= 0 || other_refunds + entry.amount > -target.amount
          raise Invalid, "refund_too_large"
        end
      end
    end

    def transfer_partner(entry)
      return nil unless %w[transfer card_payment].include?(entry.kind)
      link = TransactionLink.where(user_id: @user.id, link_type: %w[transfer card_payment]).where("from_transaction_id = :id OR to_transaction_id = :id", id: entry.id).first
      return nil unless link
      other_id = (link.from_transaction_id == entry.id) ? link.to_transaction_id : link.from_transaction_id
      other_id && Transaction.where(user_id: @user.id).find_by(id: other_id)
    end

    # An entry plus the other leg of its manual transfer (deleted and restored together).
    def group(entry)
      partner = entry.manual? ? transfer_partner(entry) : nil
      [entry, partner].compact
    end

    def description_for(p, merchant, category)
      p[:description].to_s.squish.presence || merchant&.name || DefaultCategories.label(category)
    end

    def transfer_description(from, to)
      "#{from.display_name} → #{to.display_name}"
    end

    def snapshot(entry)
      return {} unless entry.respond_to?(:attributes)
      values = entry.attributes.slice(*AUDITED).transform_values { |value| comparable(value) }
      values["tag_ids"] = entry.tag_ids.sort if entry.is_a?(Transaction)
      values
    end

    def ai_snapshot(entry)
      entry.attributes.slice(*AI_AUDITED).transform_values { |value| comparable(value) }
    end

    def current_value(entry, field)
      (field == "tag_ids") ? entry.tag_ids.sort : comparable(entry.public_send(field))
    end

    def comparable(value)
      case value
      when BigDecimal then value.to_s("F")
      when Date then value.iso8601
      when Time, ActiveSupport::TimeWithZone then value.utc.iso8601
      else value
      end
    end

    def audit(action, record, before, after, actor: "user", batch_id: nil)
      changed = (before.keys | after.keys).reject { |key| before[key] == after[key] }
      AuditEvent.record!(user: @user, action: action, subject: record, actor: actor, batch_id: batch_id,
        summary: record.try(:description) || record.try(:name),
        changes: {"before" => before.slice(*changed), "after" => after.slice(*changed)})
    end

    def touch
      return @bulk[:touch] = true if @bulk
      Profile.where(user_id: @user.id).touch_all
    end

    # A validated, not yet written entry of #bulk, with the audit event #create would record for it.
    def defer(entry, actor:, batch_id:)
      @bulk[:entries] << entry
      # The "after" values #audit records for a create (before is empty, so unset fields are left out).
      @bulk[:audits] << [entry, snapshot(entry).reject { |_, value| value.nil? }, actor, batch_id]
      @bulk[:touch] = true
      entry
    end

    def apply_standing_tags(ids)
      TagRuleApplier.apply!(user: @user, scope: Transaction.live.where(user_id: @user.id, id: ids))
    end

    def flush_bulk!
      BulkInsert.insert!(@bulk[:entries])
      @bulk[:links].each do |link|
        link.from_transaction_id = link.from_transaction.id
        link.to_transaction_id = link.to_transaction&.id
      end
      BulkInsert.insert!(@bulk[:links])
      now = Time.current
      events = @bulk[:audits].map do |entry, after, actor, batch_id|
        AuditEvent.new(user: @user, actor: actor, action: "create", subject_type: entry.class.name.demodulize, subject_id: entry.id.to_s,
          changes_data: {"before" => {}, "after" => after}, summary: entry.description&.to_s&.first(300), batch_id: batch_id, created_at: now).tap(&:validate!)
      end
      BulkInsert.insert!(events)
      apply_standing_tags(@bulk[:entries].map(&:id)) if @bulk[:entries].any?
      Profile.where(user_id: @user.id).touch_all if @bulk[:touch]
    end
  end
end
