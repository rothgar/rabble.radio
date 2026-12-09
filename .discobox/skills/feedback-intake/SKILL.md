---
name: feedback-intake
description: Turn reports from the feedback button on both sites (GET /api/feedback on https://rabble.rodeo with the FEEDBACK_READ_TOKEN credential and on https://rabble.radio with FEEDBACK_READ_TOKEN_PROD; the Play and TestFlight apps post to rabble.radio) into GitHub issues the owner decides on — grouped by symptom, de-duplicated against open issues, labelled `feedback` and `status/needs-decision` so the factory never starts work on them without the owner's say. Use when asked to process, triage or review feedback, or when a box is started with /feedback-intake.
---
# Feedback intake

People press the feedback button on the web sites and in the apps; the
reports land in the `Feedback` table of whichever site received them and
nowhere else. There are two sites with two databases: rabble.rodeo (the
development site; its web button and local app builds) and rabble.radio
(production; the Play and TestFlight apps are built against it, so most app
reports are there). This pass reads the new ones from both and files an
issue for each distinct, actionable thing, as a proposal for the owner. It
never changes code and never marks anything ready for work.

## 1. Read the reports

```bash
eval "$(discobox-access env)"   # delivers FEEDBACK_READ_TOKEN, FEEDBACK_READ_TOKEN_PROD and GH_TOKEN
read_site() {  # read_site SITE TOKEN → reports tagged with their site
  curl -sS -H "Authorization: Bearer $2" "https://$1/api/feedback?limit=200" \
    | jq --arg site "$1" '.feedback | map(. + {site: $site})'
}
{
  read_site rabble.rodeo "$FEEDBACK_READ_TOKEN"
  [ -n "${FEEDBACK_READ_TOKEN_PROD:-}" ] && read_site rabble.radio "$FEEDBACK_READ_TOKEN_PROD"
} | jq -s 'add | sort_by(.createdAt)' > /tmp/feedback.json
jq -r '.[] | "\(.id)\t\(.site)\t\(.createdAt)\t\(.category)/\(.platform)\t\(.message|.[0:80])"' /tmp/feedback.json
```

If `FEEDBACK_READ_TOKEN_PROD` is missing, say so in the run's parent issue
(step 5): the production reports were not read this run.

Each report has `id`, `message`, `category` (problem, idea, other, beta),
`platform` (web, android, ios), `appVersion`, `page`, `spaceId`, `handle`
(null when signed out), `email` (set only on a `beta` report — the Android
closed-testing sign-up address), `userAgent`, `context` (the client's own
diagnostics: room state, build id, device) and `createdAt`.

## 2. Find what was already processed

Every report that was handled is referenced by its id in an issue body or
comment as `<!-- feedback:ID -->`. Collect those markers:

```bash
gh api 'repos/rothgar/rabble.radio/issues?labels=feedback&state=all&per_page=100' \
  --jq '.[] | "\(.number)\t\(.state)\t\(.title)"'
gh api --paginate 'repos/rothgar/rabble.radio/issues?labels=feedback&state=all&per_page=100' \
  --jq '.[].body' | grep -o 'feedback:[a-z0-9]*' | sort -u > /tmp/seen.txt
for n in $(gh api --paginate 'repos/rothgar/rabble.radio/issues?labels=feedback&state=all&per_page=100' --jq '.[].number'); do
  gh api "repos/rothgar/rabble.radio/issues/$n/comments" --jq '.[].body' | grep -o 'feedback:[a-z0-9]*'
done | sort -u >> /tmp/seen.txt
```

A report whose id is in `/tmp/seen.txt` is done. Use `gh api` only (REST);
this box's credential does not cover GraphQL, so `gh issue` commands fail.

## 3. Decide, per new report

- **A problem or idea the owner should see**: file it (step 4). Several
  reports of the same thing become one issue quoting each of them.
- **Matches an open `feedback` issue**: one comment on that issue quoting
  the new report, with its marker.
- **An Android beta sign-up** (`category: beta`): never file a GitHub issue
  or quote it in one — the issue would be public and the report carries the
  submitter's email. Record it in the run's parent issue (step 5) as
  `skipped: beta sign-up (see /admin/feedback)` and nothing else; the owner
  reviews and enrolls these from the admin page, by hand.
- **Not actionable** (a test message, thanks, abuse, empty): record it in
  the run's parent issue (step 5) and nothing else.

When a report is about something the QA checks or a worker could
reproduce, say how, but do not reproduce it yourself beyond one quick look
(a curl, one screenshot): intake is a reading pass.

## 4. File an issue

```bash
gh api -X POST repos/rothgar/rabble.radio/issues \
  -f title='Feedback: <symptom or request, in the reporter's terms>' \
  -f 'labels[]=feedback' -f 'labels[]=status/needs-decision' -F body=@/tmp/issue.md
```

`status/needs-decision` means the owner has to say yes before any work
starts; the manager holds the issue until then, whatever its automation
settings. Do not add `bug`, `enhancement`, a priority or any other
`status/*` label: that is the owner's decision.

Body, at most 15 lines. The repository is public: never quote the report
or name the reporter. Paraphrase the problem in your own words with no
names, handles, emails or pasted text; the verbatim report stays in
`/admin/feedback` on the site the report came from (`site` in the JSON),
which the From line names.

```
**Report:** <your paraphrase of the problem, one or two sentences, no quotes>

**From:** <"signed in" or "signed out">, <platform> <appVersion or build id>, on <site> <page or show> at <createdAt>
**Context:** <one line from the diagnostics that matters, or "nothing notable">
**Looks like:** <your one-sentence reading: what is probably wrong or being asked>
**Suggested next step:** <reproduce via ..., ask the reporter ..., or product call>
<!-- feedback:ID -->
```

One marker line per report the issue covers. A comment on an existing
issue is the paraphrase, the From line and the marker.

As you file each new issue, note both its `#number` (for the body below)
and its numeric `id` (the `id` field in the `POST …/issues` response) —
step 5 needs the `id` to attach it as a sub-issue.

## 5. Open the run's parent issue and attach the new issues

Only when this run filed at least one new issue. A run that filed nothing
creates no parent and records nothing: there is no standing intake log to fall
back on (the old one was retired), so a run whose reports were all skipped or
non-actionable simply stops. When a parent does exist it is also where this
run's other notes go — the missing-`FEEDBACK_READ_TOKEN_PROD` note, beta
sign-ups, and non-actionable reports, each recorded in its body.

1. Create one parent issue for the whole run, titled
   `Feedback run <YYYY-MM-DD HH:MM UTC>` (the run's start time, UTC),
   labelled `feedback`. Its body lists every report read this run and
   where it went:

   ```
   Run <UTC timestamp>: <n> new report(s)
   - feedback:ID → #N (new) | → #N (comment) | skipped: <reason>
   ```

   ```bash
   gh api -X POST repos/rothgar/rabble.radio/issues \
     -f title='Feedback run <YYYY-MM-DD HH:MM UTC>' \
     -f 'labels[]=feedback' -F body=@/tmp/parent.md
   ```

2. Attach every issue this run filed as a sub-issue of that parent:

   ```bash
   gh api -X POST repos/rothgar/rabble.radio/issues/<PARENT_NUMBER>/sub_issues \
     -f sub_issue_id=<CHILD_ID>
   ```

   `sub_issue_id` is the child's numeric `id` (the `id` field from its
   `POST …/issues` response), **not** its `#number`. Attach only the issues
   this run filed; a report that became a comment on an existing issue is
   listed in the parent's body but is not attached.

When the last sub-issue of a parent is closed, the `close-parent` workflow
closes the parent automatically (`.github/workflows/close-parent.yml`,
`docs/discobox.md`).

## 6. Finish

End with a short summary in the terminal: reports read, issues opened or
updated by number, reports skipped. Then stop; the owner decides in the
console or on GitHub, and the manager takes it from there.
