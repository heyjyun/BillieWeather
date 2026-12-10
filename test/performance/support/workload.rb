require "digest"
require "zip"

module BilliePerf
  # Helpers for workload_benchmark.rb. Test environment only.
  module Workload
    module_function

    def load_average = `sysctl -n vm.loadavg 2>/dev/null`.to_s[/[\d.]+/].to_f

    def rss_mb = `ps -o rss= -p #{Process.pid}`.to_i / 1024.0

    # Resident memory before and the peak while the block runs, and megabytes of heap pages Ruby added.
    # The sampler is one external process started before the block: spawning a child from this process
    # while the main thread deflates makes Zlib raise BufError (a main-thread signal artefact; Puma's request
    # threads are not affected).
    def peak_memory
      GC.start
      before = rss_mb
      log = Tempfile.new("billie-rss")
      sampler = Process.spawn("while :; do ps -o rss= -p #{Process.pid}; sleep 0.05; done", out: log.path, err: File::NULL)
      pages = GC.stat(:total_allocated_pages)
      begin
        yield
      ensure
        heap = GC.stat(:total_allocated_pages) - pages
        Process.kill("TERM", sampler)
        Process.wait(sampler)
      end
      peak = [before, rss_mb, File.read(log.path).split.map { |kb| kb.to_i / 1024.0 }.max.to_f].max
      log.close!
      {before_mb: before.round, peak_mb: peak.round, growth_mb: (peak - before).round, malloc_mb: (heap * 65_536 / 1_048_576.0).round}
    end

    # A digest of every cell value of every sheet, in order: equal digests mean an identical workbook content
    # (the file bytes differ between runs because the archive carries timestamps).
    def xlsx_cells_digest(bytes)
      digest = Digest::SHA256.new
      Zip::File.open_buffer(StringIO.new(bytes)) do |zip|
        zip.entries.map(&:name).grep(%r{\Axl/(worksheets/sheet\d+|sharedStrings|styles)\.xml\z}).sort.each do |name|
          digest << name << zip.read(name)
        end
      end
      digest.hexdigest
    end

    # A receipt with a deterministic file of `bytes` bytes in private storage.
    def receipt_with_file(user, bytes:, content_type: "image/jpeg", seed: 11)
      data = "\xFF\xD8\xFF\xE0".b + Random.new(seed + bytes).bytes(bytes - 4)
      receipt = Finance::Receipt.create!(user: user, source: "upload", filename: "perf-#{bytes}.jpg", content_type: content_type, byte_size: bytes,
        sha256: Digest::SHA256.hexdigest(data))
      receipt.file.attach(io: StringIO.new(data), filename: "perf-#{bytes}.jpg", content_type: content_type, identify: false)
      receipt
    end

    # How many file bytes the statements asked the database for: the whole file for `SELECT data`, the slice
    # for `substring(data ...)`.
    def blob_bytes_read(statements, size)
      statements.sum do |_, sql|
        next 0 unless sql.include?("private_storage_files")
        if (slice = sql[/substring\(.*?for (\d+)/i, 1]) then slice.to_i
        elsif sql.match?(/"data"|\bdata\b/) then size
        else
          0
        end
      end
    end

    # Counts Prophet fits (one per series) while the block runs.
    module FitCounter
      class << self
        attr_accessor :count
      end
      self.count = 0

      def fit(...)
        FitCounter.count += 1
        super
      end
    end

    def count_prophet_fits
      Prophet::Forecaster.prepend(FitCounter) unless Prophet::Forecaster < FitCounter
      before = FitCounter.count
      yield
      FitCounter.count - before
    end
  end
end
