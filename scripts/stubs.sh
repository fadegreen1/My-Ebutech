#!/bin/sh
# Start (or restart) the three stub servers the check scripts need:
#   4601 account · 4602 worker · 4603 admin
#
# IN A FILE, NOT INLINE. `pkill -f account-stub` typed into a compound shell
# command matches the shell running it and kills the caller (exit 144), which
# looks exactly like the stub crashing.
#
#   sh scripts/stubs.sh
SP="${STUB_LOGS:-/tmp/ebutech-stubs}"
mkdir -p "$SP"
cd "$(dirname "$0")/.." || exit 1
for s in account-stub worker-stub admin-stub; do
  PID=$(ps -eo pid,args | grep "[s]cripts/$s.js" | awk '{print $1}')
  [ -n "$PID" ] && kill $PID 2>/dev/null
done
sleep 1
nohup node scripts/account-stub.js > "$SP/account.log" 2>&1 &
nohup node scripts/worker-stub.js  > "$SP/worker.log"  2>&1 &
nohup node scripts/admin-stub.js   > "$SP/admin.log"   2>&1 &
sleep 3
curl -s -o /dev/null -w "account:%{http_code}  " http://localhost:4601/account
curl -s -o /dev/null -w "worker:%{http_code}  "  http://localhost:4602/worker/dashboard
curl -s -o /dev/null -w "admin:%{http_code}\n"   http://localhost:4603/admin/dashboard
echo "logs in $SP"
