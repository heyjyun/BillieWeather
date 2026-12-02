module Finance
  # Only this repository-reviewed public vocabulary is eligible for global publication.
  # IDs are stable. Labels and aliases come from separate, existing finance-core sources.
  module ReviewedKnowledge
    CATALOG = {1 => ["wholefds", "whole foods", "food"], 2 => ["sbux", "starbucks", "food"],
               3 => ["wm supercenter", "walmart", "shopping"]}.freeze

    module_function

    def catalog_digest
      Digest::SHA256.hexdigest([CATALOG, aliases].to_json)
    end

    def aliases
      @aliases ||= JSON.parse(File.read(Rails.root.join("packages/finance-core/schema/merchant-aliases.json"))).fetch("aliases")
    end

    def refresh!
      scope = LearningScope.global
      return scope if scope.catalog_digest == catalog_digest
      scope.with_lock do
        if scope.catalog_digest != catalog_digest
          scope.update!(catalog_digest: catalog_digest)
          scope.record!("reviewed_catalog", quantity: CATALOG.size)
        end
      end
      scope
    end

    # Classification precedence (both platforms: Finance::Categorizer#categorize and finance-core Categorizer#explain):
    #   1. the person's explicit rules (Finance::MerchantRule), 2. structural detection (transfers, income, card
    #   payments), 3. built-in System 0 merchant knowledge (alias category_defaults, then keyword rules),
    #   4. approved learned knowledge — personal (active KnowledgeRevision) and this reviewed public vocabulary, a
    #   person's own history on a merchant blocking the public rule (Knowledge.public_rules), 5. regional rules,
    #   6. model predictions, only ever as proposals the person approves.
    # Reviewed public knowledge therefore only fills System 0's gaps. Each catalog entry is assessed against the
    # current System 0 before it is published (and again on rollback):
    #   "publishable" — System 0 does not know the merchant: published;
    #   "superseded"  — System 0 already files it under the catalog key or a subcategory: not published (redundant;
    #                   System 0 is the provenance), never an error;
    #   "conflict"    — System 0 files it under another key: not published, reported for review.
    # An entry that fails integrity (alias table, merchant normalization, expense key) refuses the whole publication.
    def assess(ids)
      engine = Categorizer.new(user: nil)
      ids.map do |id|
        merchant, canonical, key = CATALOG.fetch(id)
        raise ArgumentError unless aliases.fetch(canonical).include?(merchant) && Knowledge.merchant(merchant) == merchant &&
          within_key?(engine.category_key(canonical, -1), key) && DefaultCategories.entry(key)&.kind == "expense"
        system0 = engine.category_key(merchant, -1)
        status = if system0.nil? then "publishable"
        elsif within_key?(system0, key) then "superseded"
        else "conflict"
        end
        {"id" => id, "merchant" => merchant, "key" => key, "status" => status, "system0_key" => system0}.compact
      end
    end

    # The rules that may be published from these catalog ids (publishable entries only).
    def validated_rules(ids)
      assess(ids).select { |entry| entry["status"] == "publishable" }.map { |entry| entry.slice("merchant", "key") }
    end

    # The built-in rules file the canonical name under the catalog key or one of its subcategories
    # ("whole foods" -> food.groceries for the catalog's "food").
    def within_key?(found, key) = found.present? && (found == key || found.start_with?("#{key}."))

    def wire(scope)
      return [] unless scope&.published_until&.future?
      allowed = CATALOG.values.map { |merchant, _, key| {"merchant" => merchant, "key" => key} }
      return [] unless scope.published_rules.is_a?(Array) && (scope.published_rules - allowed).empty?
      scope.published_rules.map { |r| r.symbolize_keys.merge(expires: scope.published_until.to_i) }
    end
  end
end
