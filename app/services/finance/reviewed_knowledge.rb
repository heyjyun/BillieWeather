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

    def validated_rules(ids)
      engine = Categorizer.new(user: nil)
      ids.map do |id|
        merchant, canonical, key = CATALOG.fetch(id)
        raise ArgumentError unless aliases.fetch(canonical).include?(merchant) && Knowledge.merchant(merchant) == merchant &&
          within_key?(engine.category_key(canonical, -1), key) && !engine.category_key(merchant, -1) &&
          DefaultCategories.entry(key)&.kind == "expense"
        {"merchant" => merchant, "key" => key}
      end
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
