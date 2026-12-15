#!/usr/bin/env bash
# Weekly factory tune-up: collect a digest of the week (factory-tune-digest.sh),
# start a box on it running /factory-tune, keep the transcript.
# Scheduled by the rabble-tune.timer user unit (docs/discobox.md, "Factory
# tune-up"); run it by hand to tune now.
#
#   TUNE_SOURCE   what the box checks out (default: the GitHub main branch)
#   TUNE_HARNESS  harness config (default aperture-qa: its GitHub binding can
#                 list, create and comment on issues, nothing more)
#   TUNE_LOGDIR   digests and transcripts (default ~/.local/state/rabble-tune)
set -euo pipefail
: "${DISCOBOX:=discobox}"
: "${TUNE_SOURCE:=https://github.com/rothgar/rabble.radio@main}"
: "${TUNE_HARNESS:=aperture-qa}"
: "${TUNE_LOGDIR:=$HOME/.local/state/rabble-tune}"
here=$(cd "$(dirname "$0")" && pwd)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
digest="$TUNE_LOGDIR/$stamp/factory-digest"
log="$TUNE_LOGDIR/$stamp/transcript.log"
mkdir -p "$digest"
"$here/factory-tune-digest.sh" "$digest"

id=$("$DISCOBOX" run -d -H "$TUNE_HARNESS" -i "$digest" "$TUNE_SOURCE" \
  -p 'Run /factory-tune. The digest is the factory-digest source in /workspace.' | awk '/^sbx_/ {print $1; exit}')
[ -n "$id" ] || { echo "factory-tune: no box started" >&2; exit 1; }
"$DISCOBOX" tag "$id" job=tune --description "Weekly factory tune-up" >/dev/null 2>&1 || true
echo "factory-tune: box $id, transcript $log"

timeout 3600 "$DISCOBOX" wait "$id" --until finished --until exit >/dev/null 2>&1 || true
"$DISCOBOX" capture "$id" --trim --scrollback 400 > "$log" 2>&1 || true
"$DISCOBOX" rm "$id" >/dev/null 2>&1 || true
# Keep the last eight weeks of digests.
ls -1d "$TUNE_LOGDIR"/*/ 2>/dev/null | sort | head -n -8 | xargs -r rm -r --
tail -n 25 "$log"
