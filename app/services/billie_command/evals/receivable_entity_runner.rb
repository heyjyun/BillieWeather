module BillieCommand
  module Evals
    module ReceivableEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/receivable_entities/v1")

      module_function

      def run(tools_by_book:, invoices:, customers:)
        raise ArgumentError, "synthetic test environment required" unless Rails.env.test?
        cases = EntityCorpus.validate!(ROOT.join("candidate.jsonl").each_line.map { |line| JSON.parse(line) }, expected_split: "candidate")
        failures = ActiveRecord::Base.while_preventing_writes do
          cases.filter_map do |entry|
            raise ArgumentError, "unexpected invoice case" unless entry.entity_kind == "receivable_invoice" && entry.stage == "record_resolution"
            invoice_ref, customer_ref = entry.text.split
            args = {"invoice_id" => invoices.fetch(invoice_ref).id}
            args["customer_id"] = customers.fetch(customer_ref).id if customer_ref
            data = tools_by_book.fetch(entry.book_id).call("billie_receivables_risk", args).fetch(:data)
            expected = entry.expect
            expected_ids = []
            if expected.status == "found"
              invoice = invoices.fetch(expected.ref)
              # Settled invoices (paid or written off) match their id but are not open.
              expected_ids << invoice.id unless %w[paid written_off].include?(invoice.status)
              next entry.id unless args.fetch("invoice_id") == invoice.id
            end
            correct = data[:matched] == (expected.status == "found") && data.fetch(:invoices).pluck(:id) == expected_ids &&
              data.fetch(:open_invoice_count) == expected_ids.size
            entry.id unless correct
          end
        end
        {version: "billie-receivable-entity-eval/1", split: "candidate", cases: cases.size, correct: cases.size - failures.size, failures: failures}
      end
    end
  end
end
