module Finance
  # How a batch of parsed statement rows becomes entries (every import path uses it: CSV, reviewed PDF,
  # a statement sent from a device):
  #   1. classify each row's kind with the account type (EntryClassifier): a refund or a card
  #      repayment on a credit card is never income;
  #   2. compare with what is already stored for the same account (DuplicateDetector): automatic
  #      duplicates are skipped, possible duplicates are kept and linked for a person to decide;
  #   3. insert in bulk with provenance (original_description, kind, account, origin);
  #   4. match the new rows against captured receipts (ReceiptReconciler#after_import).
  # Call inside the caller's per-user lock and database transaction.
  class ImportPlan
    attr_reader :rows, :skipped, :flagged

    # `categorizer`: re-decides the category of rows whose category did not come from the file once the
    # account type is known (money in on a credit card is a refund or a repayment, not Income).
    # `batch` (Finance::ImportBatch): one statement of a larger import; the tree, stored rows, receipt check and
    # usage counters come from the batch instead of being read again for every statement.
    def initialize(user:, rows:, bank_account: nil, origin: "import", category_source: "auto", dedupe: true, categorizer: nil, batch: nil)
      @user = user
      @batch = batch
      @bank_account = bank_account
      @origin = origin
      @dates = rows.map { |row| row[:booked_on] }.minmax.then { |first, last| first..last } unless rows.empty?
      account_type = bank_account&.account_type
      # SEM-1 (ADR-009): the person's own accounts as the semantic rules see them. Read only when a V3 flag that uses it is on,
      # so with every flag off an import makes no extra query and nothing about it changes.
      account_context = (categorizer && SemanticsV3.enabled?("semv3_loan_labels")) ? AccountContext.for_user(user, account: bank_account) : nil
      tree = batch ? batch.tree : CategoryTree.new(user)
      verdicts = dedupe ? DuplicateDetector.call(stored_rows, rows.map { |row| detector_row(row) }) : rows.map { nil }
      @s0_abstained = 0
      @s0_decisions = 0
      @learned_decisions = 0
      @rows = []
      @skipped = 0
      @flagged = []
      rows.zip(verdicts).each do |row, verdict|
        if verdict&.result == "duplicate"
          @skipped += 1
          next
        end
        from_file = row[:file_category]
        row = row.except(:file_category)
        if categorizer && !from_file
          category = Ai::Router.classification(categorizer, description: row[:description], amount: row[:amount], account_type: account_type, account_context: account_context).category
          @s0_abstained += 1 if category == Transaction::UNCATEGORIZED
          @s0_decisions += 1 unless category == Transaction::UNCATEGORIZED
          @learned_decisions += 1 if categorizer.knowledge_hit
          row = row.merge(category: category)
          row = row.merge(category_model: "baie-s0", category_source: "rule") if categorizer.knowledge_hit
        end
        source = row[:category_source] || (from_file ? "file" : category_source)
        kind, category = EntryClassifier.classify(description: row[:description], amount: row[:amount], account_type: account_type,
          category: row[:category], user_id: user.id, tree: tree)
        # Device transfers already carry the person's explicit classification and bank evidence.
        kind = row[:kind] || kind
        category = Transaction.category_for_kind(kind, row[:category] || category, tree: tree)
        row = row.reverse_merge(category_model: nil)
        @rows << row.merge(kind: kind, category: category, original_description: row[:original_description] || row[:description], entry_origin: origin,
          category_source: source, bank_account_id: bank_account&.id,
          tax_review: row[:tax_review] || tree.business?(category), excluded: row[:excluded] || false)
        @flagged << [@rows.length - 1, verdict.of] if verdict&.result == "review"
      end
    end

    def empty?
      @rows.empty?
    end

    # Inserts the planned rows for `statement` and records suggested duplicate links. Returns the new ids.
    def insert!(statement, settle: true)
      now = Time.current
      ids = []
      @rows.each_slice(500) do |batch|
        result = Transaction.insert_all!(batch.map do |attributes|
          attributes.merge(user_id: @user.id, statement_id: statement&.id, created_at: now, updated_at: now)
        end, returning: [:id])
        ids.concat(result.rows.flatten)
      end
      if @batch
        @batch.record_s0(decisions: @s0_decisions, learned: @learned_decisions, abstained: @s0_abstained)
      else
        Ai::UsageMeter.record_s0!(@user, decisions: @s0_decisions, learned: @learned_decisions, abstained: @s0_abstained)
      end
      @flagged.each do |index, existing_id|
        TransactionLink.create!(user: @user, link_type: "duplicate_of", from_transaction_id: ids[index], to_transaction_id: existing_id,
          status: "suggested", decided_by: "auto")
      end
      # A versioned restore carries its own settlement and review decisions.
      reconcile_import!(ids) if settle && ids.any?
      @batch&.inserted!(statement, @rows, ids)
      ids
    end

    private

    def reconcile_import!(ids)
      # Deduplicate against receipts (one purchase, one entry): bank rows that arrive for purchases already
      # captured from a receipt are matched; exact matches set the receipt entry aside, others wait for a person.
      open_receipts = @batch ? @batch.open_receipts? : Receipt.where(user_id: @user.id, status: Receipt::OPEN_STATUSES).exists?
      ReceiptReconciler.new(@user, actor: "import").after_import(ids) if open_receipts
      # Entries awaiting the bank's settlement (foreign-currency purchases recorded before the statement) get their
      # confirmed settlement attached instead of a second expense (docs/architecture/multi-currency-ledger.md §5).
      # Entries a person typed in the account's own currency are offered for matching with the bank's row (PWA-028).
      if Settlements::Reconciler.candidates?(@user, account_id: @bank_account&.id)
        Settlements::Reconciler.new(@user, actor: "import").after_import(ids)
      end
    end

    def stored_rows
      return @batch.stored_rows(@bank_account&.id, @dates) if @batch
      DuplicateDetector.stored_rows(@user, dates: @dates, account_id: @bank_account&.id)
    end

    def detector_row(row)
      {account: @bank_account&.id, date: row[:booked_on], amount: row[:amount], description: row[:original_description] || row[:description], reference: nil}
    end
  end
end
