---
name: factory-tune
description: Weekly review of the rabble.radio discobox factory's own configuration — harness configs, Switchyard routing, the manager's roles and worker skills, the repo's .discobox skills, hooks and docs — against a week of evidence (box errors, model usage, PR and CI outcomes, agent-eval results), ending in at most two GitHub issues of concrete, measured changes: one the factory delivers itself (repo files) and one the owner decides (everything outside the repo). Never changes anything itself. Use when a box is started with /factory-tune, or when asked to tune, optimise or review the factory setup.
---
# Factory tune-up

Once a week `scripts/factory-tune-box.sh` collects a digest of the factory's
last seven days and starts this box on it. Your job is to find the few
changes that would cut the most errors, Claude usage or wasted work, prove
each one from the digest, and file them. You change no file, harness,
secret or box yourself: the factory delivers the repo changes and the owner
decides the rest.

## 1. Read the evidence

The digest is an included source at `/.discobox/sources/factory-digest`
(if it is not there, `find / -maxdepth 4 -name boxes.jsonl`). Its
`README.md` says what each file holds. Then read what earlier tune-ups proposed and what the
owner said:

```bash
eval "$(discobox-access env)"   # delivers GH_TOKEN (REST issues: list, create, comment)
gh api --paginate 'repos/rothgar/rabble.radio/issues?labels=ops&state=all&per_page=100' \
  --jq '.[] | select(.title | startswith("Factory tune-up")) | {number, title, state, body}'
gh api "repos/rothgar/rabble.radio/issues/<N>/comments" --jq '.[] | {by: .user.login, body}'
```

Use `gh api` only (REST). `gh issue list`, `gh issue create` and
`--search` go through GraphQL or the search API, which this box's binding
doesn't allow; don't ask for more access.

A proposal the owner turned down is not made again unless the evidence has
changed, and then the issue says what changed. For one that was applied,
check its effect in this week's numbers and report it (step 4).

## 2. Find the problems

Work from counts, not impressions. A pattern is the same failure on at
least two boxes or a cost you can put a number on.

- **Errors.** `boxes.jsonl` has one line per box: `job`, `issue`,
  `harnessId` (map it through `harnesses/index.json`), `ticks` (one per five
  minutes seen) and `errors` by kind (`timeout`, `limit`, `overloaded`,
  `auth`, `context`, `connection`, `api`, `other`) with ticks and the last
  message. Error ticks are the time a box sat stuck. Group them by harness
  and kind, and look for the cause in `switchyard.toml`,
  `switchyard-metrics.txt` (errors and upstream attempts per model and
  code), `flux-git-log.txt` (a model paused or moved) and `box-watch.log`.
- **Usage.** Which jobs run on Claude models and which on local ones: each
  harness's settings (`ANTHROPIC_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, the
  Switchyard route it names) and `switchyard-stats.json`. A job that a
  local model or a cheaper harness does as well is a saving. `eval.jsonl`
  compares harnesses and models on real factory PRs (pass count out of
  tasks, median wall time and tokens): a switch is worth proposing when the
  pass count is within two tasks of the current setup and tokens or time
  drop by a quarter or more. Before proposing a different harness program
  (for example `pi` in place of Claude Code for a local-model job), check in
  `harnesses/` and the manager's `roles/` that the job's needs (MCP servers,
  skills, hooks, slash commands such as `/start`) work there, and say how.
- **Wasted work.** `prs.json`, `issues.json` and `ci-runs.json`: PRs closed
  without merging, PRs with many review rounds, CI failures on worker
  branches, issues reopened. `pr-reviews.jsonl` holds the review comments
  of the worst few; the same correction on several PRs is a
  missing rule in a skill, `CLAUDE.md` or a role prompt.
- **Stale instructions.** Skills and docs that send workers wrong: a command
  that no longer exists, a renamed file, a step every box skips. Check each
  claim against the checkout before calling it stale.

## 3. Write each proposal

Five at most per issue, most valuable first. Each one has:

- **Evidence**: the numbers from the digest and the files they came from.
- **Change**: exactly what to edit: the file and the new text, or the
  command (`discobox admin harness update …`,
  `scripts/discobox-gateway-harness.sh SLUG MODEL`, a `switchyard.toml`
  hunk, a `manager.json` key).
- **Expected effect** and how next week's tune-up will measure it.
- **Risk** and how to undo it.

Never propose: changing Aperture's configuration, creating or binding
secrets, archiving or purging boxes, a production deploy, or anything that
weakens CI, review, the security audit or the owner's decision labels.
Leave a change out rather than guess at its evidence.

## 4. File the issues

Two kinds, each only if it has at least one proposal. Titles carry the date
(UTC) so weeks don't collide.

1. **Repo changes the factory delivers**: edits inside this repository's
   `.discobox/`, `scripts/` (except deploy scripts), `docs/` and `CLAUDE.md`.
   Title `Factory tune-up <YYYY-MM-DD>: <one-line summary>`, labels `ops`,
   `enhancement`, `status/ready`, `p2`. Written like any issue a worker
   delivers: what to change, where, and how to verify.
2. **Changes for the owner**: everything else (harness configs, Switchyard
   and homelab-flux, the manager's `manager.json`, `roles/` and
   `worker-skills/`, `.github/workflows/`, anything that moves work between
   Claude and local models). Title
   `Factory tune-up <YYYY-MM-DD>: changes for the owner`, labels `ops` and
   `status/needs-decision`. Number the proposals and end the body with:
   "Reply with the numbers to apply; the watcher session applies them."

```bash
gh api -X POST repos/rothgar/rabble.radio/issues -f title="…" \
  -f 'labels[]=ops' -f 'labels[]=status/needs-decision' -F body=@/tmp/owner.md --jq .number
```

Start each body with a three-line summary of the week: boxes run, hours
stuck in errors by kind, Claude versus local requests. Then a line on each
earlier proposal that was applied and what it did.

## 5. Finish

End with a short summary on screen: the issues filed (numbers and titles),
or "no changes proposed" with the week's three-line summary. Nothing else
happens after that; the script collects the screen and archives the box.
