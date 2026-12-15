#!/usr/bin/env bash
# Collect a week of factory facts into one directory for the tune-up box
# (scripts/factory-tune-box.sh, the factory-tune skill). Only settings, counts
# and error messages: no credentials files, and env values whose names look
# secret are replaced with "<redacted>".
#
#   scripts/factory-tune-digest.sh OUTDIR
#
#   TUNE_DAYS          window in days (default 7)
#   TUNE_MANAGER       manager box (default sbx_vvtkgphfw4xnbbss)
#   TUNE_FLUX          homelab-flux checkout (default ~/src/homelab-flux)
#   TUNE_EVAL          agent-eval checkout (default ~/src/qb2/agent-eval)
#   TUNE_SWITCHYARD    Switchyard URL (default https://switchyard.gerbil-dragon.ts.net)
set -euo pipefail
out=${1:?usage: factory-tune-digest.sh OUTDIR}
: "${DISCOBOX:=discobox}"
: "${TUNE_DAYS:=7}"
: "${TUNE_REPO:=rothgar/rabble.radio}"
: "${TUNE_MANAGER:=sbx_vvtkgphfw4xnbbss}"
: "${TUNE_FLUX:=$HOME/src/homelab-flux}"
: "${TUNE_EVAL:=$HOME/src/qb2/agent-eval}"
: "${TUNE_SWITCHYARD:=https://switchyard.gerbil-dragon.ts.net}"
: "${BOXWATCH_STATE:=$HOME/.local/state/rabble-boxwatch}"
mkdir -p "$out"/harnesses "$out"/manager
since_ms=$(( ($(date +%s) - TUNE_DAYS * 86400) * 1000 ))
since_iso=$(date -u -d "@$(( since_ms / 1000 ))" +%Y-%m-%dT%H:%M:%SZ)
note() { echo "factory-tune-digest: $*" >&2; }

# Harness configs: settings and model files only. `harness ls -o json` is over
# 12 MB, so jq trims it in the pipe.
REDACT='def red: with_entries(if (.key|test("TOKEN|KEY|SECRET|PASSWORD|AUTH|COOKIE";"i")) then .value="<redacted>" else . end);'
"$DISCOBOX" admin harness ls -o json \
  | jq -c '[(.harnessConfigs // .items // .)[] | {id, slug, name, builtIn, extends, revision, updatedAt}]' > "$out/harnesses/index.json"
