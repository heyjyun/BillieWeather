module Finance
  module Reports
    # Reports 2.0 registries (docs/architecture/reports-2.md): the same language-neutral JSON files the
    # TypeScript side imports (packages/reporting/registry/*.json), plus the resolver lexicon
    # (packages/reporting/lexicon/resolve.json). They ship in the deployed tree: the Rails image copies the
    # whole repository (Dockerfile `COPY . .`, ops/cloud-run/rails.Dockerfile `COPY . .`, and
    # ops/cloud-run/build-release.sh archives `packages`), and .dockerignore does not exclude packages/.
    # Loaded once per process and frozen.
    module Registry
      ROOT = Rails.root.join("packages/reporting")
      FILES = {metrics: "registry/metrics.json", dimensions: "registry/dimensions.json", visualizations: "registry/visualizations.json",
               templates: "registry/templates.json", exports: "registry/exports.json"}.freeze
      LISTS = {metrics: "metrics", dimensions: "dimensions", visualizations: "visualizations", templates: "templates", exports: "formats"}.freeze

      module_function

      def metrics = data[:metrics]
      def dimensions = data[:dimensions]
      def visualizations = data[:visualizations]
      def templates = data[:templates]
      def export_formats = data[:exports]

      def metric(id) = lookup(:metrics, id)
      def dimension(id) = lookup(:dimensions, id)
      def visualization(id) = lookup(:visualizations, id)
      def template(id) = lookup(:templates, id)
      def export_format(id) = lookup(:exports, id)

      # A deep copy of a system template's definition stamped with its reference (definitionFromTemplate).
      def definition_from_template(id)
        entry = template(id) or raise ArgumentError, "Unknown template #{id}"
        copy = entry["definition"].deep_dup
        copy["template"] = {"id" => entry["id"], "version" => entry["version"]}
        copy["origin"] = {"kind" => "system", "level" => 0}
        copy
      end

      # Templates the workspace can use given the features/data it has (availableTemplates).
      def available_templates(features)
        have = Array(features).map(&:to_s)
        templates.select { |entry| (entry["requires"] - have).empty? }
      end

      def lexicon
        @lexicon ||= deep_freeze(JSON.parse(ROOT.join("lexicon/resolve.json").read))
      end

      def data
        @data ||= FILES.to_h { |key, path| [key, deep_freeze(JSON.parse(ROOT.join(path).read).fetch(LISTS.fetch(key)))] }.freeze
      end

      def index
        @index ||= data.transform_values { |list| list.index_by { |entry| entry["id"] }.freeze }.freeze
      end

      def lookup(list, id)
        (id.is_a?(String) || id.is_a?(Symbol)) ? index[list][id.to_s] : nil
      end

      def reset!
        @data = @index = @lexicon = nil
      end

      def deep_freeze(value)
        case value
        when Hash then value.each_value { |v| deep_freeze(v) }.freeze
        when Array then value.each { |v| deep_freeze(v) }.freeze
        else value.freeze
        end
      end
    end
  end
end
