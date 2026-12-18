# Discobox: issues to PRs by agent

[Discobox](https://discobox.ai) runs a coding agent (Claude Code here) in a
sandbox of its own with a copy of the repository. The "software factory"
layout from `discobox-ai/factory-demo` adds a long-lived **manager** box that
watches this repository's issues, starts one **worker** box per job (triage,
deliver, fix CI, rebase), and brings the owner a green PR to merge. GitHub is
the state: one status label per issue, and every PR names the issue it closes.

The manager and its worker skills live in the factory's own repository, not
here. What lives here is everything a worker needs to build, run and verify
rabble.radio on its own.

## What this repository declares

| Path | Does |
|---|---|
| `.discobox/scripts/pre-harness` | Runs before the agent starts: `pnpm install`, Prisma client, local D1 migrated and seeded with demo shows, `.env.local` with a dev session secret and LiveKit dev credentials. Idempotent. |
| `.discobox/services/10-web.sh` | `next dev` on `:3000` at boot, forwarded to whoever opens the box. |
| `.discobox/services/20-livekit.sh` | LiveKit server in `--dev` mode on `:7880` (Docker), so the live room works. |
| `.discobox/hooks/` | Hook declarations (typecheck and lint on save, Prisma regenerate plus migration check, vitest at review) in the `discobox-ai/hooks` format. Boxes on v0.19.5 ship no hook runner yet, so they are inert until one does; workers run the checks themselves. |
| `.discobox/skills/verify-recipes/` | How to drive the running app, take screenshots, join a room anonymously, and what cannot run in a box. The generic `verify` skill reads it. Linked into `.claude/skills/`. |
| `DESIGN.md` (repo root) | The design brief in the [design.md](https://github.com/google-labs-code/design.md) format: tokens as YAML (colours with a `dark` set, type scale, radii, spacing, motion, components) and the rationale, with the web name of every token. The design-system skill and reviewer read it first; `tests/design` keeps it in step with `globals.css`. |
| `.discobox/skills/rabble-design-system` | Link to the design-system skill so non-Claude harnesses get it too. |
| `.discobox/skills/frontend-design/` | Anthropic's `frontend-design` skill (Apache-2.0, vendored): aesthetic direction for new or reshaped UI. Workers load it for issues that change how a screen looks. |
| `.discobox/skills/mobile-apps/` | The Android and iOS clients: screens, the flows they share with the web and their wire contract, screen conventions, how to build and verify each. Loaded before touching `android/`, `ios/` or a shared flow. |
| `.mcp.json`, `scripts/ios-mcp/` | The iOS MCP endpoint on the Mac mini (`http://10.1.1.66:8765`, run as the non-admin user `ai`): `ios-checkout` puts a pushed branch there, `ios-xcode` (MobileBuildMCP) builds and drives it on a simulator. Token: discobox secret `ios-mcp` as `IOS_MCP_TOKEN`; the harness configs enable both servers. Boxes cannot `ssh` (their proxy passes only HTTP and TLS). |
| Outside skills | Harness files in `~/.claude/skills/` on the five worker harnesses (deliver, design, both triage, qa), each pinned to a reviewed version. Google's [android/skills](https://github.com/android/skills) at `v1.0.24`: `ios-to-android` (parity work), `android-cli`, `testing-setup`, `adaptive` (Fold), `edge-to-edge`, `jetpack-compose-performance`, `anr-audit-and-fix`, `r8-analyzer`, `android-profiler`, `android-permissions-security`, `android-intent-security`, `agp-9-upgrade`, `navigation-3`. [anthropics/skills](https://github.com/anthropics/skills) @6e83444: `webapp-testing`, `skill-creator`. [mattpocock/skills](https://github.com/mattpocock/skills) @`v1.3.2`: `tdd`, `diagnosing-bugs`, `codebase-design`, `prototype`, `writing-for-agents`. Not `discobox admin skills add`: its `//PATH` must be a folder of skills (a single skill's folder is cloned but never linked), its ref must be a branch or tag (a commit SHA fails every new box), and two sources from repositories with the same name collide and also fail every box. To update one, re-upload its folder with `discobox admin harness update <harness> --file .claude/skills/<name>/<path>=@<file>` on each harness, then start a test box. Left out on purpose: the rest of Google's set (Wear, TV, Auto, XR, camera, on-device AI, billing), Anthropic's document and art skills and its `frontend-design` (vendored above), and Matt Pocock's `triage`, `to-spec`, `to-tickets`, `pr` and `code-review`, which would compete with the factory's own triage, PR format and `discobox-review`. Every skill's description sits in every box's context, so add one only when workers need it. The manager's harness does not carry them. |
| `aperture-design` harness files | Design-only skills in the design box's `~/.claude/skills/` (harness `--file`s, so other boxes don't carry them): `apple-hig` and `material-design` from [matinzd/native-ui-skills](https://github.com/matinzd/native-ui-skills) @7ffa523, `impeccable` from [pbakaus/impeccable](https://github.com/pbakaus/impeccable) @85d0df9 (downloads its checksum-pinned engine on first use), `web-design-guidelines` from [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) @5a37a63. They advise; `DESIGN.md` and `rabble-design-system` win (CLAUDE.md). To update one, re-upload its folder with `discobox admin harness update aperture-design --file .claude/skills/<name>/<path>=@<file>`. |
| `.discobox/review/*.md` | Two extra reviewers for `discobox-review`: `design-system` and `security`. |
| `.discobox/skills/security-audit/` | The `security-audit` job's worker skill: a Fable audit of one PR that touches sign-in, authority, LiveKit tokens, admin, payments or plans, ending in one verdict comment. Linked into `.claude/skills/`. See "Security audit" below. |
| `CLAUDE.md`, "Working in a discobox" | The rules a worker keeps (PR from `discobox/issue-<N>`, no deploys). |

Boxes hold no secrets beyond sentinels. Bluesky login, deploys, R2 and push
are out of reach; the recipes say so and workers state it in each PR. The
apps are not: pre-harness gives Gradle the box's egress proxy and CA and
`/dev/kvm` runs the Android emulator, and iOS builds and runs on the Mac
mini's simulator over MCP (`scripts/ios-mcp/README.md`).

## Labels

The manager adopts labels that exist and creates none. These were created for
it (the factory maps each concept to one at setup):

| Concept | Label |
|---|---|
| triaged / needs decision / needs input / ready / in progress / in review / blocked | `status/triaged`, `status/needs-decision`, `status/needs-input`, `status/ready`, `status/in-progress`, `status/in-review`, `status/blocked` |
| new | none (an issue with no status label is new) |
| priority, highest first | `p0`, `p1`, `p2`, `p3` |
| flake | `flake` |
| kind | the existing `bug`, `enhancement`, `documentation`, `accessibility` |

Issues read best as `## Today` / `## Wanted` / `## Done when`; triage fills in
what is missing and posts a failing test when it can reproduce a bug.

## Running the factory (owner side)

The discobox server already runs on this machine (`discobox version`,
`discobox admin pool ls`). The CLI is `~/.local/bin/discobox`.

1. **A bot account** is recommended: a separate GitHub user added to
   `rothgar/rabble.radio` with Triage permission. Workers then push to the
   bot's fork and comments are visibly the bot's. Using your own account
   works too; every route is still narrowed by the role policies and no
   worker role can merge (only the manager's own credential does).
2. **Start the manager** from the factory template (it keeps its settings in
   the box until you fork it):

   ```sh
   discobox run -d --discobox-api --no-project-skills \
     https://github.com/discobox-ai/factory-demo@main -p '/setup'
   discobox console
   ```

   `/setup` asks for the repository (`rothgar/rabble.radio`), the account,
   which jobs to run (start with triage, then deliver), how designs are
   written (a comment on the issue fits this repository), and shows the
   label mapping above for you to accept. It then asks you to approve one
   GitHub access request in the console.
3. **Keep it**: once it works, fork `discobox-ai/factory-demo` (or make an
   empty private repository) and tell the manager its name; it pushes itself
   there and edits its own skills when you change the process.
4. **Approve, then let it merge.** The manager proposes every action until
   you say "do triage on your own". Since 2026-11-27 it also merges: a
   worker's PR lands once `.github/workflows/ci.yml` is green on its head
   and the manager's process check passed; a box never merges, and design
   PRs or anything labelled `status/needs-decision` still wait for you. The
   merge deploys rabble.rodeo through `.github/workflows/deploy.yml` (web,
   Android APK) and `deploy-ios.yml` (TestFlight when enabled; see
   `docs/DEPLOY.md`). A PR touching `ios/` waits about 25 minutes longer
   for its iOS UI tests in `ci.yml`, and a deploy
   that fails its smoke test or live-site checks rolls itself back.

To try one job without the manager, run a worker by hand on an issue:

```sh
discobox run rothgar/rabble.radio \
  --skills https://github.com/discobox-ai/skills \
  -p 'Run /deliver-issue for #12'
```

It needs a GitHub credential bound to the box (`discobox secret bind github
<box> --as GH_TOKEN --route 'api.github.com/repos/rothgar/rabble.radio/**'`),
which the manager otherwise does from its role files.

## Running workers through the aperture gateway

`aperture-triage` and `aperture-deliver` are the built-in `claude-code`
harness plus a settings file that points Claude Code at
`https://ai.gerbil-dragon.ts.net`, the tailnet proxy that meters usage per
person and forwards the box's own Anthropic credential, and maps every model
alias Claude Code might send (opus, sonnet, haiku, the small/fast model) to
one of the gateway's ids (`curl https://ai.gerbil-dragon.ts.net/v1/models`:
`claude-sonnet-5`, `claude-opus-5`, `claude-haiku-4-5`, ...). The credential
is a `claude setup-token` subscription token in the project secret
`anthropic`, bound as `CLAUDE_CODE_OAUTH_TOKEN`. `aperture-deliver` is the
project default harness and the manager's `workers.harness`.

```sh
# once: the token, sent only to the gateway (and Anthropic directly)
discobox secret create --name anthropic --type token \
  --route ai.gerbil-dragon.ts.net --route api.anthropic.com \
  --ttl forever --max-binding-ttl forever --token "$TOKEN"

scripts/discobox-gateway-harness.sh aperture-triage  claude-sonnet-5 claude-haiku-4-5
scripts/discobox-gateway-harness.sh aperture-deliver claude-sonnet-5 claude-haiku-4-5
scripts/discobox-gateway-harness.sh aperture-design  claude-opus-5   claude-haiku-4-5
```

Each run writes the config's `.claude/settings.json` (`model`,
`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`,
`ANTHROPIC_SMALL_FAST_MODEL`, the gateway URL), allows egress to the gateway
host, and on first creation binds the secret. A box only ever holds a
sentinel; its pool swaps in the token on requests to the gateway and nowhere
else, and the gateway sees the box as this machine's tailnet user. To change
a model, run the script again with the new id; boxes already running keep
theirs. `GATEWAY_URL`, `GATEWAY_SECRET` and `GATEWAY_SECRET_AS` in the
environment point the script at another gateway or credential.