for slug in $(jq -r '.[] | select(.builtIn != true or .slug == "pi") | .slug' "$out/harnesses/index.json"); do
  "$DISCOBOX" admin harness get "$slug" -o json | jq "$REDACT"'
    {slug, name, revision, updatedAt, bundle, extends,
     egress, env: ((.env // {}) | red),
     secrets: [(.secrets // [])[] | .name],
     settings: [((.fileOverrides // []) + (.files // []))[]
       | select(.path | test("(settings|models|config)\\.json$"))
       | select(.path | test("credential"; "i") | not)
       | {path, content: (try (.content | fromjson | if type == "object" and has("env") then .env |= red else . end) catch .content)}]
       | unique_by(.path),
     skills: [((.fileOverrides // []) + (.files // []))[] | .path | capture("skills/(?<s>[^/]+)/SKILL\\.md$")?.s] | unique}' \
    > "$out/harnesses/$slug.json" || note "harness $slug failed"
done

# The manager's own config: its manager.json, role prompts and worker skills.
for f in manager.json roles worker-skills docs CLAUDE.md; do
  "$DISCOBOX" cp -r "$TUNE_MANAGER:/workspace/source/$f" "$out/manager/" >/dev/null 2>&1 || note "manager $f not copied"
done
"$DISCOBOX" exec "$TUNE_MANAGER" -- git -C /workspace/source log --since="$since_iso" --format='%h %ad %s' --date=short \
  > "$out/manager/git-log.txt" 2>/dev/null || true

# Boxes: the ledger box-watch keeps (finished boxes) plus the ones still open.
{
  [ -f "$BOXWATCH_STATE/ledger.jsonl" ] && jq -c --argjson s "$since_ms" 'select(.lastSeen >= $s)' "$BOXWATCH_STATE/ledger.jsonl"
  [ -f "$BOXWATCH_STATE/state.json" ] && jq -c '(.ledger // {})[] | . + {open: true}' "$BOXWATCH_STATE/state.json"
} > "$out/boxes.jsonl" 2>/dev/null || true
journalctl --user -u rabble-boxwatch --since "-${TUNE_DAYS}d" --no-pager -o short-iso 2>/dev/null \
  | grep -E 'report:|limit|credential|answering|failed|Error' | grep -v -E 'Starting|Started|Finished' | tail -n 300 > "$out/box-watch.log" || true

# Switchyard: its live config and per-model counters.
cp "$TUNE_FLUX/clusters/wrtk8s/switchyard/switchyard.toml" "$out/switchyard.toml" 2>/dev/null || note "no switchyard.toml"
curl -fsS -m 20 "$TUNE_SWITCHYARD/v1/stats" > "$out/switchyard-stats.json" 2>/dev/null || note "no switchyard stats"
curl -fsS -m 20 "$TUNE_SWITCHYARD/metrics" 2>/dev/null | grep -E '^switchyard_' | grep -v ' 0$' > "$out/switchyard-metrics.txt" || true
git -C "$TUNE_FLUX" log --since="$since_iso" --format='%h %ad %s' --date=short -- clusters/wrtk8s/switchyard clusters/wrtk8s/vllm-system \
  > "$out/flux-git-log.txt" 2>/dev/null || true

# GitHub: what the week's work produced.
gh pr list --repo "$TUNE_REPO" --state all --limit 200 --search "updated:>=$since_iso" \
  --json number,title,state,headRefName,createdAt,mergedAt,closedAt,additions,deletions,labels,reviews,comments \
  --jq '[.[] | {number, title, state, branch: .headRefName, createdAt, mergedAt, closedAt, additions, deletions,
           labels: [.labels[].name], reviews: (.reviews | length), comments: (.comments | length)}]' > "$out/prs.json" || note "pr list failed"
# Review comments on the PRs that took the most rounds, or closed unmerged.
for n in $(jq -r '[.[] | select(.reviews + .comments >= 4 or (.state == "CLOSED"))] | sort_by(-(.reviews + .comments)) | .[:8][] | .number' "$out/prs.json" 2>/dev/null); do
  gh pr view "$n" --repo "$TUNE_REPO" --json number,title,state,reviews,comments \
    --jq '{number, title, state, notes: ([.reviews[], .comments[]] | map({by: .author.login, body: (.body | .[0:600])}) | map(select(.body != "")))}' || true
done > "$out/pr-reviews.jsonl" 2>/dev/null
gh issue list --repo "$TUNE_REPO" --state all --limit 300 --search "updated:>=$since_iso" \
  --json number,title,state,labels,createdAt,closedAt \
  --jq '[.[] | {number, title, state, createdAt, closedAt, labels: [.labels[].name]}]' > "$out/issues.json" || note "issue list failed"
gh run list --repo "$TUNE_REPO" --limit 300 --created ">=$since_iso" --json workflowName,conclusion,event,headBranch \
  --jq 'group_by(.workflowName) | map({workflow: .[0].workflowName, runs: length,
         conclusions: (group_by(.conclusion) | map({key: (.[0].conclusion // "pending"), value: length}) | from_entries)})' \
  > "$out/ci-runs.json" || note "run list failed"

# Model eval: one line per recent result file (harness, model, pass rate, cost).
for f in $(ls -t "$TUNE_EVAL"/results/*.jsonl 2>/dev/null | head -n 8); do
  jq -s -c --arg file "$(basename "$f")" '{file: $file, harness: (.[0].harness // "direct"), model: .[0].model, tasks: length,
      passed: (map(select(.passed)) | length),
      median_wall_s: (map(.wall_seconds) | sort | .[length/2|floor]),
      median_tokens: (map((.prompt_tokens // 0) + (.completion_tokens // 0)) | sort | .[length/2|floor]),
      http_errors: (map(.http_errors // 0) | add), truncated: (map(.truncated // 0) | add)}' "$f"
done > "$out/eval.jsonl" 2>/dev/null || true

cat > "$out/README.md" <<EOF
Factory digest for the $TUNE_DAYS days since $since_iso, made $(date -u +%Y-%m-%dT%H:%MZ).

- harnesses/: each non-built-in harness config (and pi): env, settings and model files, skill names. Secret-looking values are redacted.
- manager/: the manager box's manager.json, roles/, worker-skills/, docs/ and this window's git log.
- boxes.jsonl: one line per box (box-watch ledger): job, issue, harnessId, ticks seen (5 min each), errorTicks and errors by kind with the last message.
- box-watch.log: box-watch's reports and actions.
- switchyard.toml, switchyard-stats.json, switchyard-metrics.txt, flux-git-log.txt: routing config, counters since the pods started, and its recent changes.
- prs.json, issues.json, ci-runs.json: GitHub activity in the window; pr-reviews.jsonl: review comments on the PRs with the most rounds or closed unmerged.
- eval.jsonl: recent agent-eval runs (~/src/qb2/agent-eval) per harness and model.
EOF
note "wrote $out"
