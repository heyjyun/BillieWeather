#!/bin/bash
# Verify 03f9ba9e (Rails) and 5e72e57b (client) in clean exports, plus "fails before the fix" on their parents.
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
LOG=$S2/logs; P=$L/docs/campaigns/fable-deep-architecture/patches/vl2
stamp() { echo "$1 $(date +%T) load $(uptime | sed 's/.*averages: //')"; }
# --- Rails 03f9ba9e ---
R=$S2/r03f; rm -rf $R; mkdir -p $R; (cd $L && git archive 03f9ba9e | tar -x -C $R); ln -s $L/node_modules $R/node_modules
mkdir -p $R/test/vl2; cp $P/iso_date_long_input_test.rb $R/test/vl2/
{
  stamp START
  cd $R && yarn build >/dev/null 2>&1 && yarn build:css >/dev/null 2>&1; echo "assets exit $?"
  export TEST_ENV_NUMBER=fdv2 RAILS_ENV=test
  mise exec -- bin/rails runner 'puts ActiveRecord::Base.connection_db_config.database' 2>/dev/null
  mise exec -- bin/rails db:test:prepare 2>&1 | tail -2
  echo "### own + adjacent at 03f9ba9e"
  mise exec -- bin/rails test test/services/finance/iso_date_test.rb test/integration/finance_budgets_controller_test.rb test/integration/finance_tax_department_test.rb test/integration/client_api_tax_test.rb test/controllers/finance/categories_controller_test.rb 2>&1 | grep -aE 'tests, |FAIL|ERROR|Error:|Failure:' | head -30
  echo "### vl2 long-input test at 03f9ba9e"
  mise exec -- bundle exec ruby -Itest test/vl2/iso_date_long_input_test.rb 2>&1 | grep -aE 'tests, |FAIL|ERROR|ArgumentError|exceeds' | head -20
  echo "### parent 03f9ba9e~1: same vl2 test (sources swapped)"
  rm -rf $R/app; (cd $L && git archive 03f9ba9e~1 app | tar -x -C $R)
  mise exec -- bundle exec ruby -Itest test/vl2/iso_date_long_input_test.rb 2>&1 | grep -aE 'tests, |FAIL|ERROR|NameError|uninitialized' | head -20
  echo "### parent: own iso_date_test (should fail: module absent)"
  mise exec -- bundle exec ruby -Itest test/services/finance/iso_date_test.rb 2>&1 | grep -aE 'tests, |NameError|uninitialized' | head -5
  stamp END
} > $LOG/r03f9ba9e.log 2>&1
unset TEST_ENV_NUMBER RAILS_ENV
# --- client 5e72e57b ---
C=$S2/c5e7; rm -rf $C; mkdir -p $C; (cd $L && git archive 5e72e57b | tar -x -C $C); ln -s $L/node_modules $C/node_modules; cp -c -R $L/clients/universal/node_modules $C/clients/universal/node_modules
{
  stamp START
  cd $C/clients/universal
  echo "### own + adjacent at 5e72e57b"
  npx vitest run test/searchFold.test.ts test/recurring test/accounts test/budgets.test.tsx test/budgetsWeb.test.tsx test/transactionsList.test.tsx 2>&1 | grep -E 'Test Files|Tests |FAIL|×' | head -30
  npx tsc --noEmit 2>&1 | tail -3; echo "tsc exit ${PIPESTATUS[0]}"
  echo "### new tests against parent sources"
  rm -rf src $S2/c5e7tmp; mkdir -p $S2/c5e7tmp; (cd $L && git archive 5e72e57b~1 clients/universal/src | tar -x -C $S2/c5e7tmp); cp -R $S2/c5e7tmp/clients/universal/src ./src
  npx vitest run test/searchFold.test.ts test/recurring/recurringA11y.test.tsx 2>&1 | grep -E 'Test Files|Tests |FAIL|×' | head -20
  stamp END
} > $LOG/c5e72e57b.log 2>&1
echo SONNETDONE >> $LOG/c5e72e57b.log
