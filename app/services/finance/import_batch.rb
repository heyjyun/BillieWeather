module Finance
  # One complete import of many statements for one person (Demo Data Studio's library import: about 400
  # monthly statements). Without it every statement repeated the same per-person work, and the clean-up after
  # each one re-read every row imported so far, so the import grew quadratically and paid a database round
  # trip (about 21 ms in Production) for every repeated read.
  #
  # Inside a batch, Finance::StatementImporter and Finance::ImportPlan reuse, for this person only:
  #   - the row lock and the currency check (taken once, by #lock!);
  #   - one Categorizer (merchant rules, category tree, learned knowledge) and one CategoryTree. None of
  #     them changes during an import: imports never write merchant rules, categories or knowledge;
  #   - the stored rows DuplicateDetector compares with, read once per account and extended with every
  #     row this batch inserts, so a later statement is still checked against an earlier one;
  #   - the statement checksums already stored (a repeated file still takes the normal refresh path);
  #   - whether any receipt is waiting for its bank row (imports never create receipts);
  #   - the S0 usage counters, recorded once.
  # Recategorizing older Uncategorized rows and BalanceSync run once in #finish!, not after every
  # statement. Both only read the final state (rules, categories and statements), so running them once at
  # the end leaves exactly the rows, categories and balance that running them after every statement left.
  #
  # Use inside one database transaction that the caller owns. Ownership: every read is scoped to `user`.
  class ImportBatch
    attr_reader :user, :statements, :rows

    def initialize(user:)
      @user = user
      @stored = {}
      @statements = 0
      @rows = 0
      @usage = Hash.new(0)
      @finished = false
    end

    # The person's row lock, once for the whole batch (StatementImporter took it per statement).
    def lock!
      return if @locked
      raise ArgumentError, "an import batch needs the caller's transaction" unless ActiveRecord::Base.connection.transaction_open?
      @user.lock!
      @locked = true
    end

    def locked? = !!@locked

    # The profile currency check, once per currency.
    def profile_for(currency)
      @profiles ||= {}
      @profiles[currency] ||= Profile.find_or_create_by!(user_id: @user.id) { |record| record.currency = currency }
    end

    def categorizer = @categorizer ||= Categorizer.new(user: @user)

    def tree = categorizer.tree

    def known_checksum?(sha256)
      @checksums ||= Statement.where(user_id: @user.id).pluck(:sha256).to_set
      @checksums.include?(sha256)
    end

    def open_receipts?
      @open_receipts = Receipt.where(user_id: @user.id, status: Receipt::OPEN_STATUSES).exists? if @open_receipts.nil?
      @open_receipts
    end

    # The rows DuplicateDetector.stored_rows would read for this account and date range.
    def stored_rows(account_id, dates)
      rows = (@stored[account_id] ||= DuplicateDetector.stored_rows(@user, account_id: account_id).sort_by { |row| row[:id] })
      dates ? rows.select { |row| dates.cover?(row[:date]) } : rows
    end

    # After ImportPlan#insert!: the new rows join the stored rows of their account (and of the
    # unknown-account candidates every account reads), and the statement's checksum is known.
    def inserted!(statement, plan_rows, ids)
      @statements += 1
      @rows += ids.length
      @checksums&.add(statement.sha256)
      plan_rows.zip(ids).each do |row, id|
        stored = {id: id, account: row[:bank_account_id], date: row[:booked_on], amount: row[:amount],
                  description: row[:original_description] || row[:description], reference: nil}
        @stored.each do |account_id, list|
          list << stored if account_id.nil? || stored[:account].nil? || stored[:account] == account_id
        end
      end
    end

    def record_s0(decisions:, learned:, abstained:)
      @usage[:decisions] += decisions
      @usage[:learned] += learned
      @usage[:abstained] += abstained
    end

    # The follow-up StatementImporter ran after every statement, once for the batch.
    # `follow_up: false`: one committed part of a larger import (DemoStudio::LibraryImporter commits its
    # statements in steps); the last part runs the follow-up for all of them.
    def finish!(follow_up: true)
      return if @finished
      Ai::UsageMeter.record_s0!(@user, decisions: @usage[:decisions], learned: @usage[:learned], abstained: @usage[:abstained]) if @usage.values.any?(&:positive?)
      StatementImporter.finish_import!(@user) if follow_up
      @finished = true
    end
  end
end
