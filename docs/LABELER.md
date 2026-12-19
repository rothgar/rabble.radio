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

Then run the setup script with the public key as a `did:key`:

```sh
node scripts/labeler-plc-setup.mjs did:key:zQ3s...
```

It adds the `#atproto_label` verification method and the
`#atproto_labeler` service endpoint (`https://labeler.rabble.radio`) to the
account's DID document, keeping its other keys and services, and then
publishes the service record (step 3). It asks for the account **password**
and the **one-time code emailed** to the account, so the account owner runs
it. The live labeler is `did:key:zQ3shbpGUpq64fLCVK9sr8abCY96o5FYfyCQHL8k2NmSxtXuW`.

### 3. Publish the `app.bsky.labeler.service` record

Publish the account's `app.bsky.labeler.service` record — the list of label
values the labeler issues (Rabble's 15 topic categories as slugs, each with an
`en` and a `ja` name) — with the publish script. It reads the categories from
`src/lib/tags.ts` so the record never drifts from the app's tag vocabulary:

`labeler-plc-setup.mjs` runs this for you. To republish on its own (after
the categories change):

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

## Deployment

The labeler is production-only. It is deployed **only** by
`.github/workflows/deploy-production.yml` — on a `v*` tag or a manual run
(Actions, Run workflow) — never by a push to `main`. That workflow pushes
`LABELER_PRIVATE_KEY` and `LABELER_ADMIN_TOKEN` to the Worker as secrets and
deploys it, then checks `https://labeler.rabble.radio/healthz` reports
`ok` before the run is green.

The command in step 7 is for the initial manual deploy only; from then on,
changes under `labeler/` reach the live Worker only through a production
deploy (a `v*` tag or a manual run of `deploy-production.yml`).

## Which app deployments emit

The labeler signs as Rabble's **production** identity, so only the production
app deployment may drive it. `rabble-prod` (rabble.radio) is the only
deployment that carries both `LABELER_URL` and the `LABELER_ADMIN_TOKEN`
secret, and is therefore the only one that can emit labels or retractions.
`deploy-production.yml` sets that secret on `rabble-prod` from the repository
secret of the same name on every production deploy.

The development deployment (`rabble-dev`, rabble.rodeo) carries **neither**:
its `wrangler.jsonc` sets no `LABELER_URL` and it is never given
`LABELER_ADMIN_TOKEN`, so its `emitLabel` calls are a logged no-op and it can
never sign a label as Rabble. See `docs/DEPLOY.md` for where each is (and is
not) set.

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
- `GET /xrpc/com.atproto.label.subscribeLabels` — WebSocket subscription of new
  labels (DAG-CBOR frames)
- `POST /admin/labels` — emit a new label (gated by `LABELER_ADMIN_TOKEN`)
- `GET /healthz` — liveness / provisioning status

The main app is the only client of `POST /admin/labels`: after a show's
recording is transcribed and its topics classified, the app emits one label
per topic on the show's `radio.rabble.show` record, its calendar event, its
recording sidecar, and the host's own DID (issue #1028). Each label's value
is the topic's slug (the same slugs ALLOWED_LABEL_VALUES accepts); every
record subject must live in the host's own repo, and the DID subject is
always the host's own DID from our database, never one a PDS replies with. It
authenticates with the same `LABELER_ADMIN_TOKEN`, set as a secret under the
same name on the production app Worker only (see "Which app deployments
emit" above and `docs/DEPLOY.md`).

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
