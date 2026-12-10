# Be sure to restart your server when you modify this file.

# Configure parameters to be partially matched (e.g. passw matches password) and filtered from the log file.
# Use this to limit dissemination of sensitive information.
# See the ActiveSupport::ParameterFilter documentation for supported notations and behaviors.
Rails.application.config.filter_parameters += [
  :model, :family, :passw, :email, :secret, :token, :_key, :crypt, :salt, :certificate, :otp, :ssn, :cvv, :cvc,
  :file, :description, :current_balance, :content, :rows, :amount, :bank_account, :account_number, :account_last4,
  :code, :state, :credential, :google_uid, :items,
  # A Google sign-in assertion (ClientApi::GoogleAssertion) is a single-use bearer credential. (`id_token` is already
  # covered by :token.)
  :assertion,
  # Transaction search words ("pharmacy", a payee name) describe someone's spending.
  :search, :suggestion,
  # A new Ask Billie question may describe private finances even before the service validates it.
  :question,
  # Typed commands (Finance::CommandsController): the text, merchant phrases and amounts in a plan.
  :plan, :confirmation, :quick_entry,
  # Billie Command (Finance::BillieCommandsController, ClientApi command API): the typed sentence, clarification answers
  # and preview edits ("spent 40 at the pharmacy on my Chase card", account names, amounts) arrive as JSON bodies.
  :input, :answers, :edits,
  # Feature Library preference changes are private account information.
  :mutation_id, :expected_revision, "changes.module_key", "changes.enabled",
  # Manual ledger fields and automation payloads contain private financial context too.
  :entry, :transaction, :recurring_rule, :budget, :dimension, :merchant, :project, :tag, :note, :template, :proposal, :undo,
  # The OCR request envelope and the persisted receipt fields also appear in SQL bind logging.
  :browser_document, :ocr_text, :extraction, :total, :tax, :tip, :discount, :purchased_, :receipt_number, :payment_method, :card_last4,
  # Recognized text also arrives as a list of lines (`receipt.lines[].text`) and as a bare `text` (Shortcut uploads):
  # neither name was covered above, so the words of a receipt reached the request log (OCR Stage H10, finding F1).
  :lines, /\Atext\z/
]
