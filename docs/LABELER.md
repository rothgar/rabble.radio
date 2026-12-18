# Rabble labeler — owner setup

The Rabble labeler is a Cloudflare Worker (`labeler/`) that issues atproto
labels from Rabble's own Bluesky account. This is the owner's runbook for
provisioning it.

The Worker code does **not** create accounts or keys — the account, the DID
document update, and the key generation are all owner actions. This document
lists them in order.

## How the identity works

The labeler's identity is a **dedicated Bluesky account** — a `did:plc` DID,
for example the handle `@labeler.rabble.radio`. That account's DID document
carries:

- a verification method `#atproto_label` — the secp256k1 **public key** the
  labeler signs labels with, and
- a service endpoint `#atproto_labeler` — the XRPC endpoints
  (`com.atproto.label.queryLabels` / `subscribeLabels`) that clients use to
  fetch and follow labels.

The DID document is the Bluesky account's, resolved through the PLC — the
Worker does **not** serve a DID document. The Worker only needs two things at
runtime:

- the **private key** (`LABELER_PRIVATE_KEY`, a Worker secret), and
- the account's **DID** (`LABELER_DID`, a `did:plc:…` string).

## Prerequisites

- A Cloudflare account with the `rabble-labeler` Worker and its D1 database
  (see `labeler/README.md` for D1 setup).
- A dedicated Bluesky account to act as the labeler (e.g.
  `@labeler.rabble.radio`).

## Setup

### 1. Create the Bluesky account and handle

Register the dedicated account (e.g. `@labeler.rabble.radio`) on bsky.social.
Note its **`did:plc:…`** — this becomes `LABELER_DID`. You can read it from
the account's profile page or its `about` record.

### 2. Add the labeler key and service to the DID document (PLC update)

