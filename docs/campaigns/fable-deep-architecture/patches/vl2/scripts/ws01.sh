#!/bin/bash
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
SHA=f653bb51; D=$S2/ws01; P=$L/docs/campaigns/fable-deep-architecture/patches/vl2
rm -rf $D; mkdir -p $D; (cd $L && git archive $SHA | tar -x -C $D); ln -s $L/node_modules $D/node_modules
mkdir -p $D/test/vl2; cp $P/vl2_api_v1_token_test.rb $P/b/vl2b_nul_password_paths_test.rb $P/c/google_assertion_issuer_case_probe_test.rb $D/test/vl2/
cp $P/b/test_vl2b_identity_races.py $P/test_vl2_f1_binding.py $D/services/identity-api/tests/
{
echo "START $(date +%T) SHA $SHA load $(uptime | sed 's/.*averages: //')"
cd $D && (yarn build; yarn build:css) >/dev/null 2>&1
export TEST_ENV_NUMBER=fdv2w RAILS_ENV=test
mise exec -- bin/rails db:test:prepare 2>&1 | tail -1
echo "### rails"
PARALLEL_WORKERS=2 mise exec -- bin/rails test test/vl2 test/integration/platform_oauth_isolation_test.rb test/integration/api_v1_session_cookie_test.rb test/services/platform_oauth_revocation_test.rb test/integration/client_api_google_session_test.rb test/integration/password_control_characters_test.rb test/integration/platform_oauth_gate_test.rb 2>&1 | grep -E 'tests,|ERROR|FAIL|Expected|Error:' | head -30
unset TEST_ENV_NUMBER RAILS_ENV
echo "### identity"
dropdb -h /tmp --if-exists bw_identity_fdv2w_test; createdb -h /tmp bw_identity_fdv2w_test
cd $D/services/identity-api && IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_fdv2w_test uv run --frozen pytest tests/test_vl2b_identity_races.py tests/test_registration_lock_order.py tests/test_vl2_f1_binding.py tests/test_google_binding.py tests/test_registration.py -q -p no:cacheprovider -rfE 2>&1 | grep -E '^(FAILED|ERROR)|passed|failed' | tail -15
dropdb -h /tmp --if-exists bw_identity_fdv2w_test
echo "### cargo google_loopback"
export RUSTUP_HOME="$HOME/.billieweather-dev/rust-toolchain/rustup" CARGO_HOME="$HOME/.billieweather-dev/rust-toolchain/cargo" CARGO_TARGET_DIR=/private/tmp/claude-501/s/392641121415/scratchpad/fdv/cargo-target PATH="$HOME/.billieweather-dev/rust-toolchain/cargo/bin:$PATH"
cd $D/clients/universal/src-tauri && cargo test --locked -j 3 google_loopback 2>&1 | grep -E 'test result|FAILED|panicked|error' | head
echo "END $(date +%T) load $(uptime | sed 's/.*averages: //')"
} > $S2/logs/ws01.log 2>&1
cd $S2 && dropdb -h /tmp --if-exists untitled_application_testfdv2w
echo WS01DONE >> $S2/logs/ws01.log
