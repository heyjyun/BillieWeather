module Finance
  # Automatic categorization. No external service and no data leaves the app:
  #   1. rules this person taught us by correcting a transaction (Finance::MerchantRule),
  #   2. built-in transfer detection, positive amounts as income,
  #   3. built-in merchant and keyword lists,
  #   4. otherwise "Uncategorized".
  # Steps 2 and 3 decide a default category key (docs/architecture/category-hierarchy.md); the key
  # becomes the person's current name for it (Finance::CategoryTree#name_for_key), falling back to
  # the parent key and then to Uncategorized when they deleted it.
  class Categorizer
    def self.words(*list)
      /\b(?:#{list.map { |word| Regexp.escape(word) }.join("|")})\b/i
    end

    # Like `words`, but the words of a phrase may be separated by spaces and punctuation, as banks
    # print them: "PAYMENT - THANK YOU", "ONLINE PAYMENT, THANK YOU".
    PHRASE_GAP = '[\s.,;:/_*#·\-–—]+' # same set as finance-core's categorizer.ts

    def self.phrases(*list)
      /\b(?:#{list.map { |phrase| phrase.split.map { |word| Regexp.escape(word) }.join(PHRASE_GAP) }.join("|")})\b/i
    end

    # Transfers are left out of income/spending totals, so keep this list narrow: wrongly
    # calling a real payment a transfer would silently hide it from the totals.
    TRANSFERS = phrases("transfer", "payment thank you", "credit card payment", "opening balance", "balance forward")

    # Order matters: the first match wins, so more specific lists come first
    # (for example "uber eats" is Food, not Transport; "amazon web services" is Business, not Shopping).
    RULES = {
      "housing" => words("rent", "mortgage", "property management", "hoa", "landlord", "apartment", "lease", "home insurance", "renters insurance", "homeowners"),
      # "uber eats" as a phrase: card statements print "UBER *EATS" / "UBER   *EATS", which a plain word list misses
      # and the next list would file under Transport ("uber").
      "food" => Regexp.union(phrases("uber eats"), words("grocery", "groceries", "supermarket", "restaurant", "coffee", "cafe", "dining", "whole foods", "trader joe", "starbucks",
        "kroger", "safeway", "aldi", "publix", "wegmans", "costco wholesale", "mcdonald", "burger king", "wendy", "taco bell", "chipotle", "domino", "pizza",
        "kfc", "dunkin", "panera", "doordash", "grubhub", "ubereats", "instacart", "bakery", "bistro", "diner", "sushi", "deli", "boba", "bar & grill",
        "7-eleven", "food", "kitchen", "tea house", "noodle", "ramen", "taqueria")),
      "transport" => words("uber", "lyft", "transit", "metro", "parking", "fuel", "gas station", "shell", "exxon", "chevron", "bp", "mobil", "ventra", "cta", "mta",
        "amtrak", "airlines", "airways", "airline", "southwest", "jetblue", "toll", "ezpass", "e-zpass", "zipcar", "car wash", "auto repair", "dmv", "greyhound", "bus"),
      "utilities" => words("electric", "electricity", "water bill", "internet", "utility", "utilities", "comcast", "verizon", "at&t", "phone bill",
        "xfinity", "spectrum", "t-mobile", "tmobile", "sewer", "waste management", "trash", "natural gas", "gas bill", "comed", "pg&e", "wireless", "cable"),
      "health" => words("pharmacy", "medical", "doctor", "hospital", "dental", "cvs", "walgreens", "rite aid", "clinic", "urgent care", "optical", "vision",
        "therapy", "labcorp", "quest diagnostics", "health insurance", "gym", "fitness", "yoga", "planet fitness", "dentist", "physician"),
      # Kept to the template's original list. Many tools (cloud, design, AI) are as likely to be
      # personal as business, so those are left for the person to decide and remember.
      "business" => words("office supplies", "software", "adobe", "notion", "github", "hosting", "business insurance"),
      # Matched before Shopping so an AWS bill is not filed as Amazon shopping; it stays Uncategorized.
      nil => words("aws", "amazon web services"),
      "shopping" => words("amazon", "target", "walmart", "shopping", "clothing", "apparel", "ebay", "etsy", "best buy", "home depot", "lowe's", "ikea", "nike",
        "adidas", "zara", "h&m", "uniqlo", "macy", "nordstrom", "costco", "apple store", "apple.com", "store", "mart", "outlet", "boutique")
    }.freeze

    # Subcategory rules (default-category child keys, schema/default-categories.json). A person's budgets and
    # reports work per subcategory, so where a description names the kind of spending precisely it is filed
    # there; the subcategory rolls up to its parent in every report. Each list is checked just before its
    # parent's list (ORDERED_RULES), so the order between parents above is unchanged.
    LEAF_RULES = {
      # Wholesalers that sell only to businesses (their names would otherwise read as food or shopping).
      "business.office" => words("office supplies", "office depot", "officemax", "staples", "restaurant depot", "webstaurantstore",
        "costco business", "coworking", "packaging supply"),
      "housing.rent" => Regexp.union(words("rent", "landlord", "apartments"), phrases("resident pmt", "resident payment", "rent payment")),
      "food.takeout" => Regexp.union(phrases("uber eats"), words("ubereats", "doordash", "grubhub", "postmates", "seamless", "deliveroo", "just eat")),
      # Coffee shops and tea/boba houses: checked before "food.restaurants" and the "food" parent (Starbucks and
      # similar chains would otherwise fall through to the generic "Food & dining" root, never this subcategory).
      "food.coffee" => words("starbucks", "coffee", "cafe", "café", "dunkin", "dunkin donuts", "peet's coffee", "peets coffee", "costa coffee",
        "tim hortons", "caribou coffee", "philz coffee", "blue bottle coffee", "la colombe", "dutch bros", "tea house", "boba", "bubble tea"),
      "food.groceries" => words("grocery", "groceries", "supermarket", "whole foods", "trader joe", "kroger", "safeway", "aldi", "publix", "wegmans",
        "instacart", "costco wholesale", "costco whse", "fred meyer", "h-e-b", "jewel-osco", "winco foods", "new seasons market", "key food", "d agostino",
        "sprouts farmers", "food lion", "meijer", "albertsons", "familymart", "ファミリーマート"),
      # "TST*" is Toast, a point-of-sale system restaurants use.
      "food.restaurants" => Regexp.union(/\btst\s*\*/i, words("restaurant", "bistro", "diner", "sushi", "pizza", "pizzeria", "trattoria", "steakhouse",
        "taqueria", "taco", "ramen", "mcdonald", "burger king", "wendy", "taco bell", "chipotle", "panera", "olive garden", "chick-fil-a",
        "potbelly", "kfc", "bar & grill")),
      "transport.rideshare" => words("uber", "lyft", "taxi", "rideshare"),
      # Checked before the "transport" parent so a gas-station fill-up lands one level deeper than generic
      # transport; "gas station"/"gas bill" are disambiguated in the utilities list already. Smaller regional
      # chains (Sunoco, Speedway, Circle K, ...) are deliberately left to regions.rb's region-gated rules,
      # not matched everywhere.
      "transport.fuel" => words("fuel", "gas station", "shell", "exxon", "chevron", "bp", "mobil"),
      "utilities.electricity" => Regexp.union(words("electric", "electricity", "comed", "coned", "pg&e", "edison", "power & light", "power company",
        "austin energy", "duke energy", "xcel energy", "dominion energy"), phrases("con ed")),
      "business.software" => words("software", "adobe", "notion", "github", "hosting"),
      # Ad platforms bill as "FACEBK *<code>" and "GOOGLE *ADS<code>".
      "business.advertising" => Regexp.union(words("advertising", "facebk", "facebook ads", "meta ads", "linkedin ads", "bing ads"), /\bgoogle[\s*]+ads/i),
      "entertainment.streaming" => words("netflix", "spotify", "hulu", "disney plus", "disneyplus", "hbo max", "youtube premium", "youtube tv",
        "apple.com/bill", "amazon prime", "prime video", "peacock", "paramount plus", "siriusxm"),
      "shopping.clothing" => words("clothing", "apparel", "shoes", "nike", "adidas", "zara", "h&m", "uniqlo", "nordstrom", "macy", "old navy", "foot locker"),
      # Hardware/home-goods retailers: checked before the bare "shopping" parent's generic word list.
      "shopping.household" => words("home depot", "lowe's", "lowes", "ikea", "bed bath", "hardware store", "ace hardware", "container store"),
      # Checked before the "health" parent so a pharmacy counter visit lands one level deeper. "Duane
      # Reade" stays region-gated (regions.rb), not matched everywhere.
      "health.pharmacy" => words("pharmacy", "cvs", "walgreens", "walgreen", "rite aid")
    }.freeze

    # Every rule in the order it is checked: a parent's subcategories, then the parent. Entertainment has only
    # subcategory rules and is checked before Shopping, so an Apple or Amazon subscription is not filed as shopping.
    ORDERED_RULES = [["business.office", LEAF_RULES["business.office"]]] +
      RULES.flat_map do |key, pattern|
        leaves = LEAF_RULES.select { |leaf, _| leaf != "business.office" && key && leaf.start_with?("#{key}.") }.to_a
        leaves = [["entertainment.streaming", LEAF_RULES["entertainment.streaming"]]] + leaves if key == "shopping"
        leaves + [[key, pattern]]
      end

    # Canonical merchant -> default category key, for merchants where one category is correct regardless of
    # the exact variant (store number, prefix, abbreviation) a bank prints. Keyed by the same canonical name
    # MerchantIdentity resolves bank/receipt descriptions to (schema/merchant-aliases.json), so "SBUX", "STARBUCKS
    # STORE #1234", and "Starbucks Coffee" all resolve the same way without a separate keyword per variant.
    # Deliberately excludes merchants whose category depends on the specific line (e.g. "amazon", "apple",
    # "costco": a wholesale club sells both groceries and fuel) — those stay with the keyword lists below, which
    # already disambiguate by phrase.
    CATEGORY_DEFAULTS = MerchantIdentity::DATA.fetch("category_defaults", {}).freeze

    # Words banks add to descriptions that say nothing about the merchant.
    NOISE_WORDS = %w[pos purchase debit credit card checkcard visa mastercard ach web online payment pmt recurring withdrawal deposit sq tst pp
      www com inc llc ltd co the and of at in on].freeze

    # A short, stable name for a merchant: letters only, noise removed, first two words.
    # "STARBUCKS STORE #1234 SEATTLE WA" and "Starbucks Store 99 Portland OR" share "starbucks store".
    def self.merchant_key(description)
      tokens = description.to_s.downcase.gsub(/[^\p{L}&\s]/, " ").split
      tokens = tokens.reject { |token| NOISE_WORDS.include?(token) || token.length < 2 }
      key = tokens.first(2).join(" ")
      ((key.length >= 3 || key.match?(/[^\x00-\x7F]/)) && !key.empty?) ? key : nil
    end

    # `nlp: false` is the keyword lists alone, as before the financial NLP engine (Finance::Nlp). The automatic
    # clean-up of older Uncategorized rows uses it, so wiring the engine in never re-files stored transactions by
    # itself (docs/architecture/nlp-v2/ADR-005-rollout.md).
    # `semantics_v3`: per-instance overrides of the accounting-semantics V3 flags (Finance::SemanticsV3; ADR-009), for
    # tests and previews. Every flag is off by default, and with all of them off nothing below the line changes.
    def initialize(user:, nlp: true, semantics_v3: nil)
      @user = user
      @nlp = nlp
      @semantics_v3 = semantics_v3
      @semantic_observations = []
    end

    # `account_type` (financial-schema account_types) makes money in on a credit card a refund or a
    # repayment rather than income. Money in is "Income" only when Domain.infer_kind says income; a
    # refund keeps an expense category (it reduces spending there); a repayment is a transfer.
    attr_reader :knowledge_hit

    # The NLP engine's reading of the last line given to #categorize (evidence, score, merchant; string keys as in
    # packages/finance-core/src/nlp/parity.ts), or nil without the engine.
    attr_reader :nlp_reading

    # Shadow observations of the last line given to #categorize (SEM-8): what the semantic rules recognized without
    # acting on it, e.g. {"semantic" => "loan_proceeds", "reason" => "loan_proceeds_as_income"}. Empty unless a flag
    # that observes is on. Recorded in memory only; nothing is filed, stored or changed because of it.
    attr_reader :semantic_observations

    # Context-aware precedence (the same order as finance-core Categorizer#explain; docs/architecture/learning-cycle.md):
    #   1. the person's explicit rules (MerchantRule),
    #   1a. accounting movements the NLP engine recognizes from the wording (fees, interest, payroll, card payments,
    #      transfers), including "recognized, deliberately no category" for person-to-person payments and checks,
    #   2. structural recognition — transfers, income, card payments — never overridden by merchant knowledge, so an
    #      accounting movement is never re-filed as spending (no double counting),
    #   3. approved PERSONAL learning (active KnowledgeRevision): genuine adaptation, it overrides built-in merchant rules,
    #   4. public reviewed knowledge a review explicitly approved to override System 0 ("override" decisions),
    #   4a. the business or descriptive term the NLP engine recognizes, at or above its apply threshold,
    #   5. built-in System 0 merchant knowledge (alias category_defaults, then keyword rules),
    #   6. public reviewed knowledge that fills System 0's gaps,
    #   then Uncategorized (regional rules and model predictions run elsewhere, after this, as before: regions on
    #   import, model predictions only as proposals the person approves).
    # Learned knowledge applies to expenses (money out) with an exact merchant name (Knowledge.merchant) only.
    # `account_context` (Finance::AccountContext, ADR-009 SEM-1) is the person's own accounts as the semantic rules see
    # them. Without it, and with the V3 flags off, the result is the one before the context existed.
    def categorize(description, amount, account_type: nil, account_context: nil)
      @knowledge_hit = false
      account_type ||= account_context&.account_type
      reading = @nlp_reading = read(description, amount, account_type)
      @semantic_observations = observe(reading, amount)
      key = self.class.merchant_key(description)
      learned = key && learned_rules[[key, amount.positive?]]
      return learned if learned
      return name_for(movement_key(reading, amount, account_context)) if movement?(reading, amount)
      structural = structural_key(description, amount, account_type: account_type)
      return Transaction::UNCATEGORIZED if p2p_inflow_review?(reading, amount, structural)
      return tree.name_for_key(structural) if structural
      exact = amount.negative? && Knowledge.merchant(description)
      rules = exact ? (@active_knowledge ||= Knowledge.active_rules(@user, tree)) : {}
      rule = exact && rules[exact]
      return knowledge(rule) if rule && (rule[:source] == "personal" || rule[:override])
      return name_for(reading["key"]) if reading && reading["key"]
      # A line that carries text addressed to a classifier is not handed to the keyword lists.
      return Transaction::UNCATEGORIZED if reading&.dig("normalized", "instructionText")
      builtin = builtin_key(description)
      return tree.name_for_key(builtin) if builtin
      return knowledge(rule) if rule
      Transaction::UNCATEGORIZED
    end

    # ADR-010 PCI-2 (additive; categorize is unchanged): the category plus why. `layer`, `source_id`, `skipped` and
    # `invariant` come from the deterministic replay (PersonalPrecedence::Replay), `reason` uses the finance-core
    # vocabulary (learned, transfer, income, nlp, rule, region, none). `category` is always what #categorize answers.
    def explain(description, amount, account_type: nil, account_context: nil, transaction: nil)
      category = categorize(description, amount, account_type: account_type, account_context: account_context)
      result = PersonalPrecedence::Replay.new(user: @user, categorizer: self)
        .call(description: description, amount: amount, account_type: account_type, transaction: transaction, actual: category, shadow: false)
      decision = result.decision
      {category: category, reason: explain_reason(decision, category), key: nil, layer: decision.layer, source_id: decision.source_id,
       skipped: decision.skipped, invariant: decision.invariant, differs: result.differs}
    end

    # The default category key the built-in rules and the NLP engine choose, or nil for Uncategorized.
    def category_key(description, amount, account_type: nil, account_context: nil)
      account_type ||= account_context&.account_type
      reading = read(description, amount, account_type)
      return movement_key(reading, amount, account_context) if movement?(reading, amount)
      structural = structural_key(description, amount, account_type: account_type)
      return if p2p_inflow_review?(reading, amount, structural)
      return structural if structural
      return reading["key"] if reading && reading["key"]
      return if reading&.dig("normalized", "instructionText")
      builtin_key(description)
    end

    # Structural recognition: accounting movements decided by the shape of the row, not by the merchant.
    def structural_key(description, amount, account_type: nil)
      return DefaultCategories::TRANSFERS_KEY if TRANSFERS.match?(description)
      return unless amount.positive?
      kind = Domain.infer_kind(amount: amount, account_type: account_type, description: description)
      return DefaultCategories::INCOME_KEY if kind == "income"
      DefaultCategories::TRANSFERS_KEY if %w[card_payment transfer].include?(kind)
    end

    # Built-in System 0 merchant knowledge.
    def builtin_key(description)
      identity = MerchantIdentity.identity(description)
      default = identity.known && CATEGORY_DEFAULTS[identity.key]
      return default if default
      ORDERED_RULES.find { |_key, pattern| pattern.match?(description) }&.first
    end

    def tree
      @tree ||= CategoryTree.new(@user)
    end

    def read(description, amount, account_type)
      return unless @nlp
      Nlp::Classify.shared.classify(description: description.to_s, amount_minor: amount.positive? ? 1 : -1, account_type: account_type)
    end

    # An accounting movement the engine decided: a category, or deliberately none. "Deliberately none" (a payment to a
    # person, a check) holds for money going out; money coming in is left to the structural step, as before.
    def movement?(reading, amount)
      reading && reading["method"] == "semantic" && (reading["key"] || (reading["decided"] && !amount.positive?))
    end

    def flag?(name) = SemanticsV3.enabled?(name, @semantics_v3)

    # SEM-5 (semv3_loan_labels, S-14): money in that the engine reads as a card payment, on one of the person's loan
    # accounts, is labelled `transfers.loan_payment`. A label only: the kind is still transfer.
    def movement_key(reading, amount, account_context)
      key = reading["key"]
      return key unless key == "transfers.card_payment" && reading["semantic"] == "card_payment" && amount.positive?
      return key unless account_context&.loan_account? && flag?("semv3_loan_labels")
      SemanticsV3::LOAN_LABEL_KEY
    end

    # SEM-4 (semv3_p2p_inflow_review): a person-to-person payment received is not income until someone says what it
    # is. Only the Income filing is withheld (the row stays Uncategorized for review); its kind and every total are
    # unchanged, because an Uncategorized row in keeps the kind `infer_kind` gave it.
    def p2p_inflow_review?(reading, amount, structural)
      structural == DefaultCategories::INCOME_KEY && amount.positive? && reading && reading["semantic"] == "p2p" && flag?("semv3_p2p_inflow_review")
    end

    # SEM-8 (semv3_loan_proceeds_link, stage 1, shadow): recognize loan proceeds and record that they were seen.
    # Never changes the category.
    def observe(reading, amount)
      return [] unless reading && amount.positive? && flag?("semv3_loan_proceeds_link")
      return [] unless SemanticsV3.loan_proceeds?(reading.dig("normalized", "folded"))
      [{"semantic" => "loan_proceeds", "reason" => "loan_proceeds_as_income"}]
    end

    def name_for(key)
      key ? tree.name_for_key(key) : Transaction::UNCATEGORIZED
    end

    def knowledge(rule)
      @knowledge_hit = true
      rule[:name]
    end

    # Re-run today's rules over this account's Uncategorized transactions, so newly
    # learned merchants and improved keyword lists also clean up older imports.
    # Only Uncategorized rows are touched; categories a person chose are never changed.
    # `nlp: false` keeps this automatic sweep on the keyword lists: the NLP engine files new rows as they arrive, and
    # older rows only when asked to (preview first: `bin/rails finance:nlp:preview`).
    # The sweep keeps a person-to-person payment received in Uncategorized while semv3_p2p_inflow_review is on: without
    # an engine reading the structural step would file it as Income and undo the review (ADR-009 OD-S7).
    def self.recategorize_uncategorized!(user:, nlp: false, semantics_v3: nil)
      categorizer = new(user: user, nlp: nlp, semantics_v3: semantics_v3)
      guard_p2p = SemanticsV3.enabled?("semv3_p2p_inflow_review", semantics_v3)
      # ADR-010 shadow (BILLIE_PCI_SHADOW, default off): counters and decision codes only; never changes a result.
      shadow = PersonalPrecedence.shadow? ? PersonalPrecedence::Replay.new(user: user, categorizer: categorizer) : nil
      changes = Hash.new { |hash, category| hash[category] = [] }
      learned = 0
      abstained = 0
      automatic(user).includes(:bank_account).find_each do |transaction|
        next if guard_p2p && p2p_inflow_row?(transaction)
        category = Ai::Router.classification(categorizer, description: transaction.original_description, amount: transaction.amount, account_type: transaction.bank_account&.account_type).category
        abstained += 1 if category == Transaction::UNCATEGORIZED
        learned += 1 if categorizer.knowledge_hit
        changes[category] << transaction.id unless category == Transaction::UNCATEGORIZED
        shadow_record(shadow, transaction, category, categorizer) if shadow
      end
      updated = changes.sum { |category, ids| update_category(ids, category, tree: categorizer.tree) }
      Ai::UsageMeter.record_s0!(user, decisions: updated, learned: learned, abstained: abstained)
      updated
    end

    def self.p2p_inflow_row?(transaction)
      return false unless transaction.amount.positive?
      reading = Nlp::Classify.shared.classify(description: transaction.original_description.to_s, amount_minor: 1, account_type: transaction.bank_account&.account_type)
      reading["semantic"] == "p2p" && reading["correctionScope"] == "transaction"
    end
    private_class_method :p2p_inflow_row?

    # Used after a person corrects one transaction: same merchant, same direction.
    # `audited: true` (PCI-4, BILLIE_PCI_RULE_UNDO) records one undoable batch and returns {updated:, batch_id:}.
    def self.apply_rule_to_uncategorized(user:, key:, income:, category:, audited: false)
      ids = rule_match_ids(user, key, income)
      return update_category(ids, category) unless audited
      apply_audited(user, ids, category)
    end

    # The unlocked rows a rule for this merchant and direction would file: {count:, ids: (first 20)}. Writes nothing.
    def self.preview_rule_matches(user:, key:, income:)
      ids = rule_match_ids(user, key, income)
      {count: ids.size, ids: ids.first(20)}
    end

    def self.rule_match_ids(user, key, income)
      direction = income ? "amount > 0" : "amount <= 0"
      automatic(user).where(direction)
        .pluck(:id, :original_description).filter_map { |id, description| id if merchant_key(description) == key }
    end
    private_class_method :rule_match_ids

    RULE_AUDITED = %w[category category_source kind tax_review].freeze

    # One audited batch (actor "rule", action "batch_update", one batch_id) that Ledger#undo_batch reverts for the rows
    # still unchanged since. Only `automatic` rows (live, Uncategorized, category not locked) are ever listed.
    def self.apply_audited(user, ids, category)
      return {updated: 0, batch_id: nil} if ids.empty?
      batch_id = SecureRandom.uuid
      updated = 0
      User.find(user.id).with_lock do
        ids = automatic(user).where(id: ids).pluck(:id)
        before = Transaction.where(id: ids).to_h { |row| [row.id, row.attributes.slice(*RULE_AUDITED)] }
        updated = update_category(ids, category)
        now = Time.current
        rows = Transaction.where(id: ids).filter_map do |row|
          after = row.attributes.slice(*RULE_AUDITED)
          changed = after.keys.reject { |field| before[row.id][field] == after[field] }
          next if changed.empty?
          {user_id: user.id, actor: "rule", action: "batch_update", subject_type: "Transaction", subject_id: row.id.to_s, batch_id: batch_id,
           summary: nil, created_at: now, undo_data: nil,
           changes_data: {"before" => before[row.id].slice(*changed), "after" => after.slice(*changed)}}
        end
        AuditEvent.insert_all!(rows) if rows.any?
        Profile.where(user_id: user.id).touch_all if updated.positive?
        batch_id = nil if rows.empty?
      end
      {updated: updated, batch_id: batch_id}
    end
    private_class_method :apply_audited

    # Shadow recording (counters via PersonalPrecedence.shadow; no text is stored). A failure here never affects the sweep.
    def self.shadow_record(replay, transaction, category, categorizer)
      # A savepoint, so a database error inside the replay cannot leave an enclosing transaction aborted.
      ActiveRecord::Base.transaction(requires_new: true) do
        replay.call(description: transaction.original_description, amount: transaction.amount, account_type: transaction.bank_account&.account_type,
          actual: category, shadow: true)
      end
    rescue => error
      Rails.logger.warn("pci shadow skipped: #{error.class}")
    end
    private_class_method :shadow_record

    # Uncategorized rows automation may still decide: live, and the category not locked by a person.
    def self.automatic(user)
      Transaction.live.where(user_id: user.id, category: Transaction::UNCATEGORIZED).where.not("jsonb_exists(user_locked_fields, 'category')")
    end

    def self.update_category(ids, category, tree: nil)
      return 0 if ids.empty?
      attributes = {category: category, category_source: "rule", updated_at: Time.current}
      scope = Transaction.where(id: ids)
      user_id = scope.pick(:user_id)
      attributes[:tax_review] = true if (tree || CategoryTree.new(user_id)).business?(category)
      Transaction.sync_kinds_for_category!(scope, category, user_id)
      scope.update_all(attributes)
    end
    private_class_method :update_category

    private

    def explain_reason(decision, category)
      return "none" if category == Transaction::UNCATEGORIZED
      case decision.source
      when "merchant_rule", "knowledge_personal", "knowledge_public" then "learned"
      when "nlp_semantic", "nlp_lexicon" then "nlp"
      when "structural" then (decision.kind_class == "income") ? "income" : "transfer"
      when "builtin" then "rule"
      else "none"
      end
    end

    def learned_rules
      @learned_rules ||= MerchantRule.where(user_id: @user.id).pluck(:merchant_key, :income, :category)
        .to_h { |key, income, category| [[key, income], category] }
    end
  end
end
