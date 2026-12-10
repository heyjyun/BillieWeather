#!/bin/bash
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
cd $S2/ocr/clients/universal
export VL2_TIMING_LOG=$S2/logs/ocr_timing.tsv
run() { tag=$1; shift; echo "=== $tag START $(date +%T) $(uptime | sed 's/.*averages: //')"; "$@" > $S2/logs/ocr_$tag.log 2>&1; rc=$?; echo "=== $tag EXIT $rc END $(date +%T) $(uptime | sed 's/.*averages: //')"; grep -E 'Hook timed out|Tests |Test Files|vl2 timing' $S2/logs/ocr_$tag.log; }
burn() { for i in $(seq 1 $1); do ( while :; do :; done ) & done; }
stopburn() { kill $(jobs -p) 2>/dev/null; wait 2>/dev/null; }
VL2_POOL=forks run t1_ambient npx vitest run test/ocr/browser.timing.test.ts
VL2_POOL=forks run real1_ambient npx vitest run test/ocr/browser.real.test.ts
burn 24
VL2_POOL=forks-burn24 run t2_burn24 npx vitest run test/ocr/browser.timing.test.ts
VL2_POOL=forks-burn24 run real2_burn24 npx vitest run test/ocr/browser.real.test.ts
VL2_POOL=threads-burn24 run t3_threads_burn24 npx vitest run --pool=threads test/ocr/browser.timing.test.ts
VL2_POOL=forks-burn24-hook60 run real3_burn24_hook60 npx vitest run --hookTimeout=60000 test/ocr/browser.real.test.ts
stopburn
echo DONE
