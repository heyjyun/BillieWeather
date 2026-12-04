require "test_helper"
require "tmpdir"

# Finance::LocalOcr runs a local OCR command (docs/qa/ocr/DEFECTS.md D-03). The commands here are
# small Ruby one-liners standing in for that command; no real OCR engine and no real documents.
class Finance::LocalOcrTest < ActiveSupport::TestCase
  RUBY = RbConfig.ruby

  def ruby_command(code) = [RUBY, "-e", code]

  def ocr_json(line_count)
    lines = Array.new(line_count) { |index| {text: "SYNTHETIC ITEM #{index} 1.00", confidence: 0.9, x: 10, y: index * 20, width: 200, height: 16} }
    JSON.generate({engine: {id: "fake-ocr", version: "1"}, pages: [{page: 1, width: 600, height: line_count * 20, rotation: 0, lines: lines}]})
  end

  def elapsed
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    result = yield
    [result, Process.clock_gettime(Process::CLOCK_MONOTONIC) - started]
  end

  test "a result larger than the 64 KB pipe buffer is read completely and quickly" do
    json = ocr_json(2_000)
    assert_operator json.bytesize, :>, 150_000
    # The payload goes through a file: one argument over 128 KiB exceeds Linux's MAX_ARG_STRLEN (E2BIG).
    # LocalOcr itself only ever passes the languages and an image path on the command line.
    Tempfile.create(["ocr-result", ".json"]) do |file|
      file.write(json)
      file.flush
      (output, status), seconds = elapsed { Finance::LocalOcr.run(*ruby_command("STDOUT.write(File.read(ARGV[0]))"), file.path) }
      assert status.success?
      assert_equal json, output
      assert_operator seconds, :<, 10
      parsed = Finance::LocalOcr.parse_output(output)
      assert_equal 2_000, parsed[:lines].length
      assert_equal "fake-ocr 1", parsed[:engine]
    end
  end

  test "a large stderr does not block the command either" do
    (output, status), seconds = elapsed { Finance::LocalOcr.run(*ruby_command("STDERR.write('e' * 300_000); STDOUT.write('ok')")) }
    assert status.success?
    assert_equal "ok", output
    assert_operator seconds, :<, 10
  end

  test "output above the cap is refused" do
    assert_equal [nil, nil], Finance::LocalOcr.run(*ruby_command("STDOUT.write('x' * 200_000)"), max_output: 100_000)
  end

  test "on timeout the command and the processes it started are killed and reaped" do
    Dir.mktmpdir do |dir|
      pid_file = File.join(dir, "child.pid")
      code = "child = Process.spawn(#{RUBY.dump}, '-e', 'sleep 60'); File.write(#{pid_file.dump}, child.to_s); sleep 60"
      result, seconds = elapsed { Finance::LocalOcr.run(*ruby_command(code), timeout: 1) }
      assert_equal [nil, nil], result
      assert_operator seconds, :<, 10
      child = File.read(pid_file).to_i
      assert_operator child, :>, 0
      gone = 50.times.any? do
        Process.kill(0, child)
        sleep 0.1
        false
      rescue Errno::ESRCH
        true
      end
      assert gone, "the grandchild process survived the timeout"
    end
  end

  test "recognize returns rows from a configured command with a large result" do
    Dir.mktmpdir do |dir|
      json_file = File.join(dir, "result.json")
      File.write(json_file, ocr_json(1_500))
      command = File.join(dir, "fake-ocr")
      File.write(command, "#!/bin/sh\nexec #{RUBY.dump} -e 'STDOUT.write(File.read(ARGV[0]))' #{json_file.dump}\n")
      File.chmod(0o700, command)
      with_env("BILLIE_OCR_ENABLED" => "1", "BILLIE_LOCAL_OCR_COMMAND" => command) do
        result = Finance::LocalOcr.recognize("\xFF\xD8\xFFsynthetic".b, "image/jpeg")
        assert_equal 1_500, result[:lines].length
        assert_equal "SYNTHETIC ITEM 0 1.00", result[:lines].first[:text]
      end
    end
  end

  # OCR Stage F (F1): the server never looks for a Tesseract (or any other) binary on its own. Only the
  # command named in BILLIE_LOCAL_OCR_COMMAND can run, so a `tesseract` on PATH is never used.
  test "a tesseract executable on PATH is never run when no command is configured" do
    Dir.mktmpdir do |dir|
      marker = File.join(dir, "ran")
      %w[tesseract billie-vision-cli].each do |name|
        File.write(File.join(dir, name), "#!/bin/sh\ntouch #{marker.dump}\necho '{\"pages\":[]}'\n")
        File.chmod(0o700, File.join(dir, name))
      end
      with_env("BILLIE_OCR_ENABLED" => "1", "BILLIE_LOCAL_OCR_COMMAND" => nil, "PATH" => "#{dir}:#{ENV["PATH"]}") do
        assert_not Finance::LocalOcr.available?
        assert_nil Finance::LocalOcr.recognize("\x89PNG\r\n\x1A\nsynthetic".b, "image/png")
      end
      assert_not File.exist?(marker), "an executable found on PATH was run"
    end
  end

  private

  def with_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| ENV[key] = value }
  end
end
