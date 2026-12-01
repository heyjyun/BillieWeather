ENV["BUNDLE_GEMFILE"] ||= File.expand_path("../Gemfile", __dir__)

require "bundler/setup" # Set up gems listed in the Gemfile.
# Ruby 4.0.10 raises RuntimeError ("should not compile with coverage") from InstructionSequence#to_binary while
# Coverage is running, and bootsnap 1.24.3's startup probe only rescues TypeError. Test processes that start
# SimpleCov before booting (parallel_tests runs `ruby -Itest -e require ...`) therefore crash. Skip only the
# compile cache in that case; the load-path cache stays on, and normal boots (servers, Production) are unchanged.
ENV["DISABLE_BOOTSNAP_COMPILE_CACHE"] ||= "1" if defined?(Coverage) && Coverage.respond_to?(:running?) && Coverage.running?
require "bootsnap/setup" # Speed up boot time by caching expensive operations.
