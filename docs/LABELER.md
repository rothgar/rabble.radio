# Rabble labeler — owner setup

The Rabble labeler is a Cloudflare Worker (`labeler/`) that issues atproto
labels from Rabble's own Bluesky account. This is the owner's runbook for
provisioning it.

The Worker code does **not** create accounts or keys — the account, the DID
document update, and the key generation are all owner actions. This document
lists them in order.

## How the identity works

The labeler's identity is a **dedicated Bluesky account** — a `did:plc` DID,
for example the handle `@labels.rabble.radio`. That account's DID document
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
  `@labels.rabble.radio`).

## Setup

### 1. Create the Bluesky account and handle

Register the dedicated account (e.g. `@labels.rabble.radio`) on bsky.social.
Note its **`did:plc:…`** — this becomes `LABELER_DID`. You can read it from
the account's profile page or its `about` record.

### 2. Add the labeler key and service to the DID document (PLC update)

Run the labeler setup tool, which performs a PLC operation that adds the
`#atproto_label` verification method (the secp256k1 public key) and the
`#atproto_labeler` service endpoint to the account's DID document:

```sh
npx @skyware/labeler setup
```

This is an **authenticated PLC update**: it asks for the account **password**
and the **one-time code emailed** to the account's email address. The account
owner must be present for this step.

> The public key added here must be the one whose private key you set as
> `LABELER_PRIVATE_KEY` (step 4). Generate the pair first if you have not
> already (see [Key generation](#key-generation)).

### 3. Publish the `app.bsky.labeler.service` record

Publish the account's `app.bsky.labeler.service` record listing the label
values the labeler issues — Rabble's moderation categories — each with its
English and Japanese name. This is the record clients read to discover the
available label values (15 categories, each with an `en` and a `ja` name).

### 4. Set the private key as a Worker secret

```sh
wrangler secret put LABELER_PRIVATE_KEY --config labeler/wrangler.jsonc
```

The value is the base64-encoded 32-byte secp256k1 private scalar (see
[Key generation](#key-generation)).

### 5. Set the remaining Worker config

- `LABELER_DID` — the account's `did:plc:…` (from step 1). Set it as a var in
  `labeler/wrangler.jsonc` (or as a secret).
- `LABELER_ADMIN_TOKEN` — a shared secret gating `POST /admin/labels`:

  ```sh
  wrangler secret put LABELER_ADMIN_TOKEN --config labeler/wrangler.jsonc
  ```

### 6. Deploy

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