**Which job uses which model.** The factory manager launches every worker
with `workers.harness`. `docs/discobox-factory-harness-by-job.patch` (two
files, tested against the template's `scripts/launch --dry-run`) adds
`workers.harnessByJob`, so `manager.json` can say:

```json
"workers": { "harness": "aperture-deliver",
             "harnessByJob": { "triage": "aperture-triage" } }
```

Jobs not listed fall back to `workers.harness`, and `scripts/launch
--harness SLUG` overrides both for one launch. The manager cannot pick a
harness per issue, so `aperture-design` (Opus, for work that changes how a
screen looks) is used by setting `workers.harness` to it for a batch of UI
issues, or by starting the box yourself: `discobox run -H aperture-design
-p 'Load /frontend-design and /mobile-apps, then work issue #N'`. Apply the patch in your fork
of the manager, or paste it to the manager in `discobox console` and ask it
to apply and commit it. The manager box runs on the same harness: `-H
aperture-deliver` on the `discobox run` that starts it, or nothing, since it
is the default.

## Ideas: research before anything is built

An issue opened from the "Idea to research" template (`.github/ISSUE_TEMPLATE/idea.md`),
or any issue labelled `idea`, is an integration, library, service or
direction to evaluate, not work to deliver. With the factory's `research`
job on, the manager starts a `research-issue` worker for it instead of
triage. The worker reads what the app already does, reads the thing's own
docs, pricing and licence, checks it runs where the app runs (Workers, D1,
the two mobile apps), and posts one comment whose first line is
`**Research:** go|no-go|needs-decision · size …`, with cited findings.

- **go**: it has already filed the follow-up issues, one per deliverable
  step in order, each `Part of #N`, written as `## Today` / `## Wanted` /
  `## Done when`. Each is also attached as a **sub-issue** of the idea
  (`POST …/issues/{idea}/sub_issues`), so the idea is their tracking issue
  (`status/triaged`) and closes itself — via the `close-parent` workflow —
  once its last follow-up closes. The follow-ups still arrive as new issues,
  so triage sizes and labels them and delivery starts under the usual
  `autoReadyMax` gate. An issue that needs an account or a secret says so
  and keeps the feature off until the owner adds it.
- **no-go**: the comment says which constraint, cost or risk; the issue is
  closed once the owner agrees, or the owner overrules on the issue and it
  is researched again.
- **needs-decision**: a paid plan, sending user data to a third party, a
  licence change, or two integrations of equal fit. The issue goes to
  `status/needs-decision` and the owner decides on it.

The job is not in the factory template yet. `docs/discobox-factory-research-job.patch`
adds it (the worker skill, the `research` job and `idea` label concept, the
intake rule and gates; it applies on its own or after the harness-by-job
patch and was tested against the template's scripts). Apply it in the
manager's checkout, then in `manager.json` set `jobs.research` to `true`,
`labels.idea` to `"idea"`, and add `research` to `auto` so ideas are
researched without asking; send `scripts/request` again. The worker runs
under the triage role (read, comment, file issues; no labels, no pushes)
and reaches the web, since no egress level denies by default. To research
one idea without the manager:

```sh
discobox run -H aperture-deliver --skills <manager-checkout>/worker-skills \
  --bind 'github:GH_TOKEN,policy=roles/github-triage.json,owner=rothgar,repo=rabble.radio' \
  rothgar/rabble.radio -p 'Research issue #N in rothgar/rabble.radio.'
```

## Security audit: Fable on sign-in, authority and money

Every PR already gets the `security` reviewer (`.discobox/review/security.md`)
inside `discobox-review`, but reviewers are subagents, and the deliver
harness sends every subagent to qb2 (`CLAUDE_CODE_SUBAGENT_MODEL=qwen3.8-27b-qb2`).
On 2026-12-03 all ~190 security-review calls of the previous 12 hours ran on
the local 27B model. That is fine as a routine pass and too weak as the only
check on sign-in, plans and payments, so those PRs also get the
`security-audit` job: one worker on the harness `aperture-security`
(`claude-fable-5-2`, small tasks on `claude-haiku-4-5`, the same `anthropic`
token, straight to Aperture with no Switchyard fallback to a weaker tier),
running `.discobox/skills/security-audit`.

- **When:** a PR whose files match `src/lib/{session,auth,oauth-session-store,atproto,atproto-runtime,admin,hosts,stage,audience,blocks,live,livekit,payments,tips}.ts`,
  anything under `src/app/api/{auth,admin,tips,livekit}/**`, `src/app/api/spaces/[id]/{join,live,stage}/**`,
  the OAuth metadata or JWKS routes, `prisma/schema.prisma` or `prisma/d1/**`,
  `custom-worker.ts`, `src/lib/security-headers.ts`, `wrangler.jsonc`,
  `labeler/**` (the Worker that signs as Rabble's labeler identity), or
  any subscription, plan or limit code; or a PR labelled `security-review`
  (the manager adds the label when the paths match, and anyone can add it by
  hand). A new commit after the verdict re-runs it.
- **What it posts:** one PR comment, first line
  `**Security audit:** pass|findings|incomplete · <head sha>`. Blocking
  findings are fixed on the PR (the delivery worker picks them up like review
  comments); `fix-soon` findings become issues.
- **Merge gate:** the manager merges a labelled PR only with a `pass` for its
  current head SHA, on top of green CI and the process check. `findings` and
  `incomplete` wait. If Fable is unavailable (usage limits), the job fails
  and the PR waits for the owner; it never falls back to an unaudited merge.
- **Cost:** Fable is the most expensive model on the account, which is why
  it runs only on these PRs. Opus 5.5 calls through the same token were
  failing as "unavailable" on 2026-12-03 while Sonnet, Haiku and Fable
  answered, so watch for the same on Fable.

Run one audit by hand:

```sh
discobox run -H aperture-security \
  --bind 'github:GH_TOKEN,policy=roles/github-triage.json,owner=rothgar,repo=rabble.radio' \
  rothgar/rabble.radio -p 'Load /security-audit and audit PR #N in rothgar/rabble.radio.'
```

## QA agent

Three layers watch the deployed site and turn what they find into issues the
manager then triages like any other:

1. **After every web deploy**, the `qa` job of `.github/workflows/deploy.yml`
   runs `scripts/qa-live.mjs` against rabble.rodeo: health, home, the
   shows API and a show page, anonymous join when a show is live, the
   listing pages, the APK download, JWKS and the push key. A failure opens
   (or comments on) one issue titled "QA: live-site checks failing after
   deploy", labelled `bug` and `qa`, and marks the run red.
2. **Once a day**, the `rabble-qa.timer` user unit on this machine runs
   `scripts/qa-live-box.sh`: a box on the `aperture-qa` harness config
   checks out `main` and runs `/qa-live` (`.discobox/skills/qa-live/`): the
   same script, then an exploratory pass with headless Chromium screenshots
   at phone and desktop width in both themes, then one issue per distinct
   problem through the GitHub REST API, de-duplicated against open `qa`
   issues. Transcripts land in `~/.local/state/rabble-qa/`. The units are in
   `scripts/systemd/`; install them once with
   `cp scripts/systemd/rabble-qa.* ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now rabble-qa.timer`.
   Run a pass now with `scripts/qa-live-box.sh`;
   `systemctl --user list-timers rabble-qa.timer` shows the next run.

### QA account

Boxes act as the Bluesky account `rabble-qa.bsky.social` on rabble.rodeo
without signing in (Bluesky's sign-in shows an hCaptcha to automation): the
owner signs in once in a browser and the session cookie becomes the
`rabble-qa-session` project secret, delivered as `RABBLE_QA_SESSION`. Its
routes are `rabble.rodeo` with `rabble.rodeo/api/auth/**` blocked, so a box
can neither send it elsewhere nor sign it out, and boxes only ever hold a
sentinel.

It renews itself. Sessions roll (`renewSessionIfStale` in
`src/lib/session.ts`): a signed-in `/api/me` call reseals a session more than
a day old for another 30 days. Once a day the `rabble-qa-session.timer` user
unit runs `scripts/qa-session-refresh.mjs`, which makes that call with the
cookie in `~/.config/rabble-qa/session-cookie` (mode 600), writes the
renewed value back and into the secret (`discobox secret update
--value-json @file`), and never prints it. Once the session stops signing
in the unit fails (`journalctl --user -u rabble-qa-session`) and
`scripts/qa-live.mjs` fails its `qa session` check. Set up, or sign in
again after that:

1. In a private window, sign in to https://rabble.rodeo as rabble-qa.
2. DevTools, Application, Cookies, `https://rabble.rodeo`: copy the value of
   `bs_spaces_session` (it starts with `Fe26.2*`), and close the window
   without signing out.
3. Save it: `(umask 077; mkdir -p ~/.config/rabble-qa; wl-paste -n > ~/.config/rabble-qa/session-cookie)`,
   then `systemctl --user start rabble-qa-session` to push it to the secret.
4. Once: `discobox secret bind rabble-qa-session --project-wide --as RABBLE_QA_SESSION --for forever`,
   and install the timer like the QA one:
   `cp scripts/systemd/rabble-qa-session.* ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now rabble-qa-session.timer`.

It still ends if the machine stays off for 30 days, the session is signed
out anywhere, or the dev Worker's `SESSION_SECRET` is rotated.

The same daily box then runs `/feedback-intake`
(`.discobox/skills/feedback-intake/`): it reads new reports from the site's
feedback button through `GET /api/feedback` with the `FEEDBACK_READ_TOKEN`
Worker secret (delivered to the box as the `feedback-read` project secret),
groups them by symptom, and files one issue per actionable report labelled
`feedback` and `status/needs-decision`. That status means the owner must say
yes before the manager starts any work, whatever `auto` says. Duplicates
become a comment on the open issue. A run that files at least one issue
opens a parent issue `Feedback run <YYYY-MM-DD HH:MM UTC>` (label
`feedback`) whose body lists every report read that run and where it went,
and attaches each new issue to it as a sub-issue; a run with nothing new
files nothing. The `close-parent` workflow closes the parent once its last
sub-issue closes. The next run learns what has already been seen from the
`<!-- feedback:ID -->` markers in issue bodies and comments, not from a log.

3. **Every six hours**, `.github/workflows/log-triage.yml` runs
   `scripts/log-triage.mjs`: it queries Workers Logs (the Workers
   Observability API) for every error-level line and uncaught exception of
   `rabble-prod` in the last eight hours, groups them by the
   logger's event name or the exception's message with ids stripped, and
   files one issue per new group labelled `logs` and `bug`, titled
   `Logs (prod): <event>`, with counts, routes, request ids, a
   redacted sample line and the timelines of up to three of the failing
   requests (every log line in order; a D1 query that started and never
   finished is flagged, which is what a hung-request issue needs), written
   as Today / Wanted / Done when. A group
   with an open `logs` issue gets a "still happening" comment at most once
   a day; one closed as `wontfix` is never filed again, and client
   disconnects ("Network connection lost") are never filed. Workers Logs keep
   three days on the free plan (seven on paid), so the scan is the only
   durable record. Run it by hand with `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=…
   node scripts/log-triage.mjs --dry-run --bodies`; the token needs the
   account permission "Workers Observability" (the CI token has to be
   given it too). Alerting is production only: rabble-dev is still deployed
   and watched by hand through its own dashboard, but doesn't file issues.

4. **The same run**, `.github/workflows/log-triage.yml` also runs
   `scripts/latency-triage.mjs`: it queries the Workers Observability
   telemetry API's calculations view for the P95, P99 and invocation count of
   `rabble-prod`'s wall time (`$workers.wallTimeMs`) over the last eight
   hours, and files one issue labelled `latency` and `bug` when its P95
   crosses `--threshold-ms` (default 5000ms — no baseline existed yet, so
   this starts conservative; tighten it once real `--dump` data comes in),
   titled `Latency (prod): P95 wall time <ms>ms (> <threshold>ms)`. An
   open `latency` issue gets a "still happening" comment at
   most once a day; one closed as `wontfix` is never filed again, and
   being back under the threshold, or too few invocations in the
   window to trust a percentile, is left alone. Run it by hand with
   `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/latency-triage.mjs
   --dry-run --bodies`; same token and permission as log-triage.mjs, no new
   secret.

`aperture-qa` is a gateway config like the others; its `github` binding is
narrowed to listing, creating and commenting on this repository's issues,
so a QA box cannot push, open PRs or touch labels. `node scripts/qa-live.mjs`
runs the deterministic checks from anywhere.

Setup for the intake, once: a random token as the Worker secret and as the
project secret the box reads it from:

```sh
TOKEN=$(openssl rand -hex 32)
printf '%s' "$TOKEN" | pnpm exec wrangler secret put FEEDBACK_READ_TOKEN --name rabble-dev
discobox secret create --name feedback-read --type token --route 'GET rabble.rodeo/api/feedback' \
  --ttl forever --max-binding-ttl forever --token "$TOKEN"
discobox secret bind feedback-read --harness aperture-qa --as FEEDBACK_READ_TOKEN --for forever
```

The Play and TestFlight apps are built against rabble.radio, so their
reports land in production's database. The intake reads that too through a
second credential, made the same way against the production Worker:

```sh
TOKEN=$(openssl rand -hex 32)
printf '%s' "$TOKEN" | pnpm exec wrangler secret put FEEDBACK_READ_TOKEN --env production
discobox secret create --name feedback-read-prod --type token --route 'GET rabble.radio/api/feedback' \
  --ttl forever --max-binding-ttl forever --token "$TOKEN"
discobox secret bind feedback-read-prod --harness aperture-qa --as FEEDBACK_READ_TOKEN_PROD --for forever
```

Without it the intake reads rabble.rodeo only and says so in its log.

## Usage limits: when the factory goes quiet

Every Claude Code box (manager, workers, QA) shares the one Claude
subscription behind the aperture gateway, so the five-hour or weekly limit
stops all of them at once: each shows "You've hit your … limit · resets …"
and waits. The manager only handles the "login expired" prompt, so without
help the table just goes still.

`scripts/box-watch.mjs`, run every five minutes by the `rabble-boxwatch.timer`
user unit (`scripts/systemd/`; install like the QA timer:
`cp scripts/systemd/rabble-boxwatch.* ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now rabble-boxwatch.timer`),
reads every live box's screen (`discobox capture`), matches the limit
message, and asks the gateway's local `qwen3.8-flash-next` (OpenAI chat
endpoint, thinking off, no usage limit, about two seconds a box) to
classify any screen that matches nothing; its `usage_limit` verdict counts
only when the last dozen lines also contain "limit" and "reset", since on
its own it once mistook a manager discussing a limit issue for one stopped
on a limit (#457). A stopped box is recorded in
`~/.local/state/rabble-boxwatch/state.json` and reported once on one issue
titled "Claude usage limit reached", labelled `ops`; when the reset time
has passed (parsed from the message, zone included), it types `continue`
into the box, comments, and closes the issue once every box is working
again. `node scripts/box-watch.mjs --dry-run --verbose` shows what it
would do.

At the limit it switches the box to a local model instead of parking it:
the service unit sets `BOXWATCH_FALLBACK_MODEL=qwen3.8-flash-next`, and the
watcher types `/effort medium`, `/model qwen3.8-flash-next` and `continue`
into the box (the gateway serves the qwen models on `/v1/messages` with
tool use, and rejects effort `high` for them, hence the effort step). At the
reset it types `/model <the harness's model>` and `/effort auto`. The
harness configs list the qwen id as `ANTHROPIC_CUSTOM_MODEL_OPTION` so
Claude Code accepts it. Claude Code's own `fallbackModel` chain is no use
here: it skips rate-limit and billing errors by design. Caveats: the 27B
model does small, well-specified work (triage, a scoped fix) and not design;
its window is 262k tokens while Claude Code assumes 1M for an unknown id, so
a very long session can overflow after the switch; and `/model` saves the
choice in the box, which is why the watcher puts it back at the reset.

### Blocked issues

The same tick sweeps open issues labelled `status/blocked` (rules in
`scripts/box-watch-blocked.mjs`). It reads the issue's title, body and
comments for "Blocked by #N" (or "blocked on", "depends on", "waiting on",
"follow-up to", "needs #N"). Once every issue named there is closed as
completed, it relabels the issue `status/ready` with a comment, so the
manager hands it to the next free worker; the box that stopped on it can be
archived. If the issue names no blocker, or one was closed as not planned,
or a box is tagged `blocked` on an issue nobody labelled, it says so once on
an `ops` issue, "Blocked work needs the owner", and closes that issue when
nothing is left. It never archives a box.

### Factory health

The tick also replaces the hourly check a Claude session used to run
(rules in `scripts/box-watch-checks.mjs`), so no model polls the factory:

- It answers the "Change effort level?" confirmation on any box with 1, the
  only dialog it ever answers.
- A box stopped on "OAuth token revoked" or "Please run /login" (the
  `anthropic` secret was replaced) gets one `continue`. It's reported if it's
  still stopped 10 minutes later.
- It starts the manager (`BOXWATCH_MANAGER`) if its box isn't up.
- It reports these, once each:
  - a question picker left open on any box for 10 minutes, with the question
    and its options;
  - a pending `discobox secret request`;
  - less than `BOXWATCH_DISK_MIN_GB` (40) free on `/`, when it also asks the
    manager to pause launches;
  - two hours without PR activity while `status/ready` work waits and fewer
    than two workers run;
  - the manager's Claude Code session not running for 10 minutes;
  - a blocking security audit of the current head of an open PR that no
    worker box owns (any branch but `discobox/…`, such as the watcher's own).
- Dependabot PRs are merged by the manager on green CI, with no audit.

Reports go to the owner's watcher session in Sesh: `sesh send` to
`BOXWATCH_SESH_SESSION`, set in `~/.config/rabble-boxwatch.env`, which the
unit reads. That session answers technical questions, relays product
decisions and secret requests to the owner, and never approves a secret.
Without the variable, box-watch only logs the reports to its journal
(`journalctl --user -u rabble-boxwatch`). Its findings live in the same state
file, under `findings`.

The timer runs the checkout at `~/src/rabble.radio`. Pull it after changing
these scripts, or the timer keeps running the old code.

Each tick also keeps a ledger for the weekly tune-up: every live box's
harness errors (`programStatus` in `discobox ls`), counted by kind while the
box lives (`ledger` in the state file) and appended to
`~/.local/state/rabble-boxwatch/ledger.jsonl` when it leaves the list.
Archived boxes drop out of `discobox ls`, so this is the only record of them.

## Factory tune-up

Once a week (Monday 16:00 UTC) the `rabble-tune.timer` user unit runs
`scripts/factory-tune-box.sh`:

1. `scripts/factory-tune-digest.sh` collects the week into
   `~/.local/state/rabble-tune/<stamp>/factory-digest/`: each harness
   config's env and settings (no credentials files; secret-looking values
   redacted), the manager's `manager.json`, `roles/` and `worker-skills/`, the
   box-watch ledger, Switchyard's config and counters, the week's PRs, issues,
   CI runs and the most-reviewed PRs' comments, and recent agent-eval results
   (`~/src/qb2/agent-eval`).
2. A box on `aperture-qa` gets the digest as an included source and runs
   `/factory-tune` (`.discobox/skills/factory-tune/`). It changes nothing
   itself. It files at most two issues of measured proposals, five each at
   most, each with its evidence, the exact change, the expected effect and
   how to undo it:
   - `Factory tune-up <date>: …` (`ops`, `status/ready`): changes inside the
     repo (`.discobox/`, `scripts/`, `docs/`, `CLAUDE.md`), which the factory
     delivers and reviews like any issue;
   - `Factory tune-up <date>: changes for the owner` (`ops`,
     `status/needs-decision`): harness configs, Switchyard, the manager's
     roles and worker skills, workflows, and anything that moves work between
     Claude and local models. The owner replies with the numbers to apply,
     and the watcher session applies them.
3. The transcript lands beside the digest; the last eight weeks are kept.

Install once like the QA timer:
`cp scripts/systemd/rabble-tune.* ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now rabble-tune.timer`.
Run a tune-up now with `scripts/factory-tune-box.sh`, or build only the
digest with `scripts/factory-tune-digest.sh DIR`.

## Routing experiment: Switchyard in front of Aperture

[NVIDIA-NeMo/Switchyard](https://github.com/NVIDIA-NeMo/Switchyard) sits in
front of Aperture. It runs in the wrtk8s cluster (homelab-flux
`clusters/wrtk8s/switchyard`, a two-replica StatefulSet) at
`https://switchyard.gerbil-dragon.ts.net`; its live config is
`clusters/wrtk8s/switchyard/switchyard.toml` there. `scripts/switchyard/` is
the original Docker setup for the factory host, kept as a fallback, and its
`switchyard.toml` is not what the boxes hit. A box asks for the model
`switchyard`; that route has a judge (qwen3.8-flash-next on Aperture,
limit-free) pick a tier per user turn, capable (claude-opus-5) or efficient
(qwen3.8-27b-qb2 on qb2 since 2026-12-03, qwen3.8-flash-next before), and
Switchyard's stage router moves between the tiers on tool-activity signals. No
Claude quota is spent on deciding.

Every capable call answered HTTP 400 and failed over to efficient until
2026-12-03. Claude Code doesn't know the model name `switchyard`, so it sends
settings Opus 5.5 rejects (thinking disabled or with a budget, forced
`tool_choice`). The capable target now drops `thinking` and `tool_choice` and
sends adaptive thinking at effort high (`omit_body_fields`, `extra_body`,
`reasoning_effort`).

It still failed until 2026-12-05, quietly: the subscription answered
`claude-opus-5-5` with HTTP 429 on 766 of 769 calls, Switchyard retried three
times and failed over to efficient, and the box never saw an error. The capable
target is `claude-opus-5` now, the Opus the `aperture-design` boxes use. The
failed attempts show only in `/metrics` (`switchyard_errors_total` per model,
`switchyard_upstream_attempts_total{code="429"}`), not in the log or in
`routing.jsonl`.

```bash
curl -s https://switchyard.gerbil-dragon.ts.net/v1/stats | jq '.models'   # per-model calls, errors, cache_hit_rate (one replica per request)
kubectl -n switchyard logs statefulset/switchyard -f
```

The harness `switchyard-triage` is the `aperture-triage` config with the base
URL changed (`GATEWAY_URL=https://switchyard.gerbil-dragon.ts.net
scripts/discobox-gateway-harness.sh switchyard-triage switchyard switchyard-small`);
the manager's `workers.harnessByJob.triage` names it. Everything else stays on
Aperture directly. Requests leave the container with this host's tailnet
identity and no key: the credential sentinel a box sends is dropped, not
forwarded, so Aperture meters the routed traffic under the host's user.

Since 2026-12-03 the manager also sends `rebase` and `fix-ci` jobs to
`switchyard-triage` (`harnessByJob`), and `aperture-deliver` points its base
URL at Switchyard too: its main loop stays on `claude-sonnet-5` through a
passthrough route. `aperture-design` stays on Aperture directly.

Delivery subagents ran on the local model (`CLAUDE_CODE_SUBAGENT_MODEL=
qwen3.8-flash-next`) for a few hours on 2026-12-03 and were taken back off:
the gr8 engine serving it (`vllm-system/lws/qwen38-flash-next.yaml` in
homelab-flux) runs at most `SESS=8` sequences (the engine's maximum) and then
re-prefilled every turn (no prefix-cache hits; ~32k-token prompts, ~36 s to
first token), so six boxes' parallel review subagents queued behind each other
and stalled. Prefix reuse (`REUSE: "1"`, homelab-flux fa1ee97) has been on
since: a 38k-token conversation's next turn went from 87 s to 9.6 s, with 24
new tokens prefilled. Watch `vllm:prefix_cache_hits_total` against
`vllm:prefix_cache_queries_total` before moving subagents back.

Since then delivery subagents run on a model of their own:
`CLAUDE_CODE_SUBAGENT_MODEL=qwen3.8-27b-qb2` on `aperture-deliver`, Switchyard
route `qwen3.8-27b-qb2` → Aperture (provider `qwen38-27b-qb2`, metered) → the
Qwen3.8-27B DFlash build on qb2, the Tenstorrent box (homelab-flux
`vllm-system/qwen38-27b-qb2*.yaml`). It seats 8 sequences at once, the most
this bundle can with DFlash on (both tried and reverted 2026-12-03): DFlash
verifies every live request in one 32-row tile (users x (drafts + 1) rows),
the model accepts only power-of-two batch sizes (10 fails with "Batch size 10
not supported"), and 16 users would leave one draft each in a 2-row bucket
the fused GDN kernel can't build. More seats means plain decode
(`QWEN36_DRAFTER=mtp`), at about half the speed per request. Its prefix cache serves about 90% of prompt tokens
(`vllm:prefix_cache_hits_total` / `vllm:prefix_cache_queries_total`), and
`--enable-prompt-tokens-details` reports those hits as cached tokens in
Switchyard's stats. A KEDA HTTP scaler holds the first request,
wakes qb2 through nodenap and scales the model to zero after 30 idle minutes,
so a subagent after a quiet spell waits about 5 minutes; the harness sets
`API_TIMEOUT_MS=1200000` (and Switchyard's qb2 client 20 min) to cover it. Two
things to keep: the Deployment must not set `replicas` (Flux would scale it
back to zero under KEDA), and the Aperture provider lists its model instead of
using discovery (polling would keep qb2 awake). A subagent's WebSearch hits the
same Switchyard 500 as above. Read its
load from `/metrics` on the `qwen38-flash-next-api` service (Prometheus
doesn't scrape it): `vllm:num_requests_running`, `g6:s2_queued`,
`g6:s2_admission_stalls_total`.

Since 2026-12-05 the `qwen3.8-27b-qb2` route also splits subagents between
the two pools (`[routes.qb2.subagents]`, an `llm_classifier` on the flash-next
judge, decided once per subagent from Claude Code's `x-claude-code-agent-id`).
Reviews, critiques, audits and checks against a checklist go to flash-next on
the spark pair, and everything else stays on qb2, giving subagents 16 slots.
Both pools were mostly idle when this was set up: qb2 averaged 1.2 busy slots
of 8, and the sparks had nothing queued.

Both harnesses set `CLAUDE_CODE_MAX_CONTEXT_TOKENS=200000`. Claude Code doesn't
know the model name `switchyard`, assumes a 1M-token window and so never
compacts in time; the conversation then outgrows qwen's 262,144-token window
(vLLM counts the requested `max_tokens` against it) and the 200k Opus/Sonnet
window behind the OAuth login, and every tier answers HTTP 400. Symptom: a
burst of `upstream_error (HTTP 400 Bad Request)` in the container log and a box
stuck repeating the same turn.

`switchyard-triage` also denies the WebSearch tool (`permissions.deny` in its
`.claude/settings.json`). WebSearch sends Anthropic's built-in `web_search`
tool, which Switchyard cannot encode for qwen's OpenAI chat wire format
(`encode_openai_tools` in `switchyard-translation`, unchanged upstream as of
2026-12-03): every such turn the judge sends to the efficient tier fails with
HTTP 500 `lossy conversion rejected: MCP and provider tool encoding is not
implemented`, and Claude Code retries it until it gives up. Triage, rebase and
fix-ci don't need the web; research boxes run on `aperture-deliver`, whose
Sonnet passthrough carries the tool unchanged, though a WebSearch from one of
its qwen subagents would hit the same 500. Do not route a harness that
needs WebSearch through the composite route, and keep the deny when recreating
the config with `scripts/discobox-gateway-harness.sh`, which doesn't write it.

What to compare before moving another job: triage comments and labels on the
issues the experiment handled against the Sonnet-only ones before it, and the
share of calls per model in `/v1/stats` that stayed on the efficient tier.
Upstream marks `switchyard-server` "Demo" and the library "Beta"; the image is
pinned to one release on purpose. To stop the experiment, point
`harnessByJob.triage` (and `rebase`, `fix-ci`) back at `aperture-triage`.

## Branch protection

Workers push to a fork and open PRs, so `main` needs no rule for them. A
ruleset that blocks force-pushes and deletions on `main` is still cheap
insurance; requiring PRs would break the repository's own commit-to-main
convention, so it is not set.
