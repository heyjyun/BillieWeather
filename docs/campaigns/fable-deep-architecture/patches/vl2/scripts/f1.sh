#!/bin/bash
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
D=$S2/f1; rm -rf $D; mkdir -p $D; (cd $L && git archive 75fd0e8d | tar -x -C $D); ln -s $L/node_modules $D/node_modules; cp -c -R $L/clients/universal/node_modules $D/clients/universal/node_modules
cp $L/docs/campaigns/fable-deep-architecture/patches/vl2/test_vl2_f1_binding.py $D/services/identity-api/tests/
dropdb -h /tmp --if-exists bw_identity_fdv2_test; createdb -h /tmp bw_identity_fdv2_test
{
echo "START $(date +%T) load $(uptime | sed 's/.*averages: //')"
cd $D/services/identity-api && IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_fdv2_test uv run --frozen pytest tests/test_google_binding.py tests/test_google.py tests/test_assertions.py tests/test_vl2_f1_binding.py -q -p no:cacheprovider 2>&1 | tail -25
cd $D/clients/universal && npx vitest run test/googleFlow.test.ts test/googleSignIn.test.tsx test/register.test.tsx test/privacy.test.ts 2>&1 | grep -E 'Test Files|Tests |FAIL|×' | head
npx tsc --noEmit 2>&1 | tail -3; echo "tsc exit ${PIPESTATUS[0]}"
echo "END $(date +%T) load $(uptime | sed 's/.*averages: //')"
} > $S2/logs/f1_75fd0e8d.log 2>&1
echo F1DONE >> $S2/logs/f1_75fd0e8d.log
