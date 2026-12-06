module Finance
  module FixedAssets
    # The asset taxonomy and the shape of the optional sections (docs/architecture/fixed-assets.md).
    #
    # Four independent axes: Asset Type (what it is, searchable, e.g. "Laptop"), Category (the five built-in
    # categories plus the person's own, suggested from the type and editable), Asset Use (personal, investment,
    # business, mixed) and Accounting Classification (PP&E, investment property...). None implies another: a
    # watch is not business PP&E because it is valuable, and choosing Business never opens Accounting Details.
    #
    # Additional Details (`details`) adapt to the category; Accounting Details (`accounting`) are the same for
    # every asset. Both are optional jsonb objects; only the keys below are kept, as short strings or decimals.
    # Fields marked sensitive (serial number, VIN, registration, address) are never sent to an outside
    # valuation provider or an AI model (enforced by Valuation::Request).
    module Taxonomy
      # One icon map for the module: FixedAssets::Icons (vehicles get the car glyph, never the globe).
      CATEGORY_ICONS = Icons::CATEGORY_ICONS

      # type key => [category, search keywords (English; localized labels are searched too)]
      TYPES = {
        "residential_property" => ["real_estate", %w[house home apartment condo flat townhouse residence]],
        "commercial_property" => ["real_estate", %w[office shop retail warehouse commercial]],
        "investment_property" => ["real_estate", %w[rental investment property landlord]],
        "land" => ["real_estate", %w[land lot plot acre parcel]],
        "car" => ["vehicle", %w[car auto sedan suv tesla toyota honda bmw automobile]],
        "motorcycle" => ["vehicle", %w[motorcycle motorbike scooter bike]],
        "commercial_vehicle" => ["vehicle", %w[truck van lorry pickup commercial]],
        "other_vehicle" => ["vehicle", %w[boat rv trailer caravan aircraft bicycle]],
        "computer" => ["equipment", %w[computer laptop macbook pc desktop imac notebook workstation]],
        "phone_tablet" => ["equipment", %w[phone iphone smartphone tablet ipad android]],
        "electronics" => ["equipment", %w[electronics tv monitor console audio speaker]],
        "camera" => ["equipment", %w[camera lens photography sony canon nikon fujifilm drone]],
        "medical_equipment" => ["equipment", %w[medical dental clinic ultrasound]],
        "office_equipment" => ["equipment", %w[office printer desk chair furniture]],
        "machinery" => ["equipment", %w[machinery machine tool cnc forklift generator]],
        "business_equipment" => ["equipment", %w[equipment business tools gear]],
        "furniture" => ["equipment", %w[furniture sofa table bed]],
        "watch" => ["precious_metals", %w[watch rolex omega patek timepiece]],
        "jewelry" => ["precious_metals", %w[jewelry jewellery ring necklace diamond bracelet]],
        "precious_metal" => ["precious_metals", %w[gold silver platinum bullion coin bar]],
        "artwork" => ["precious_metals", %w[art artwork painting sculpture print]],
        "luxury_goods" => ["precious_metals", %w[handbag bag hermes chanel luxury]],
        "collectible" => ["precious_metals", %w[collectible collection card stamp wine memorabilia]],
        "other_asset" => ["other", %w[other]]
      }.freeze
      TYPE_KEYS = TYPES.keys.freeze

      # Field definitions: key => {type:, sensitive:, options:}. Types: text, number, date, integer, select, boolean.
      F = ->(type, sensitive: false, options: nil, max: 200) { {type: type, sensitive: sensitive, options: options, max: max}.compact.freeze }
      COMMON_FIELDS = {
        "acquisition_date" => F.call(:date), "condition" => F.call(:select, options: %w[new like_new excellent good fair poor for_parts]),
        "description" => F.call(:text, max: 500), "notes" => F.call(:text, max: 1000), "location" => F.call(:text), "warranty_until" => F.call(:date),
        "warranty_provider" => F.call(:text), "insurer" => F.call(:text), "insurance_policy" => F.call(:text, sensitive: true), "insurance_renewal_on" => F.call(:date),
        "insurance_premium" => F.call(:number)
      }.freeze
      CATEGORY_FIELDS = {
        "equipment" => {"brand" => F.call(:text), "manufacturer" => F.call(:text), "model" => F.call(:text), "model_number" => F.call(:text), "specifications" => F.call(:text, max: 500),
                        "ram" => F.call(:text, max: 40), "storage" => F.call(:text, max: 40), "serial_number" => F.call(:text, sensitive: true, max: 80)},
        "vehicle" => {"make" => F.call(:text), "model" => F.call(:text), "trim" => F.call(:text), "model_year" => F.call(:integer), "mileage" => F.call(:number),
                      "mileage_unit" => F.call(:select, options: %w[km mi]), "vin" => F.call(:text, sensitive: true, max: 40), "registration" => F.call(:text, sensitive: true, max: 40)},
        "real_estate" => {"property_address" => F.call(:text, sensitive: true, max: 300), "property_type" => F.call(:select, options: %w[house apartment condo townhouse commercial land other]),
                          "country_region" => F.call(:text, max: 100), "property_size" => F.call(:number), "area_unit" => F.call(:select, options: %w[sqm sqft acre hectare]),
                          "year_built" => F.call(:integer), "rental_status" => F.call(:select, options: %w[owner_occupied rented vacant partly_rented])},
        "precious_metals" => {"brand" => F.call(:text), "model" => F.call(:text), "reference_number" => F.call(:text, max: 80), "material" => F.call(:text, max: 100),
                              "authenticity_documentation" => F.call(:boolean), "appraisal_documentation" => F.call(:boolean), "original_packaging" => F.call(:boolean)},
        "other" => {"brand" => F.call(:text), "model" => F.call(:text)}
      }.freeze
      DETAIL_KEYS = (COMMON_FIELDS.keys + CATEGORY_FIELDS.values.flat_map(&:keys)).uniq.freeze
      SENSITIVE_KEYS = COMMON_FIELDS.merge(*CATEGORY_FIELDS.values).select { |_, f| f[:sensitive] }.keys.freeze

      CLASSIFICATIONS = %w[not_classified ppe investment_property personal_use_asset other].freeze
      ACCOUNTING_METHODS = %w[not_specified straight_line declining_balance double_declining units_of_production non_depreciable].freeze
      ACCOUNTING_FIELDS = {
        "asset_ref" => F.call(:text, max: 40), "classification" => F.call(:select, options: CLASSIFICATIONS), "capitalized_cost" => F.call(:number),
        "capitalization_date" => F.call(:date), "in_service_date" => F.call(:date), "useful_life_months" => F.call(:integer), "residual_value" => F.call(:number),
        "method" => F.call(:select, options: ACCOUNTING_METHODS), "declining_rate_percent" => F.call(:number), "total_units" => F.call(:number),
        "business_use_percent" => F.call(:number), "cost_center" => F.call(:text, max: 60), "department" => F.call(:text, max: 60),
        "opening_accumulated_depreciation" => F.call(:number), "opening_carrying_amount" => F.call(:number), "opening_as_of" => F.call(:date),
        "convention" => F.call(:select, options: %w[full_month mid_month elapsed_months]), "notes" => F.call(:text, max: 1000)
      }.freeze

      module_function

      def category_for(type) = TYPES.dig(type.to_s, 0)

      def fields_for(category) = COMMON_FIELDS.merge(CATEGORY_FIELDS.fetch(category.to_s, {}))

      # Types matching a query (key, keywords or the localized label), best first. Empty query → all.
      def search(query, locale: I18n.locale)
        q = query.to_s.downcase.squish
        return TYPE_KEYS.dup if q.empty?
        TYPE_KEYS.filter_map do |key|
          label = I18n.t("billie.fixed_assets.types.#{key}", locale: locale, default: key.humanize).downcase
          words = TYPES[key][1]
          score = if label == q || key == q then 0
          elsif label.start_with?(q) || words.include?(q) then 1
          elsif label.include?(q) || words.any? { |w| w.start_with?(q) || q.include?(w) } then 2
          end
          [score, key] if score
        end.sort.map(&:last)
      end

      # Best type for free text (a name like "MacBook Pro 14"), or nil.
      def guess_type(text)
        words = text.to_s.downcase.scan(/[[:alnum:]]+/)
        return if words.empty?
        TYPE_KEYS.find { |key| (TYPES[key][1] & words).any? && key != "other_asset" }
      end

      def clean_details(raw) = clean(raw, DETAIL_KEYS.index_with { |key| COMMON_FIELDS[key] || CATEGORY_FIELDS.values.find { |f| f[key] }[key] })

      # Accounting Details fields, plus units_by_period (units-of-production usage, written by FixedAssets::Usage, not
      # by the Accounting Details form): {"YYYY-MM" => non-negative decimal string}, anything else dropped.
      def clean_accounting(raw)
        hash = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw.to_h
        cleaned = clean(hash, ACCOUNTING_FIELDS)
        usage = hash["units_by_period"] || hash[:units_by_period]
        cleaned["units_by_period"] = clean_usage(usage) unless usage.nil?
        cleaned
      end

      def clean_usage(raw)
        return {} unless raw.respond_to?(:to_h)
        raw.to_h.each_with_object({}) do |(period, units), out|
          key = period.to_s.strip
          next unless key.match?(/\A\d{4}-(0[1-9]|1[0-2])\z/)
          value = BigDecimal(units.to_s.delete(",").strip, exception: false)
          next unless value&.finite? && !value.negative? && value < BigDecimal(10)**13
          out[key] = value.to_s("F")
        end.sort.first(1200).to_h
      end

      # Keys whose value is out of range (the jsonb sections have no DB checks, so the model checks them).
      def accounting_errors(accounting)
        bad = []
        %w[capitalized_cost residual_value opening_accumulated_depreciation opening_carrying_amount total_units].each do |key|
          bad << key if accounting[key] && !begin
            BigDecimal(accounting[key]) >= 0
          rescue
            false
          end
        end
        %w[business_use_percent declining_rate_percent].each do |key|
          bad << key if accounting[key] && !((v = begin
            BigDecimal(accounting[key])
          rescue
            nil
          end) && v > 0 && v <= 100)
        end
        if (life = accounting["useful_life_months"]) && !(1..1200).cover?(life.to_i)
          bad << "useful_life_months"
        end
        if accounting["capitalized_cost"] && accounting["residual_value"] && BigDecimal(accounting["residual_value"]) > BigDecimal(accounting["capitalized_cost"])
          bad << "residual_value"
        end
        bad
      rescue ArgumentError
        bad
      end

      # Only known keys; blank → removed; values coerced to their field type, as JSON strings for decimals so
      # no float ever enters a figure. An unparseable number or date is dropped (the form shows it as missing).
      def clean(raw, fields)
        hash = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw.to_h
        hash.each_with_object({}) do |(key, value), out|
          key = key.to_s
          field = fields[key] or next
          next if value.nil? || value.to_s.strip.empty?
          coerced = case field[:type]
          when :number then begin
            BigDecimal(value.to_s.delete(",").strip).to_s("F")
          rescue
            nil
          end
          when :integer then begin
            Integer(value.to_s.strip, 10)
          rescue
            nil
          end
          when :date then begin
            Date.iso8601(value.to_s.strip).iso8601
          rescue
            nil
          end
          when :boolean then ActiveModel::Type::Boolean.new.cast(value)
          when :select then (field[:options].include?(value.to_s) ? value.to_s : nil)
          else value.to_s.gsub(/\p{Cc}/, " ").squish.first(field[:max] || 200)
          end
          out[key] = coerced unless coerced.nil?
        end
      end
    end
  end
end
