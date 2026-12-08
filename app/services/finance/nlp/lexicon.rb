module Finance
  module Nlp
    # Port of packages/finance-core/src/nlp/lexicon.ts: the financial lexicon (schema/nlp/*.json) loaded once
    # into searchable indexes, and its validation.
    module Lexicon
      SCHEMA_DIR = Rails.root.join("packages/finance-core/schema")

      def self.read(path) = JSON.parse(File.read(SCHEMA_DIR.join(path)))

      MANIFEST = read("nlp/manifest.json").freeze
      PROCESSORS_FILE = read("nlp/processors.json").freeze
      SEMANTICS_FILE = read("nlp/semantics.json").freeze
      INSTITUTIONS_FILE = read("nlp/institutions.json").freeze
      TERMS_FILE = read("nlp/terms.json").freeze
      DEFAULT_CATEGORIES = read("default-categories.json").freeze

      VERSION = MANIFEST.fetch("version")
      APPLY_THRESHOLD = MANIFEST.fetch("thresholds").fetch("apply")
      SUGGEST_THRESHOLD = MANIFEST.fetch("thresholds").fetch("suggest")

      Entity = Struct.new(:id, :name, :layer, :cat, :alt, :parent, :group, :yields)
      EntityName = Struct.new(:entity, :weak, :raw, :brand)
      SemanticRule = Struct.new(:id, :layer, :semantic, :key, :candidates, :dir, :account, :score, :soft, :whole, :yields_to_entity,
        :institution, :any, :not, :any_folded)
      Term = Struct.new(:key, :strong)
      Prefix = Struct.new(:id, :name, :kind, :type, :implies)
      PrefixForm = Struct.new(:form, :cjk, :star, :prefix)
      FuzzyName = Struct.new(:text, :words, :name)

      MERCHANT_FILES = %w[merchants.global merchants.us merchants.cn merchants.hktw merchants.jp merchants.kr merchants.intl].map { |name| read("nlp/#{name}.json") }.freeze
      RULE_FILES = [["institutions", INSTITUTIONS_FILE], ["semantics", SEMANTICS_FILE]].freeze

      def self.root_of(key) = key[/\A[^.]*/]

      CATEGORY_KEYS = DEFAULT_CATEGORIES.fetch("categories").flat_map { |root| [root["key"], *(root["children"] || []).map { |child| child["key"] }] }.to_set.freeze

      ENTITIES = {}
      ENTITY_NAMES = Fold::PhraseSet.new
      NAMES_OF = {}
      COMPACT_NAMES = {}
      SKELETON_NAMES = {}
      FUZZY_NAMES = {}
      CJK_WILD = {}
      CJK_WILD_LENGTHS = [6, 5, 4, 3].freeze
      RULES = []
      RULE_PHRASES = Fold::PhraseSet.new
      REFUND_MARKERS = Fold::PhraseSet.new
      TERMS = Fold::PhraseSet.new
      PREFIXES = []
      SHORT_SKELETON_NAMES = {}
      MIN_SHORT_SKELETON = 4
      MIN_COMPACT = 6
      MIN_FUZZY = 6
      FUZZY_SOURCE = []

      # Ambiguous forms (two different entities) are dropped and stay dropped.
      def self.ambiguous(map, dropped, key, value)
        return if dropped.include?(key)

        existing = map[key]
        if existing.nil?
          map[key] = value
        elsif existing.entity.id != value.entity.id
          map.delete(key)
          dropped << key
        end
      end

      def self.load!
        dropped_compact = Set.new
        dropped_skeleton = Set.new
        dropped_wild = Set.new
        dropped_short = Set.new
        MERCHANT_FILES.each do |file|
          file.fetch("entities").each do |raw|
            entity = Entity.new(raw["id"], raw["name"], file["layer"], raw["cat"], raw["alt"] || [], raw["parent"], raw["group"] == true, raw["yields"] == true)
            ENTITIES[entity.id] = entity
            weak_names = raw["w"] || []
            exact_names = raw["x"] || []
            NAMES_OF[entity.id] = raw["a"] + weak_names + exact_names
            all = (raw["a"] + weak_names + exact_names).map { |name| {name: name, phrase: Fold.fold(name)} }.reject { |item| item[:phrase].empty? }
            brand_of = lambda do |name|
              phrase = Fold.fold(name)
              inside = all.each_with_index.select do |item, _|
                item[:phrase].length < phrase.length &&
                  (Fold.cjk?(item[:phrase]) ? phrase.include?(item[:phrase]) : " #{phrase} ".include?(" #{item[:phrase]} "))
              end
              best = inside.min_by { |item, index| [item[:phrase].length, item[:phrase], index] }
              best ? best[0][:name] : name
            end
            [[raw["a"], false, false], [weak_names, true, false], [exact_names, false, true]].each do |list, weak, exact|
              list.each do |name|
                entry = EntityName.new(entity, weak, name, entity.group ? brand_of.call(name) : name)
                phrase = ENTITY_NAMES.add(name, entry)
                # An exact-only name ("x"): whole words and nothing else (see lexicon.ts).
                next if exact

                if !phrase.empty? && !weak && phrase.match?(/\A\p{Han}{3,6}\z/)
                  chars = phrase.chars
                  chars.each_index do |index|
                    ambiguous(CJK_WILD, dropped_wild, (chars[0, index] + ["?"] + chars[(index + 1)..]).join, entry)
                  end
                end
                next if phrase.empty? || Fold.cjk?(phrase)

                squeezed = Fold.compact(phrase)
                if !weak && squeezed.length >= MIN_SHORT_SKELETON && squeezed.length < MIN_COMPACT && !squeezed.match?(/[0-9]/)
                  ambiguous(SHORT_SKELETON_NAMES, dropped_short, Fold.ocr_skeleton(squeezed), entry)
                end
                next if squeezed.length < MIN_COMPACT

                ambiguous(COMPACT_NAMES, dropped_compact, squeezed, entry)
                next if weak

                ambiguous(SKELETON_NAMES, dropped_skeleton, Fold.ocr_skeleton(squeezed), entry)
                FUZZY_SOURCE << FuzzyName.new(squeezed, phrase.split(" ").length, entry) if squeezed.length >= MIN_FUZZY && !squeezed.match?(/[0-9]/)
              end
            end
          end
        end
        FUZZY_SOURCE.each do |item|
          next unless COMPACT_NAMES[item.text].equal?(item.name)

          (FUZZY_NAMES[Fold.ocr_skeleton(item.text)[0]] ||= []) << item
        end
        RULE_FILES.each do |layer, file|
          file.fetch("rules").each do |raw|
            index = RULES.length
            RULES << SemanticRule.new(raw["id"], layer, raw["semantic"], raw["key"], raw["candidates"] || [], raw["dir"], raw["account"] || "any",
              raw["score"], raw["soft"] == true, raw["whole"] == true, raw["yields_to_entity"] == true, raw["institution"], raw["any"],
              raw["not"] || [], raw["any"].map { |phrase| Fold.fold(phrase) })
            raw["any"].each { |phrase| RULE_PHRASES.add(phrase, {rule: index, veto: false}) }
            (raw["not"] || []).each { |phrase| RULE_PHRASES.add(phrase, {rule: index, veto: true}) }
          end
        end
        SEMANTICS_FILE.fetch("refund_markers").each { |marker| REFUND_MARKERS.add(marker, true) }
        TERMS_FILE.fetch("terms").each do |group|
          group["phrases"].each { |phrase| TERMS.add(phrase, Term.new(group["key"], group["strength"] == "strong")) }
        end
        forms = lambda do |list, star, prefix|
          (list || []).each do |raw|
            form = Fold.fold(raw)
            PREFIXES << PrefixForm.new(form, Fold.cjk?(form), star, prefix) unless form.empty?
          end
        end
        PROCESSORS_FILE.fetch("channels").each do |channel|
          forms.call(channel["lead"], false, Prefix.new(channel["id"], channel["id"], "channel", "channel", nil))
        end
        PROCESSORS_FILE.fetch("processors").each do |processor|
          prefix = Prefix.new(processor["id"], processor["name"], processor["kind"], "processor", processor["implies"])
          forms.call(processor["star"], true, prefix)
          forms.call(processor["lead"], false, prefix)
          forms.call(processor["cjk"], false, prefix)
        end
        # Longest form first; at equal length a star form first, then by text (stable on file order).
        sorted = PREFIXES.each_with_index.sort_by { |item, index| [-item.form.length, item.star ? 0 : 1, item.form, index] }.map(&:first)
        PREFIXES.replace(sorted)
      end
      load!

      [ENTITIES, NAMES_OF, COMPACT_NAMES, SKELETON_NAMES, FUZZY_NAMES, CJK_WILD, RULES, PREFIXES, SHORT_SKELETON_NAMES].each(&:freeze)

      # Problems in the lexicon files, as sentences (empty when it is consistent).
      def self.validate
        problems = []
        ids = Set.new
        names = {}
        manifest_version = MANIFEST["version"]
        problems << "manifest version #{manifest_version} is not YYYY.M.N" unless manifest_version.match?(/\A[0-9]{4}\.[0-9]{1,2}\.[0-9]+\z/)
        problems << "thresholds must satisfy 0 < suggest < apply <= 1" unless SUGGEST_THRESHOLD > 0 && SUGGEST_THRESHOLD < APPLY_THRESHOLD && APPLY_THRESHOLD <= 1
        layer_ids = MANIFEST["layers"].map { |layer| layer["id"] }.to_set
        MERCHANT_FILES.each do |file|
          problems << "merchant file layer #{file["layer"]} is not in the manifest" unless layer_ids.include?(file["layer"])
          file["entities"].each do |raw|
            where = "#{file["layer"]}/#{raw["id"]}"
            problems << "#{where}: id must be lowercase words joined by dots" unless raw["id"].match?(/\A[a-z0-9_]+(\.[a-z0-9_]+)*\z/)
            problems << "#{where}: duplicate entity id" if ids.include?(raw["id"])
            ids << raw["id"]
            problems << "#{where}: no display name" if raw["name"].to_s.empty?
            problems << "#{where}: unknown category #{raw["cat"]}" if !raw["cat"].nil? && !CATEGORY_KEYS.include?(raw["cat"])
            (raw["alt"] || []).each { |key| problems << "#{where}: unknown alternative #{key}" unless CATEGORY_KEYS.include?(key) }
            problems << "#{where}: an undecided entity must list its alternatives (alt)" if raw["cat"].nil? && !raw.key?("alt")
            problems << "#{where}: merchants may not file into the transfer subtree (it removes spending from totals); use semantics.json" if root_of(raw["cat"] || "") == "transfers"
            problems << "#{where}: merchants may not file into income" if root_of(raw["cat"] || "") == "income"
            problems << "#{where}: no names" if raw["a"].empty? && (raw["w"] || []).empty? && (raw["x"] || []).empty?
            [[raw["a"], false], [raw["w"] || [], true], [raw["x"] || [], false]].each do |list, weak|
              list.each do |name|
                phrase = Fold.fold(name)
                if phrase.empty?
                  problems << "#{where}: name #{name.to_json} folds to nothing"
                  next
                end
                problems << "#{where}: name #{name.to_json} must be lower case without outer spaces" if name != name.strip || name != name.downcase
                problems << "#{where}: name #{name.to_json} is too short for a strong name (use w)" if !weak && !Fold.cjk?(phrase) && Fold.compact(phrase).length < 3
                problems << "#{where}: CJK name #{name.to_json} is one character" if !weak && Fold.cjk?(phrase) && Fold.compact(phrase).length < 2
                taken = names[phrase]
                if taken
                  problems << "#{where}: name #{name.to_json} is already a name of #{taken[:id]}"
                else
                  names[phrase] = {id: raw["id"], weak: weak}
                end
                if TERMS.find(phrase, [Fold::Token.new(phrase, 0, phrase.length)]).any? { |hit| hit.phrase == phrase }
                  problems << "#{where}: name #{name.to_json} is a descriptive term (terms.json), not a business"
                end
              end
            end
          end
        end
        MERCHANT_FILES.each do |file|
          file["entities"].each do |raw|
            parent = raw["parent"]
            problems << "#{file["layer"]}/#{raw["id"]}: unknown parent #{parent}" if parent && !parent.empty? && !ids.include?(parent)
          end
        end
        rule_ids = Set.new
        RULES.each do |rule|
          where = "#{rule.layer}/#{rule.id}"
          problems << "#{where}: duplicate rule id" if rule_ids.include?(rule.id)
          rule_ids << rule.id
          problems << "#{where}: unknown category #{rule.key}" if !rule.key.nil? && !CATEGORY_KEYS.include?(rule.key)
          rule.candidates.each { |key| problems << "#{where}: unknown candidate #{key}" unless CATEGORY_KEYS.include?(key) }
          problems << "#{where}: dir #{rule.dir}" unless %w[in out any].include?(rule.dir)
          problems << "#{where}: account #{rule.account}" unless %w[asset liability any].include?(rule.account)
          problems << "#{where}: score #{rule.score}" unless rule.score > 0 && rule.score <= 1
          problems << "#{where}: no phrases" if rule.any.empty?
          problems << "#{where}: an income rule must be dir \"in\"" if !rule.key.nil? && root_of(rule.key) == "income" && rule.dir != "in"
          (rule.any + rule.not).each { |phrase| problems << "#{where}: phrase #{phrase.to_json} folds to nothing" if Fold.fold(phrase).empty? }
          problems << "#{where}: repeated phrase" if rule.any.map { |phrase| Fold.fold(phrase) }.uniq.length != rule.any.length
        end
        term_keys = {}
        TERMS_FILE["terms"].each do |group|
          problems << "terms: unknown category #{group["key"]}" unless CATEGORY_KEYS.include?(group["key"])
          problems << "terms: #{group["key"]} — descriptive terms may not file into transfers or income" if %w[transfers income].include?(root_of(group["key"]))
          problems << "terms/#{group["key"]}: strength #{group["strength"]}" unless %w[strong weak].include?(group["strength"])
          group["phrases"].each do |raw|
            phrase = Fold.fold(raw)
            if phrase.empty?
              problems << "terms/#{group["key"]}: phrase #{raw.to_json} folds to nothing"
              next
            end
            taken = term_keys[phrase]
            problems << "terms: #{raw.to_json} is listed under #{taken} and #{group["key"]}" if !taken.nil? && taken != group["key"]
            problems << "terms/#{group["key"]}: #{raw.to_json} is listed twice" if taken == group["key"]
            term_keys[phrase] = group["key"]
          end
        end
        prefix_forms = {}
        PREFIXES.each do |entry|
          slot = "#{entry.star ? "star" : "lead"}:#{entry.form}"
          taken = prefix_forms[slot]
          problems << "processors: form #{entry.form.to_json} belongs to #{taken} and #{entry.prefix.id}" if !taken.nil? && taken != entry.prefix.id
          prefix_forms[slot] = entry.prefix.id
          problems << "processors/#{entry.prefix.id}: unknown category #{entry.prefix.implies}" if !entry.prefix.implies.nil? && !CATEGORY_KEYS.include?(entry.prefix.implies)
        end
        problems
      end
    end
  end
end
