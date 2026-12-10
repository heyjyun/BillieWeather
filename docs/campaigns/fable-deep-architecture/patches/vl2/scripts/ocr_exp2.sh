#!/bin/bash
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
cd $S2/ocr/clients/universal
export VL2_TIMING_LOG=$S2/logs/ocr_timing.tsv
run() { tag=$1; shift; echo "=== $tag START $(date +%T) $(uptime | sed 's/.*averages: //')"; "$@" > $S2/logs/ocr_$tag.log 2>&1; rc=$?; echo "=== $tag EXIT $rc END $(date +%T) $(uptime | sed 's/.*averages: //')"; grep -E 'Hook timed out|Tests |Test Files' $S2/logs/ocr_$tag.log; }
burn() { for i in $(seq 1 $1); do ( while :; do :; done ) & done; }
burn 12
for i in 1; do VL2_POOL=timing-burn12-r$i run t5_timing_burn24_r$i npx vitest run test/ocr/browser.timing.test.ts; done
for i in 1 2; do VL2_POOL=ctxclose-burn24-r$i run t6_ctxclose_burn24_r$i npx vitest run test/ocr/browser.ctxclose.test.ts; done
for i in 1 2; do VL2_POOL=longclose-burn24-r$i run t8_longclose_burn24_r$i npx vitest run test/ocr/browser.longclose.test.ts; done
kill $(jobs -p) 2>/dev/null; wait 2>/dev/null
for i in 1; do VL2_POOL=timing-noburn-r$i run t7_timing_noburn_r$i npx vitest run test/ocr/browser.timing.test.ts; done
echo DONE
