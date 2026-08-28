#!/bin/sh
# Run every check script and print one PASS/FAIL line each.
#
# The repo has no test runner on purpose — each check is a script that drives
# a real browser against the stubs and asserts a property. This just runs them
# all so a change can be judged in one go.
#
#   sh scripts/stubs.sh          # once, to bring the servers up
#   sh scripts/run-checks.sh
#
# Full output for each lands in $OUT (default /tmp/ebutech-checks).
cd "$(dirname "$0")/.." || exit 1
OUT="${CHECK_LOGS:-/tmp/ebutech-checks}"
mkdir -p "$OUT"
FAILED=""
for f in scripts/check-*.js scripts/sweep-account.js scripts/boot-check.js scripts/admin-boot-check.js; do
  [ -f "$f" ] || continue
  n=$(basename "$f" .js)
  if node "$f" > "$OUT/$n.log" 2>&1; then
    echo "PASS  $n"
  else
    echo "FAIL  $n"
    FAILED="$FAILED $n"
  fi
done
echo ""
if [ -n "$FAILED" ]; then
  echo "FAILING:$FAILED"
  echo "(full output in $OUT/)"
  exit 1
fi
echo "ALL GREEN"
