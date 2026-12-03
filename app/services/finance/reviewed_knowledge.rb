module Finance
  # Only this repository-reviewed public vocabulary is eligible for global publication.
  # IDs are stable. Labels and aliases come from separate, existing finance-core sources.
  # An entry is [merchant, canonical, key] or, after a governed review of a System 0 conflict,
  # [merchant, canonical, key, {"decision" => "override", "reviewed" => "YYYY-MM-DD", "reason" => "..."}]:
  # the reviewed public rule then outranks System 0 for that exact merchant (see Finance::Categorizer).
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

    # Classification precedence: Finance::Categorizer#categorize (finance-core Categorizer#explain mirrors it).
    # Public reviewed knowledge fills System 0's gaps; it outranks System 0 only where a governed review decided so.
    # Each catalog entry is assessed against the current System 0 before it is published (and again on rollback):
    #   "publishable" — System 0 does not know the merchant: published (fills a gap);
    #   "superseded"  — System 0 already files it under the catalog key or a subcategory: not published (redundant);
    #   "conflict"    — System 0 files it under another key and no review decided yet: not published; it is listed in
    #                   the run's statistics (review queue, `review_queue`) for a governed decision;
    #   "override"    — a reviewed decision (catalog entry's 4th element) says the public rule is right: published with
    #                   override: true. Changing the catalog changes its digest, so the decision itself is versioned,
    #                   synchronized, audited (reviewed_catalog event) and can be rolled back like any publication.
    # An entry that fails integrity (alias table, merchant normalization, expense key) refuses the whole publication.
    def assess(ids)
      engine = Categorizer.new(user: nil)
      ids.map do |id|
        merchant, canonical, key, decision = CATALOG.fetch(id)
        raise ArgumentError unless aliases.fetch(canonical).include?(merchant) && Knowledge.merchant(merchant) == merchant &&
          within_key?(engine.category_key(canonical, -1), key) && DefaultCategories.entry(key)&.kind == "expense"
        raise ArgumentError unless decision.nil? || valid_override?(decision)
        system0 = engine.category_key(merchant, -1)
        status = if system0.nil? then "publishable"
        elsif within_key?(system0, key) then "superseded"
        elsif decision then "override"
        else "conflict"
        end
        {"id" => id, "merchant" => merchant, "key" => key, "status" => status, "system0_key" => system0}.compact
      end
    end

    def valid_override?(decision)
      return false unless decision.is_a?(Hash) && decision["decision"] == "override"
      return false unless decision["reason"].is_a?(String) && decision["reason"].present?
      date = decision["reviewed"]
      date.is_a?(String) && date.match?(/\A\d{4}-\d{2}-\d{2}\z/) && Date.iso8601(date).iso8601 == date
    rescue Date::Error
      false
    end
    private_class_method :valid_override?

    # The rules that may be published from these catalog ids.
    def validated_rules(ids)
      assess(ids).filter_map do |entry|
        case entry["status"]
        when "publishable" then entry.slice("merchant", "key")
        when "override" then entry.slice("merchant", "key").merge("override" => true)
        end
      end
    end

    # Conflicts awaiting a governed decision, from the latest completed global run (its versioned statistics).
    def review_queue(scope = LearningScope.find_by(scope_key: "global"))
      run = scope&.runs&.where(status: %w[succeeded partial])&.order(:completed_at)&.last
      Array(run&.statistics&.dig("reviewed")).select { |entry| entry["status"] == "conflict" }
    end

    # The built-in rules file the canonical name under the catalog key or one of its subcategories
    # ("whole foods" -> food.groceries for the catalog's "food").
    def within_key?(found, key) = found.present? && (found == key || found.start_with?("#{key}."))

    def wire(scope)
      return [] unless scope&.published_until&.future?
      allowed = CATALOG.values.flat_map { |merchant, _, key, _| [{"merchant" => merchant, "key" => key}, {"merchant" => merchant, "key" => key, "override" => true}] }
      return [] unless scope.published_rules.is_a?(Array) && (scope.published_rules - allowed).empty?
      overrides = CATALOG.values.filter_map { |merchant, _, key, decision| [merchant, key] if valid_override?(decision) }
      scope.published_rules.filter_map do |rule|
        next if rule["override"] && !overrides.include?(rule.values_at("merchant", "key"))
        rule.symbolize_keys.merge(expires: scope.published_until.to_i)
      end
    end
  end
end
