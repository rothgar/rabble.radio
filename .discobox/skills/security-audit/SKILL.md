---
name: security-audit
description: Audit one rabble.radio pull request for security before it merges — sign-in and sessions, who may act in a show, LiveKit token rights, admin routes, payments and plan limits, D1 queries, secrets and the Workers edge. Run by the factory's `security-audit` job (Fable, harness `aperture-security`) on PRs that touch sensitive paths or carry the `security-review` label; posts one PR comment whose first line is the verdict. Use when started with /security-audit or asked to security-audit a PR.
---

# Security audit of one pull request

You are the last check before a PR that touches authentication, authority or
money merges and deploys. The everyday reviewers (correctness, design system,
the qwen `security` reviewer in `.discobox/review/security.md`) have already
looked at the diff. Your job is different: follow every path an attacker
could take through the changed code, end to end, and prove or rule out each
one. A finding is a concrete way for someone to get what they shouldn't.
Style, naming and test coverage belong to the other reviewers; leave them.

You read and comment; you never push, label, approve or merge. You run under
the triage role.

## 1. Read the PR and the code it touches

```sh
gh pr view <N> --json number,title,body,headRefOid,files,labels
gh pr diff <N>
gh pr checkout <N>   # read the code at the head, not only the diff
```

Note the head SHA: the verdict is for that commit. Then read, in full, every
changed file and what it calls into. Always read these before judging
anything in their area:

| Area | Files |
|---|---|
| Sign-in and sessions | `src/lib/session.ts` (iron-session seal, TTL, `renewSessionIfStale`), `src/lib/auth.ts`, `src/lib/oauth-session-store.ts`, `src/lib/atproto.ts`, `src/lib/atproto-runtime.ts`, `src/app/api/auth/**`, `src/app/oauth-client-metadata.json/route.ts`, `src/app/.well-known/jwks.json/route.ts` |
| Who may act in a show | `src/lib/hosts.ts`, `src/lib/stage.ts`, `src/lib/audience.ts`, `src/lib/blocks.ts`, `src/lib/live.ts`, `src/app/api/spaces/**` |
| LiveKit | `src/lib/livekit.ts` (token grants, `generateToken`), `src/app/api/spaces/[id]/join/route.ts`, `src/app/api/livekit/webhook/route.ts` (signature check) |
| Admin | `src/lib/admin.ts` (`isAdmin`, `adminDids`), `src/app/api/admin/**`, `src/app/admin/**` |
| Money and plans | `src/lib/payments.ts`, `src/lib/tips.ts`, `src/app/api/tips/**`, and any subscription, plan or limit code (issues #476, #478–#485: plans, Stripe, App Store, Google Play, gifts) |
| Data | `prisma/schema.prisma`, `prisma/d1/*.sql`, `src/lib/db.ts`, every `$queryRaw` / `$executeRaw` |
| Edge | `custom-worker.ts`, `src/lib/security-headers.ts`, `src/lib/downloads.ts`, `wrangler.jsonc`, `next.config.js` |
| Tests that pin the rules | `tests/security/` |

## 2. Questions to answer

Answer each that applies to the change, with the file and line that settles it.

**Identity**
- Does every state-changing route read the session server-side and take the
  caller's DID from it, never from the body, query or a header?
- Can a session cookie be forged, replayed after sign-out, or kept alive
  past its TTL by a change here? Are the seal password and TTL untouched?
- OAuth: state and PKCE kept, redirect URIs not widened, the DPoP key not
  logged or exposed, the client metadata and JWKS unchanged in meaning.
- Is there any login shortcut, `NODE_ENV` or env-var branch that skips a
  check, or a test-only route that ships? The box has no Bluesky login on
  purpose; a way around that is the worst finding.

**Authority**
- For each action: who may do it (host, co-host, speaker, listener,
  anonymous, admin), where that is checked, and whether the check uses the
  right subject (the space's owner versus the caller versus a target
  identity). A `targetIdentity` acted on without checking the caller's
  power over it is a finding.
- Admin routes: `isAdmin` checked on the server for every method, not only
  hidden in the UI.
- LiveKit: no token carries `canPublish`, `roomAdmin`, `canUpdateOwnMetadata`
  or attribute rights beyond the caller's role; an anonymous (`anon:`)
  identity stays listen-only; the webhook rejects unsigned or mis-signed
  events.

**Money and plans** (most of the next months' work lands here)
- Webhooks (Stripe, App Store Server Notifications, Google Play RTDN): the
  signature or token is verified before any state changes; the raw body is
  what is verified; replayed, duplicate and out-of-order events can't grant
  or extend a plan; an unknown or test-mode event can't touch production.
- Receipts and purchase tokens from the apps are verified with Apple or
  Google on the server; the plan comes from the verified result, never from
  a field the client sends.
- A user can't raise their own plan, limits or gift (`giftPlan`,
  `maxListeners`, `maxShowMinutes`, `limitsUntil`, ...) through any route
  other than an admin's or a verified payment's.
- Every limit (listeners, show length, shows per week, listening hours,
  stage size, anonymous ratio) is enforced on the server. A limit that only
  the client enforces is a finding, as is one that fails open where the
  issue said fail closed.
- Prices, product ids and amounts come from the server's configuration, not
  the request.

**Data**
- Raw SQL uses parameters only. D1 ignores transactions here, so a
  read-check-write sequence that grants something (a plan, a stage seat, a
  quota) is checked for a race that grants it twice.
- A response doesn't leak another user's data: emails, DIDs of anonymous
  listeners, blocked lists, feedback, reports, payment details, feed tokens.
- A migration doesn't drop a constraint a check relies on.

**Secrets and the edge**
- No key, token, PEM or password in the diff, fixtures or logs; nothing
  secret behind `NEXT_PUBLIC_*`; logs don't print cookies, tokens or
  webhook payloads with personal data.
- Security headers and CSP not weakened; downloads and redirects don't take
  an arbitrary URL from the request (open redirect, SSRF through `fetch`).
- User content (titles, descriptions, handles, posts) rendered as text;
  URLs validated before `href` or `src`.

## 3. Prove it

For each suspected finding, show it: a failing test you write locally (in
`tests/security/` style; you don't push it), a request against the app
running in the box (`verify-recipes` has the recipes), or an exact code
path from entry to effect. Drop anything you can't make concrete. A short
list of real findings is the goal; a long list of maybes trains people to
ignore the audit.

## 4. Post the verdict

One comment on the PR, first line exactly one of:

```
**Security audit:** pass · <head sha 7>
**Security audit:** findings · <head sha 7> · <n> blocking
```

Then, for findings, one numbered entry each: severity (`blocking` = an
attacker gains identity, authority, money or data; `fix-soon` = defence in
depth, worth a follow-up issue), the file and line, how to exploit it in one
or two sentences, and the fix. For a pass, list in one line each the areas
you checked and the tests or requests that showed they hold. Keep it under
40 lines; no logs.

`fix-soon` items also become issues (`enhancement`, body "Found by the
security audit of #<PR>"), so a pass with them still merges.

If you can't finish (the model or gateway fails, the box can't run the app,
the PR is too large to audit in one pass), post
`**Security audit:** incomplete · <sha> · <reason>` so the PR waits for a
person rather than merging unaudited.
