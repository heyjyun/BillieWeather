#!/bin/bash
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
D=$S2/x384; rm -rf $D; mkdir -p $D; (cd $L && git archive 384746db | tar -x -C $D); ln -s $L/node_modules $D/node_modules
mkdir -p $D/test/vl2; cp $L/docs/campaigns/fable-deep-architecture/patches/vl2/iso_date_long_input_test.rb $D/test/vl2/
cd $D && export TEST_ENV_NUMBER=fdv2x RAILS_ENV=test
{
echo "START $(date +%T) load $(uptime | sed 's/.*averages: //')"
yarn build >/dev/null 2>&1; yarn build:css >/dev/null 2>&1
mise exec -- bin/rails db:test:prepare 2>&1 | tail -2
PARALLEL_WORKERS=1 mise exec -- bin/rails test test/vl2/iso_date_long_input_test.rb test/services/finance/iso_date_test.rb test/integration/finance_budgets_controller_test.rb 2>&1 | grep -E 'tests,|Error|FAIL' | head
echo "END $(date +%T) load $(uptime | sed 's/.*averages: //')"
} > $S2/logs/fix384.log 2>&1
dropdb -h /tmp --if-exists untitled_application_testfdv2x
echo FIXDONE >> $S2/logs/fix384.log
