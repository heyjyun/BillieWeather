#!/bin/bash
# For each client commit: export, clone node_modules, run its own test files + adjacent, tsc. Logs per commit.
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
for spec in "$@"; do
  c=${spec%%:*}; extra=${spec#*:}; [ "$extra" = "$spec" ] && extra=""
  D=$S2/cc/$c; rm -rf $D; mkdir -p $D
  (cd $L && git archive $c | tar -x -C $D)
  ln -s $L/node_modules $D/node_modules; cp -c -R $L/clients/universal/node_modules $D/clients/universal/node_modules
  tests=$(cd $L && git show --name-only --format= $c | grep -E '^(clients/universal/test|packages/[^/]+/test)/.*\.test\.tsx?$' | sed 's#^clients/universal/##; s#^packages/#../../packages/#')
  cd $D/clients/universal
  { echo "### $c $(cd $L && git log -1 --format=%s $c | cut -c1-100)"; echo "TESTS: $tests $extra"; echo "START $(date +%T) $(uptime | sed 's/.*averages: //')";
    npx vitest run $tests $extra 2>&1 | grep -E '✓|✗|×|FAIL|Test Files|Tests |Error' | grep -v '^ *✓' | tail -40
    echo "--- tsc"; npx tsc --noEmit 2>&1 | tail -5; echo "tsc exit ${PIPESTATUS[0]}"; echo "END $(date +%T)"; } > $S2/logs/cc_$c.log 2>&1
  cd $S2; rm -rf $D
done
echo ALLDONE2
