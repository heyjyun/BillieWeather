#!/bin/bash
# Final full-suite run at a pinned HEAD export. Usage: final_suites.sh <sha>
# One heavy suite at a time, each inside a test slot. Logs in $S2/logs/final_*.log
source /private/tmp/claude-501/s/392641121415/scratchpad/fdv2/env.sh
SHA=$1; H=$S2/head; LOG=$S2/logs
rm -rf $H; mkdir -p $H
(cd $L && git archive $SHA | tar -x -C $H)
ln -s $L/node_modules $H/node_modules
cp -c -R $L/clients/universal/node_modules $H/clients/universal/node_modules
stamp() { echo "$1 $(date +%T) $(uptime | sed 's/.*averages: //')"; }
run() { name=$1; shift; { stamp START; echo "CMD: $*"; "$@"; echo "EXIT $?"; stamp END; } > $LOG/final_$name.log 2>&1; }
cd $H && run build bash -c 'yarn build && yarn build:css'
# Rails: DB name for an export (no .git) is untitled_application_testfdv2
cd $H && export TEST_ENV_NUMBER=fdv2 RAILS_ENV=test
run rails_prepare $SLOT mise exec -- bin/rails db:test:prepare
run rails $SLOT mise exec -- bin/rails test
unset TEST_ENV_NUMBER RAILS_ENV
cd $H/clients/universal && run tsc $SLOT npx tsc --noEmit
cd $H/clients/universal && run vitest $SLOT npx vitest run
dropdb -h /tmp --if-exists bw_identity_fdv2_test; createdb -h /tmp bw_identity_fdv2_test
cd $H/services/identity-api && IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_fdv2_test run identity $SLOT uv run --frozen pytest -q -rs
cd $H/billieforecast && run forecast $SLOT uv run --frozen pytest -q -rs
cd $H/ops/cloudflare && run cloudflare node --test
# ops tests need a git repo with history: fetch SHA into a scratch repo
rm -rf $S2/opshead; mkdir -p $S2/opshead; cd $S2/opshead && git init -q -b main && git fetch -q $L $(cd $L && git rev-parse $SHA) && git reset -q --hard FETCH_HEAD
cd $S2/opshead && run ops_py $SLOT mise exec -- uv run --python 3.13 --with pytest pytest ops/test_*.py ops/cloud-run -q -rs
cd $S2/opshead && run ops_sh bash -c 'for f in ops/test_*.sh; do echo "== $f"; bash "$f" || echo "FAILED $f"; done'
cd $S2/opshead && run ops_extra $SLOT mise exec -- $H/services/identity-api/.venv/bin/python -m pytest ops/cloudflare ops/local-production -q -rs -p no:cacheprovider
export RUSTUP_HOME="$HOME/.billieweather-dev/rust-toolchain/rustup" CARGO_HOME="$HOME/.billieweather-dev/rust-toolchain/cargo" CARGO_TARGET_DIR=/private/tmp/claude-501/s/392641121415/scratchpad/fdv/cargo-target
export PATH="$CARGO_HOME/bin:$PATH"
cd $H/clients/universal/src-tauri && run cargo $SLOT cargo test --locked -j 3
echo FINALDONE > $LOG/final_done