Generate the key pair **first** (see [Key generation](#key-generation)):

```sh
node scripts/labeler-gen-keys.mjs
```

This prints the base64 **private** key (for `LABELER_PRIVATE_KEY`) and the
**public** key. Keep both — the private key is printed once and cannot be
recovered.

Then run the labeler setup tool and give it the **public key** you just
generated, rather than letting it generate one of its own — the public key in
the DID document must match the private key you will store as
`LABELER_PRIVATE_KEY`:

```sh
npx @skyware/labeler setup
```

When it asks for the public key, paste the one `labeler-gen-keys.mjs` printed.
This performs an authenticated PLC operation that adds the `#atproto_label`
verification method (the secp256k1 public key) and the `#atproto_labeler`
service endpoint to the account's DID document. It asks for the account
**password** and the **one-time code emailed** to the account's email address,
so the account owner must be present for this step.

### 3. Publish the `app.bsky.labeler.service` record

Publish the account's `app.bsky.labeler.service` record — the list of label
values the labeler issues (Rabble's 15 moderation categories, each with an
`en` and a `ja` name) — with the publish script. It reads the categories from
`src/lib/tags.ts` so the record never drifts from the app's tag vocabulary:

```sh
ATPROPO_PASSWORD=<app password> node scripts/labeler-publish-service.mjs
```

Create the app password in the account's Bluesky settings (Settings →
Security → **Generate App Password**) and use it as `ATPROPO_PASSWORD`; it is
not the account password.

### 4. Create the D1 database and apply its migrations

The labeler stores the labels it issues in a D1 database named `rabble-labeler`.
Create it (this prints a `database_id`):

```sh
wrangler d1 create rabble-labeler --config labeler/wrangler.jsonc
```

Copy the printed `database_id` into the `database_id` field of
`labeler/wrangler.jsonc` (it ships as a `0000…0000` placeholder). Then apply
the schema migrations:

```sh
wrangler d1 migrations apply rabble-labeler --config labeler/wrangler.jsonc
```

### 5. Set the private key as a Worker secret

```sh
wrangler secret put LABELER_PRIVATE_KEY --config labeler/wrangler.jsonc
```

The value is the base64-encoded 32-byte secp256k1 private scalar (see
[Key generation](#key-generation)).

### 6. Set the remaining Worker config

- `LABELER_DID` — the account's `did:plc:…` (from step 1). Set it as a var in
  `labeler/wrangler.jsonc` (or as a secret).
- `LABELER_ADMIN_TOKEN` — a shared secret gating `POST /admin/labels`:

  ```sh
  wrangler secret put LABELER_ADMIN_TOKEN --config labeler/wrangler.jsonc
  ```

### 7. Deploy

```sh
wrangler deploy --config labeler/wrangler.jsonc
```

## Runtime config

| Variable              | Value                                  | Secret? |
| --------------------- | -------------------------------------- | :-----: |
| `LABELER_PRIVATE_KEY` | base64 secp256k1 private scalar (32 B) |   yes   |
| `LABELER_DID`         | the account's `did:plc:…`             |   no    |
| `LABELER_ADMIN_TOKEN` | shared token for `POST /admin/labels`  |   yes   |

Until **both** `LABELER_PRIVATE_KEY` and `LABELER_DID` are set, the label
endpoints return `503` (the labeler is "off"); `/healthz` and `/` still
respond so the state can be checked.

## Key generation

Generate a fresh secp256k1 key pair with:

```sh
node scripts/labeler-gen-keys.mjs
```

It prints the base64 private key (for `LABELER_PRIVATE_KEY`) and the public
key (for the DID document / PLC update in step 2). The private key is printed
**once** — store it securely; it cannot be recovered from the public key.

## What the Worker serves

- `GET /xrpc/com.atproto.label.queryLabels` — pull labels by AT-URI pattern
- `GET /xrpc/com.atproto.label.subscribeLabels` — SSE stream of new labels
- `POST /admin/labels` — emit a new label (gated by `LABELER_ADMIN_TOKEN`)
- `GET /healthz` — liveness / provisioning status

## Limits and rate limiting

The two public read endpoints are open to anonymous callers, so they are
bounded on two axes to keep D1 read load and Worker time bounded:

- **Pattern cap.** A single `queryLabels` request may carry at most
  **50** `uriPatterns` (`MAX_URI_PATTERNS` in `labeler/src/index.ts`). Each
  pattern becomes a bound SQL parameter, and D1 caps bound parameters per
  query, so an unbounded list would both exceed that limit and build an
  arbitrarily large query. A request over the cap is rejected with **400**
  before any query runs.
- **Rate limit.** The read endpoints (`queryLabels` and `subscribeLabels`)
  are rate limited by a **Durable Object** named `RateLimiterDO`, bound in
  `labeler/wrangler.jsonc` under `durable_objects` as `RATE_LIMITER`. One DO
  instance is created per client IP (keyed on the `CF-Connecting-IP` header)
  and enforces a fixed window: **60 requests per 60 seconds per client IP**.
  A client over the limit receives **429 Too Many Requests**. The check lives
  in code (`rateLimitOk` in `labeler/src/index.ts`) rather than as a zone
  rule, so the limit ships with the Worker and is visible in the repo.

  To change the rate, edit `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` in
  `labeler/src/index.ts` and redeploy — there is no dashboard setting to keep
  in sync.

## The app worker's side of the connection

The main app worker hands a show's classified topics to this labeler after
each show's transcript is classified (issue #1037): for every topic it
`POST`s one label per show record to `POST /admin/labels`. It needs two
things on the app worker (`rabble-dev` / `rabble-prod`):

- `LABELER_URL` — this labeler's public base URL. Already committed in
  `wrangler.jsonc` (both environments) as `https://labeler.rabble.radio`.
- `LABELER_ADMIN_TOKEN` — **the same value as this Worker's
  `LABELER_ADMIN_TOKEN` secret**, set on the app worker with
  `wrangler secret put LABELER_ADMIN_TOKEN` (and
  `--env production` for `rabble-prod`).

Until the app worker's token is set, the app skips labeling silently (a
debug log line per would-be label), so the two Workers can be deployed in
either order.

Note that labels are **permanent**: the labeler has no delete path and
rejects retractions, so a label applied to a record stays on it. Because the
dev and prod app workers share this labeler and its token, a show labelled
from the dev environment (rabble.rodeo) keeps its labels forever — if that is
unacceptable, point the dev app worker at a separate labeler instance with
its own token instead.
