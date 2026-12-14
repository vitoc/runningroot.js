#!/usr/bin/env bash
# Run a strategy N times under the measuring harness and append one CSV row per run.
# Usage: bash experiments/loop.sh chase4.js 20
set -u
cd "$(dirname "$0")/.."
STRAT=${1:-chase4.js}; N=${2:-20}
VER=$(git describe --tags --always --dirty)
OUT=logs/loop.csv
[ -f "$OUT" ] || echo "run,version,strategy,completed,ready_to_complete_s,first_catch_s,chicken2_seen,dir" > "$OUT"
for i in $(seq 1 "$N"); do
  L=logs/loop-$(date +%Y%m%d-%H%M%S).log
  TRACE=1 timeout 70 node experiments/measure.js "$STRAT" 1 > "$L" 2>&1
  secs=$(grep -h MEASURE "$L" | sed -E 's/.*ready->complete=([^ ]+)s.*/\1/')
  dir=$(grep -h MEASURE "$L" | sed -E 's/.*\((.*)\)/\1/')
  ff=$(grep -m1 'first frame' "$L" | sed -E 's/^\[chase ([0-9.]+)s\].*/\1/')
  fc=$(grep -m1 'CAUGHT' "$L" | sed -E 's/^\[chase ([0-9.]+)s\].*/\1/')
  first_catch=""; [ -n "$ff" ] && [ -n "$fc" ] && first_catch=$(awk "BEGIN{printf \"%.2f\", $fc-$ff}")
  seen=$(grep -q 'spotted Chicken2' "$L" && echo yes || echo no)
  done_=$([ -n "$secs" ] && echo yes || echo no)
  echo "$i,$VER,$STRAT,$done_,${secs},${first_catch},$seen,\"$dir\"" >> "$OUT"
  echo "run $i: completed=$done_ ready->complete=${secs:-n/a}s first_catch=${first_catch:-n/a}s chicken2_seen=$seen"
done
