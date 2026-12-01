require "csv"
require "digest"

module DemoStudio
  # The pre-generated synthetic library (BillieWeather Synthetic Financial Dataset, generator 1.2.0),
  # shipped with the application in vendor/demo_studio_library so Production can load it with no upload and
  # no Terminal. Only the demo profiles D1-D7 are shipped. The test profiles T1-T6, including the
  # holdouts T1 and T4, are never copied, loaded or read. See vendor/demo_studio_library/README.md.
  #
  # Every file is read through its profile manifest: a path that the manifest does not list, or whose
  # SHA-256 differs from it, is refused. A profile is offered only if its manifest says it is synthetic,
  # dataset_kind "demo" and not a holdout. Files under evaluation/ are ground truth. LibraryImporter never
  # imports them; only the Evaluator and the workspace's ground_truth column read them.
  module Library
    ROOT = Rails.root.join("vendor/demo_studio_library")
    GENERATOR_VERSION = "1.2.0"
    PREFIX = "library:"

    class Invalid < StandardError; end

    class Profile
      attr_reader :id, :dir, :manifest

      def initialize(dir, manifest)
        @dir = dir
        @manifest = manifest
        @id = manifest.fetch("profile_id")
        @files = manifest.fetch("files").index_by { |file| file.fetch("path") }
      end

      def key = "#{PREFIX}#{id}"
      def name = manifest.fetch("display_name")
      def as_of = Date.iso8601(manifest.fetch("as_of"))
      def history_start = Date.iso8601(manifest.fetch("history_start"))
      def currency = manifest.fetch("profile_currency")
      def currencies = Array(manifest.fetch("currencies"))
      def foreign_currencies = currencies - [currency]
      def counts = manifest.fetch("counts")
      def empty? = manifest["empty"] == true
      def seed = manifest.fetch("base_seed")
      def generator_version = manifest.fetch("generator_version")

      # Whole months of history the profile holds (60 for generator 1.2.0).
      def history_months = (as_of.year * 12 + as_of.month) - (history_start.year * 12 + history_start.month) + 1

      # One line from profile.md: the persona summary (the first paragraph after the title).
      def summary
        @summary ||= read("profile.md").lines.map(&:strip).reject { |line| line.empty? || line.start_with?("#", "|", "-", "*") }.first.to_s.first(400)
      end

      def shipped?(path) = @files.key?(path) && dir.join(path).file?

      # The file's bytes, after its SHA-256 has been checked against the manifest.
      def read(path)
        entry = @files[path] or raise Invalid, "#{id}: #{path} is not listed in the manifest"
        full = dir.join(path)
        raise Invalid, "#{id}: #{path} is not shipped" unless full.file? && full.to_s.start_with?(dir.to_s + "/")
        data = File.binread(full)
        raise Invalid, "#{id}: #{path} does not match its manifest checksum" unless Digest::SHA256.hexdigest(data) == entry.fetch("sha256")
        data.force_encoding(Encoding::UTF_8)
      end

      def csv(path) = shipped?(path) ? CSV.parse(read(path), headers: true).map(&:to_h) : []

      # Bank statement files in manifest order (oldest first within an account).
      def statement_paths
        manifest.fetch("files").filter_map { |file| file["path"] if file["role"] == "import_bank_csv" }.sort
      end

      def ground_truth
        JSON.parse(read("evaluation/ground_truth_v1.json")).tap do |truth|
          raise Invalid, "#{id}: unexpected ground truth schema" unless truth["dataset"] == "demo-studio-ground-truth-v1" && truth["synthetic"] == true
        end
      end
    end

    module_function

    def all
      @all ||= Dir[ROOT.join("D*", "manifest.json")].sort.filter_map do |path|
        manifest = JSON.parse(File.read(path))
        next unless manifest["synthetic"] == true && manifest["dataset_kind"] == "demo" && manifest["holdout"] == false &&
          manifest["generator_version"] == GENERATOR_VERSION && manifest["profile_id"].to_s.match?(/\AD\d+\z/)
        profile = Profile.new(Pathname(path).dirname, manifest)
        [profile.key, profile]
      end.to_h.freeze
    end

    def keys = all.keys

    def key?(key) = all.key?(key.to_s)

    def fetch(key) = all.fetch(key.to_s) { raise Invalid, "unknown library profile #{key}" }
  end
end
