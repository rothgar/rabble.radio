# Architecture

rabble.radio runs live audio shows for Bluesky users. One Next.js 15 (App
Router) app, built with OpenNext, runs as a Cloudflare Worker with D1 for
data and R2 for files. LiveKit Cloud carries the audio and records it. Sign-in
uses atproto OAuth, and the app writes records to each user's own PDS. The web
app, the Android app and the iOS app all call the same Worker API and connect
to the same LiveKit rooms.

This document describes what the code and config on `main` do. File paths are
relative to the repository root.

## System overview

```mermaid
flowchart LR
  subgraph Clients
    Web["Web browser<br/>Next.js pages + livekit-client"]
    Android["Android app<br/>Compose + LiveKit SDK"]
    IOS["iOS app<br/>SwiftUI + LiveKit SDK"]
    Pods["Podcast apps"]
  end

  subgraph CF["Cloudflare account"]
    Worker["Worker rabble-dev / rabble-prod<br/>custom-worker.ts + OpenNext"]
    Cron["Cron trigger<br/>every 5 min"]
    QCopy[["Queue: pds-copy<br/>PDS copy + transcription"]]
    QPush[["Queue: push-notifications"]]
    D1[("D1<br/>Prisma schema")]
    R2[("R2 bucket<br/>recordings, transcripts,<br/>artwork, music, builds")]
    AI["Workers AI<br/>Whisper + topic classifier"]
    Labeler["Worker rabble-labeler<br/>labeler.rabble.radio"]
    LD1[("D1 rabble-labeler<br/>signed labels")]
  end

  subgraph LK["LiveKit Cloud project"]
    SFU["SFU rooms<br/>space-ID"]
    Egress["Egress<br/>track composite"]
  end

  subgraph AT["atproto / Bluesky"]
    PDS["User PDS + OAuth server"]
    AppView["public.api.bsky.app<br/>AppView"]
    Ident["bsky.social resolveHandle<br/>plc.directory"]
    RabbleAcct["rabble.radio account<br/>app password"]
    LabelerAcct["labeler.rabble.radio account<br/>DID doc + labeler service record"]
  end

  subgraph Pay["Payments"]
    Stripe["Stripe"]
    Apple["App Store Server API"]
    Play["Google Play Developer API"]
  end

  subgraph Other["Other services"]
    Push["FCM + Web Push services"]
    Trends["ESPN, Google Trends RSS"]
  end

  Web -->|"HTTPS, session cookie"| Worker
  Android -->|"HTTPS, cookie from login WebView"| Worker
  IOS -->|"HTTPS, cookie from login WebView"| Worker
  Pods -->|"RSS, audio 302 to R2"| Worker
  Web -->|"WebRTC audio"| SFU
  Android -->|"WebRTC audio"| SFU
  IOS -->|"WebRTC audio"| SFU

  Worker -->|"Prisma"| D1
  Worker -->|"R2 binding + S3 API"| R2
  Worker -->|"JWTs, RoomService, sendData"| SFU
  SFU -->|"webhook: participant joined/left"| Worker
  Worker -->|"start/stop egress"| Egress
  Egress -->|"MP4 upload, S3 API"| R2
  Cron -->|"scheduled(): internal POSTs"| Worker
  Worker -->|"send"| QCopy
  Worker -->|"send"| QPush
  QCopy -->|"queue()"| Worker
  QPush -->|"queue()"| Worker
  Worker -->|"Whisper, classify topics"| AI
  Worker -->|"POST /admin/labels<br/>(rabble-prod only)"| Labeler
  Labeler --> LD1
  AppView -->|"subscribeLabels, queryLabels"| Labeler
  LabelerAcct -.->|"DID doc names the endpoint<br/>and signing key"| Labeler

  Worker -->|"OAuth, putRecord, uploadBlob"| PDS
  Worker -->|"getFollows, getProfile,<br/>typeahead, getTrends"| AppView
  Worker -->|"resolve handle / DID"| Ident
  Worker -->|"post, listNotifications,<br/>searchPosts"| RabbleAcct

  Worker -->|"Checkout, Portal"| Stripe
  Stripe -->|"webhooks"| Worker
  Worker -->|"verify transactions"| Apple
  Apple -->|"Server Notifications V2"| Worker
  Worker -->|"verify, acknowledge"| Play
  Play -->|"RTDN"| Worker
  Worker -->|"send"| Push
  Worker -->|"fetch"| Trends
```

## Life of a show

```mermaid
sequenceDiagram
  autonumber
  participant H as Host client
  participant W as Worker
  participant DB as D1
  participant P as Host PDS
  participant LK as LiveKit SFU
  participant E as LiveKit Egress
  participant R2 as R2
  participant Q as pds-copy queue
  participant AI as Workers AI
  participant L as Listener client
  participant LB as Labeler

  H->>W: POST /api/spaces (create, start now)
  W->>DB: insert Space
  W->>P: putRecord radio.rabble.show (public shows only)
  W->>LK: createRoom space-ID
  W-->>H: host token + wsUrl
  H->>LK: connect and publish mic (off air)
  L->>W: POST /api/spaces/ID/join
  W-->>L: listen-only token, canSubscribe false while off air
  L->>LK: connect (hears pre-show music locally)
  H->>W: POST /api/spaces/ID/live, action start
  W->>P: putRecord app.bsky.actor.status/self (public shows only)
  Note over W,P: If this write fails, go-live is rolled back with 502
  W->>LK: updateParticipant canSubscribe true for audience
  W->>LK: sendData on_air_changed
  W->>W: push-notifications queue, on_air
  W->>E: startTrackCompositeEgress to recordings/space-ID-ts.mp4
  W->>DB: Recording status starting
  E->>R2: upload MP4
  H->>W: POST /api/spaces/ID/live, action end
  W->>P: deleteRecord app.bsky.actor.status/self
  W->>E: stopEgress
  W->>DB: Recording status available, 30-day expiry
  W->>Q: recordingId, then kind transcribe
  Q->>W: POST /api/recordings/pds-copy
  W->>R2: stream object
  W->>P: uploadBlob, createRecord audio.recording + show.recording
  Q->>W: POST /api/recordings/transcribe
  W->>R2: read audio
  W->>AI: whisper-large-v3-turbo
  W->>R2: put transcript JSON next to the audio
  W->>P: putRecord shared record with transcripts
  W->>AI: classify transcript into up to 3 topic slugs
  W->>LB: POST /admin/labels per topic (public shows, production only)
  H->>W: POST /api/recordings/ID/publish
  W->>P: putRecord shared record with audioUrl
  Note over W: Episode appears in /podcast/handle/feed.xml
```

## 1. Deployments and Workers

There is one Worker codebase and two Wrangler environments in
`wrangler.jsonc`. The only other Worker is the atproto labeler
(`labeler/wrangler.jsonc`, serving `labeler.rabble.radio`), deployed only by
`deploy-production.yml` — see `docs/LABELER.md`.

| | Development | Production |
|---|---|---|
| Domain | rabble.rodeo | rabble.radio (`workers_dev: false`) |
| Worker | `rabble-dev` (top level) | `rabble-prod` (`env.production`) |
| D1 (`DB`) | `rabble-dev` | `rabble-prod` |
| R2 (`RECORDINGS`) | `rabble-dev-recordings` | `rabble-prod-recordings` |
| Queues | `rabble-pds-copy`, `rabble-push-notifications` | `rabble-prod-pds-copy`, `rabble-prod-push-notifications` |
| Workers AI | `WORKERS_AI` | `WORKERS_AI` |
| Cron | `*/5 * * * *` | `*/5 * * * *` |
| LiveKit | dev LiveKit Cloud project | production LiveKit Cloud project |
| Deployed by | push to `main` (`.github/workflows/deploy.yml`) | `v*` tag or manual run (`.github/workflows/deploy-production.yml`) |

Other bindings: `ASSETS` (OpenNext static assets) and `WORKER_SELF_REFERENCE`
(a service binding to itself, used by OpenNext). Vars in `wrangler.jsonc`
hold non-secret config: public URLs, the R2 S3 endpoint and bucket name,
admin and moderator DID lists, the VAPID public key, Stripe price ids, App
Store and Play product ids, sandbox/test-purchase switches, and
`ATPROTO_APP_PROFILE_IDENTIFIER` (the rabble.radio account).

Secrets, set with `wrangler secret put` (`docs/DEPLOY.md`): `SESSION_SECRET`,
`JWKS_PRIVATE_KEY`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`,
`S3_ACCESS_KEY`, `S3_SECRET_KEY`, `VAPID_PRIVATE_KEY`,
`FIREBASE_SERVICE_ACCOUNT_JSON`, `FEEDBACK_READ_TOKEN`, `CRASH_REPORT_SECRET`,
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET`, `APPLE_IAP_*`, `APPLE_BUNDLE_ID`,
`GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON`, `GOOGLE_PLAY_RTDN_TOKEN`,
`ATPROTO_APP_PROFILE_PASSWORD` (production only, so the dev Worker never posts
as rabble.radio). Optional: `CLOUDFLARE_TURN_KEY_ID` /
`CLOUDFLARE_TURN_API_TOKEN` (`src/lib/turn.ts`), unset with LiveKit Cloud,
which supplies its own TURN.

### `custom-worker.ts`

The Worker entrypoint wraps the OpenNext handler (`.open-next/worker.js`).
`open-next.config.ts` turns off the incremental cache, so every page that
reads the database renders per request.

- **`fetch`**: `GET`/`HEAD` for `/downloads/*` (mobile builds, R2 `builds/`),
  `/music/*` (pre-show music, R2 `music/`, with range requests) and
  `/artwork/*` (show art, R2 `artwork/`) are served straight from the R2
  binding, outside Next.js, so they keep `content-length`. Everything else
  goes to Next.js. Every response gets the headers from
  `src/lib/security-headers.ts`.
- **`scheduled`** (every five minutes): POSTs to internal routes in-process,
  with a per-isolate token that `src/lib/cron.ts` checks, so outside callers
  get 403.
- **`queue`**: routes each message to an internal route with the same token,
  and awaits it so the message is acked only after the attempt. Every
  handler is idempotent, so retries are safe.

| Trigger | Route | What it does |
|---|---|---|
| cron | `/api/spaces/expire` | Expires stale unscheduled shows. |
| cron | `/api/spaces/recording/expire` | Deletes unpublished recordings (and transcripts) past their 30-day `expiresAt`. |
| cron | `/api/spaces/announce-popular` | Posts one Bluesky announcement for the most popular live show from the rabble.radio account (`src/lib/popular-shows.ts`). No-op without the app password. |
| cron | `/api/spaces/end-overlong` | Ends shows past their plan's duration cap. |
| cron | `/api/spaces/remove-listen-limited` | Removes Free listeners past their weekly listening limit from LiveKit rooms. |
| cron | `/api/spaces/suggest` | Keeps three hostless suggested shows open per language (`src/lib/suggested-shows.ts`). |
| cron | `/api/recordings/transcription-retry` | Re-drives a bounded batch of recordings whose transcription failed. |
| cron | `/api/labels/retry-retractions` | Re-sends label retractions the labeler has not accepted yet (`retryPendingRetractions` in `src/lib/show-labels.ts`). |
| cron | `/api/users/resync-follows` | Re-syncs imported Bluesky follows and bell flags for the most overdue users. |
| cron | `/api/mentions/collect` | Stores mentions/replies/quotes of rabble.radio and posts linking the sites (`BlueskyMention`). No-op without the app password. |
| cron | `/api/plan-limit-events/prune` | Retention sweep for `PlanLimitEvent`. |
| cron | `/api/subscriptions/play/verify/prune` | Retention sweep for `PlayVerifyCall` / `PlayVerifyFailure`. |
| cron | `/api/episode-downloads/prune` | Drops 24-hour download dedup markers. |
| pds-copy queue, `{ recordingId }` | `/api/recordings/pds-copy` | Streams the recording to the owner's PDS and writes the recording records. |
| pds-copy queue, `{ kind: 'transcribe', recordingId }` | `/api/recordings/transcribe` | Runs Whisper, stores the transcript with speakers, classifies the topics and emits them as labels. |
| push queue, `{ kind, spaceId, ... }` | `/api/push/fanout` | Pages through reminder and follower recipients for `on_air` or `scheduled` events and sends Web Push and FCM. |

`custom-worker.ts` also re-exports `DOQueueHandler` and `DOShardedTagCache`
from the OpenNext build. `wrangler.jsonc` declares no Durable Object
bindings for them.

### Deploys

`deploy.yml` runs on every push to `main`: typecheck, lint, test, D1
migrations (`prisma/d1/`), `pnpm cf:deploy`, a health check, and rollback with
`wrangler rollback` if the check fails. It also builds the Android debug APK
to R2 `builds/` when `android/` changed; `deploy-ios.yml` uploads iOS builds
to TestFlight. `deploy-production.yml` does the same for `rabble-prod` on a
`v*` tag, plus the signed Play bundle. `uptime.yml` checks `/api/health` on
both sites every five minutes; `log-triage.yml` scans Workers logs every six
hours.

### Mobile apps

`android/` (Kotlin, Compose) and `ios/` (SwiftUI) are API clients of the same
Worker. Sign-in runs the web OAuth flow in a WebView and the apps reuse the
`bs_spaces_session` cookie for API calls
(`android/app/src/main/java/radio/rabble/android/data/SessionStore.kt`,
`ios/Rabble/Data/SessionStore.swift`). They join rooms with the LiveKit
Android/iOS SDKs using tokens from the same join route, get push through FCM
(`DeviceToken`), and buy plans through Google Play and the App Store.

## 2. LiveKit

Media runs on LiveKit Cloud, one project per environment (`docs/DEPLOY.md`).
The Worker talks to it with `livekit-server-sdk` (`src/lib/livekit.ts`):
`AccessToken` for JWTs, `RoomServiceClient` for rooms, participants and data,
`EgressClient` for recording. Config: `LIVEKIT_URL`, `LIVEKIT_API_KEY`,
`LIVEKIT_API_SECRET`, optional `LIVEKIT_PUBLIC_URL` / `EGRESS_WS_URL`.

### Rooms and identities

- One room per show, named `space-<Space.id>` (`roomNameForSpace`), created
  idempotently with a 30-minute empty timeout, 5-minute departure timeout and
  1000-participant cap (`createRoom`).
- A participant's identity is their DID. Anonymous listeners get
  `anon:<hash>`, a one-way hash of a random secret kept in a cookie
  (`src/app/api/spaces/[id]/join/route.ts`, `src/lib/anonymous.ts`).
- Stage membership lives in D1 (`StageSpeaker`, `StageInvite`, `StageBlock`,
  `ShowHost`). The LiveKit permission is set to match it.

### Token grants

Tokens are minted by `generateToken`, with a one-hour TTL by default and
`roomJoin` scoped to one room. Every token carries `canUpdateOwnMetadata`
(clients set attributes such as the raised hand).

| Role | Minted by | `canPublish` | `canSubscribe` | `canPublishData` |
|---|---|---|---|---|
| Owner (host) | `createHostToken` (`POST /api/spaces`), join route | yes | yes | yes |
| Co-host | join route (`cohost` token role) | no; granted live | yes | no; granted live |
| Speaker | `acceptStageInvite` in `src/lib/stage.ts`, join route on reconnect | no; granted live | yes | no |
| Signed-in listener | join route | no | only while on air | no |
| Anonymous listener | join route | no | only while on air | no |

Only the owner's token carries publish rights. A co-host's or speaker's mic
comes from a server-side `updateParticipant` call (`muteParticipant`) when
they accept, are unmuted, or reconnect while seated. A kept token therefore
cannot reopen a mic on its own. The join route also refuses listeners when a
show is at its listener cap, an anonymous guest's 5-minute budget is used up,
or a Free listener's weekly limit is reached; for capped listeners it shortens
the token TTL to the time left.

While a show is off air, listeners hold `canSubscribe: false`, so the host and
co-hosts can talk privately while listeners hear pre-show music. The music
plays on each client from R2 (`src/lib/music.ts`) and never goes through
LiveKit. Going on air calls `setAudienceSubscriptions(room, true)`.

### Data messages and attributes

Clients do not publish data messages. The server sends them with
`broadcastRoomData` (reliable `sendData`), and clients accept only server
broadcasts (`isServerBroadcast` in `src/components/SpaceRoom.tsx`).

| Message `type` | Sent from |
|---|---|
| `on_air_changed` | `src/app/api/spaces/[id]/live/route.ts`, `src/lib/live.ts` |
| `space_updated` (title, music mood, music on stage) | `src/app/api/spaces/[id]/route.ts` |
| `stage_invite`, `stage_invite_declined`, `stage_role_changed`, `stage_removed` | `src/lib/stage.ts` |
| `host_changed`, `cohost_removed` | `src/lib/stage.ts`, `src/lib/cohosts.ts` |
| `reaction` | `src/app/api/spaces/[id]/reactions/route.ts` |

A raised hand is a participant attribute (`hand: "1"`), not a message.

### Webhook

`POST /api/livekit/webhook` (`src/app/api/livekit/webhook/route.ts`) verifies
events with `WebhookReceiver` and handles only `participant_joined` and
`participant_left`:

- records presence (`ShowParticipation`) for metrics;
- on join, evicts blocked, kicked or over-limit identities and syncs publish
  and subscribe rights to the stage roster;
- on leave, ends the show once no host or co-host with publish rights is left:
  an on-air show ends like `action: 'end'`, a never-aired show is deleted.

Without the webhook, an abandoned show ends only through the five-minute
sweep.

### Recording (egress)

When a host on a plan with recording goes on air, the live route calls
`startRecording` (`startTrackCompositeEgress`, MP4, no manifest). Egress
uploads to R2 through its S3 API (`S3_ENDPOINT`, `S3_ACCESS_KEY`,
`S3_SECRET_KEY`, bucket `RECORDING_BUCKET`) at
`recordings/space-<id>-<startedAtMs>.mp4`. A `Recording` row is created as
`starting`. Recording is best-effort: if egress fails, the show still goes
live and the response carries `recordingError`.

On end (`endLiveShow` in `src/lib/live.ts`), `stopRecording` stops the
egress, `completeRecording` marks the row `available` with its size from
R2, and two messages go to the pds-copy queue:

1. **PDS copy** (`src/lib/recording-pds.ts`): only when `showSavesToPds`
   (public audience, has an owner). It checks the PDS's `blobUploadLimit`,
   streams the object from R2 to the owner's PDS with `uploadBlob`, and
   writes the shared and sidecar records. The result is stored in
   `Recording.pdsCopyStatus` and the record URIs.
2. **Transcription** (`src/lib/transcription.ts`): same gate. Recordings up to
   24 MB are sent to `@cf/openai/whisper-large-v3-turbo` through the
   `WORKERS_AI` binding. The segments (start, end, text) are written to
   `<s3Key>.transcript.json` (plus a `.transcript.vtt`) in R2, a `transcripts`
   array is set on the row (served by
   `GET /api/recordings/[id]/transcript`), and the entries are added to the
   shared PDS record. Each segment carries the DID of the speaker who was on
   air for most of it, from the active-speaker timeline the room clients
   report during the show (`POST /api/spaces/[id]/active-speakers`,
   `SpeakerTimelineEvent`).
3. **Topics and labels**: the transcript, title and description are
   classified into up to three topic slugs (`classifyShowTopics` in
   `src/lib/show-topics.ts`, `@cf/meta/llama-3.2-3b-instruct`), stored in
   `Recording.topics`, and emitted as labels (see Topic labels below).

Afterwards:

- Replay and podcast enclosures use `GET /api/recordings/[id]/audio`, which
  checks the audience gate and redirects to a short-lived signed R2 URL.
- `POST /api/recordings/[id]/publish` marks the recording as a podcast
  episode and adds or removes `audioUrl` on the shared PDS record. Feeds:
  `/podcast/[handle]/feed.xml` (host),
  `/podcast/[handle]/show/[id]/feed.xml` (show) and
  `/podcast/following/[token]/feed.xml` (a listener's private feed)
  (`src/lib/podcast-feed.ts`). Downloads are counted in
  `EpisodeDownloadDaily`.
- `Recording.topics` (minus the host's exclusions) also drives the topic
  stations and topic search, which read D1, not labels.

## 3. atproto and Bluesky

### Sign-in

`src/lib/auth.ts` builds an `@atproto/oauth-client` confidential client:

- Client metadata at `/oauth-client-metadata.json`
  (`src/app/oauth-client-metadata.json/route.ts`) and keys at
  `/.well-known/jwks.json`; `private_key_jwt` with ES256 (`JWKS_PRIVATE_KEY`),
  DPoP-bound tokens, redirect `/api/auth/bluesky/callback`.
- Scope `atproto transition:generic`.
- In local dev, with no `PUBLIC_URL`, it uses a loopback client instead.
- Handles are resolved through `bsky.social` `resolveHandle`, and DID
  documents through `plc.directory` or `did:web` (`src/lib/atproto-runtime.ts`,
  which replaces the stock resolvers because workerd refuses
  `redirect: "error"`).
- OAuth sessions (keyed by DID) and in-flight state are stored in D1
  (`OAuthSession`, `OAuthState`, `src/lib/oauth-session-store.ts`), because
  Worker isolates share no memory.
- The app's own session is an iron-session cookie `bs_spaces_session` holding
  DID and handle, valid 30 days (`src/lib/session.ts`).

On callback the app reads the profile through the user's session, upserts
`User`, warms the follow and block caches and, for a new user, imports their
Bluesky follows as `HostFollow` rows (`src/lib/follow-import.ts`).

Server-side writes for a user go through `agentForDid` (`src/lib/atproto.ts`),
which restores that user's OAuth session from D1.

### Records written to PDSes

| Collection | Repo | Written when | Holds | Code |
|---|---|---|---|---|
| `app.bsky.actor.status` (rkey `self`) | Whoever puts the show on air (owner or co-host) | Go on air; deleted on end. Skipped for restricted shows. | `status: live` and an external embed linking to the show | `src/lib/atproto.ts`, live route, `src/lib/live.ts` |
| `community.lexicon.calendar.event` (rkey = space id) | Host | Scheduled show created; status updated on edit, cancel or reopen | name, description, `startsAt`, virtual mode, status, show URL | `src/lib/atproto.ts`, `src/app/api/spaces/route.ts`, `src/app/api/spaces/[id]/route.ts` |
| `radio.rabble.show` (rkey = space id) | Host | Public show created, edited or given artwork; deleted when the show is deleted or becomes restricted | name, description, URL, icon blob (the album art) | `src/lib/show-records.ts` |
| `radio.rabble.show.subscription` | Follower | Follow a show; deleted on unfollow | the show record's AT URI | `src/lib/show-records.ts`, `src/app/api/spaces/[id]/follow/route.ts` |
| `community.lexicon.media.audio.recording` (TID) | Show owner | After the show ends (pds-copy queue); updated on publish/unpublish and transcription | audio blob, title, contributors (owner and co-host DIDs), `recordedAt`, `audioUrl` while published, `transcripts` | `src/lib/recording-pds.ts` |
| `radio.rabble.show.recording` (same TID) | Show owner | With the shared record | pointer to the shared record, space id, show URI | `src/lib/recording-pds.ts` |
| `app.bsky.graph.block` | The host or co-host who chose a network-wide block | Stage "block everywhere" | blocked DID | `src/lib/stage.ts` → `publishBlockRecord` |
| `app.bsky.feed.post` | rabble.radio account (app password) | Popular-show watcher | announcement text and link | `src/lib/popular-shows.ts` |
| `community.lexicon.app.profile` (`self`) | rabble.radio account | One-off script | app listing | `scripts/publish-app-profile.ts` |

Every write except the on-air status is best-effort: failures are logged or
recorded on the row and never block the action that triggered them.

`lexicons/` holds the schemas for `radio.rabble.show`,
`radio.rabble.show.recording`, `radio.rabble.show.subscription`, and a draft
of `community.lexicon.media.audio.recording` used by tests. The app does not
publish the `community.lexicon.*` lexicons itself.

### Topic labels

Rabble runs its own atproto labeler so a show's topics are visible across
the network, not only in Rabble. The labeler is the `labeler/` Worker on
`labeler.rabble.radio`, with its own D1 database (`rabble-labeler`) and the
`labeler.rabble.radio` Bluesky account
(`did:plc:zwgoyedb6ciomgjut2anmd4t`). That account's DID document names the
labeler endpoint and its secp256k1 signing key, and its
`app.bsky.labeler.service` record publishes the 15 topic slugs as label
values with English and Japanese names (`scripts/labeler-plc-setup.mjs`,
`scripts/labeler-publish-service.mjs`, `docs/LABELER.md`).

| Endpoint | Caller | Does |
|---|---|---|
| `POST /admin/labels` | rabble-prod (bearer `LABELER_ADMIN_TOKEN`) | Validates, signs and stores one label or negation |
| `GET /xrpc/com.atproto.label.queryLabels` | Anyone, rate-limited per IP by the `RateLimiterDO` Durable Object | Labels by subject URI pattern |
| `GET /xrpc/com.atproto.label.subscribeLabels` | The Bluesky AppView and other consumers | WebSocket stream of signed labels (DAG-CBOR), resumable by cursor |
| `GET /healthz` | Deploy checks | Whether the key material is provisioned |

How labels flow:

- **Emit** (`emitShowTopicLabels` in `src/lib/show-labels.ts`, called from
  transcription): only for shows that save to a PDS (public audience).
  Private shows get no transcript and no labels. Each active topic is
  labelled on the show record, the calendar event and the recording sidecar
  record, all in the host's own repo, and on the host's DID as an
  account-level rollup. A subject must be an AT URI in the host's repo that
  the labeler would accept.
- **Retract**: a negation label is sent when the host excludes a topic
  (`DELETE /api/spaces/[id]/topics/[slug]`), restricts or deletes the show
  (`src/app/api/spaces/[id]/route.ts`), or deletes a recording
  (`src/lib/recording.ts`). The host-DID rollup is kept while another of the
  host's shows still carries the topic. After an emit, the show is re-read
  and anything that went stale meanwhile is retracted.
- **Tracking**: `LabelEmission` holds one row per (subject, value), so a
  retraction is sent only for a label that is outstanding. A retraction the
  labeler did not accept stays `pendingRetraction` and is retried by the cron
  sweep; one it refuses as invalid is dropped. `markGen` and the row's
  `updatedAt` keep concurrent emits and retractions from undoing each other.
- **Where**: only production emits, and only while rabble-prod holds the
  `LABELER_ADMIN_TOKEN` secret (the same value as the labeler Worker's).
  rabble.rodeo has neither `LABELER_URL` nor the token, so labelling is a
  logged no-op there. The labeler is deployed
  only by `deploy-production.yml`.

Hosts still set topics by hand before or after a show (`SpaceTag`), and those
stay alongside the labels.

### Reads from Bluesky services

| Read | Service | Used for | Code |
|---|---|---|---|
| `app.bsky.graph.getFollows` | Public AppView, unauthenticated | `FollowCache` (1 h): home feed, admission to followers/following shows, follow import | `src/lib/follows.ts`, `src/lib/audience.ts` |
| `app.bsky.actor.getProfile` | Public AppView | Host eligibility (100 followers / 20 follows), `ProfileCountCache` | `src/lib/host-eligibility.ts` |
| `app.bsky.actor.searchActorsTypeahead` | Public AppView | Invite and co-host pickers | `src/lib/bluesky-typeahead.ts` |
| `app.bsky.unspecced.getTrends` | Public AppView | English suggested shows | `src/lib/suggested-shows.ts` |
| `app.bsky.graph.getBlocks` | User's session | `BlockCache`: hides blocked hosts | `src/lib/blocks.ts` |
| `app.bsky.notification.listActivitySubscriptions` | User's session | Keeps imported follows' `notify` flag in step with the Bluesky bell | `src/lib/atproto.ts`, `src/lib/follow-import.ts` |
| `listNotifications`, `feed.searchPosts` | rabble.radio account | Mentions and site-link watcher | `src/lib/bluesky-mentions.ts` |

The app does not use Jetstream or the firehose, and it does not read labels
back: Rabble's own surfaces use `Recording.topics` in D1. Labels are for the
rest of the network, which reads them from the labeler (Topic labels above).

### What breaks when a service is down

| Unavailable | Effect |
|---|---|
| User's PDS or its OAuth server | Sign-in fails. Going on air with a public show fails (502 `atproto_failed`) and is rolled back, because the status record is required. Restricted shows go live as usual. Show, calendar and subscription records are skipped. The PDS copy is marked failed, but the recording stays in R2 for replay and the podcast feed. Joining and listening are unaffected. |
| Public AppView | Follow lists fall back to the stale cache; with no cache, followers/following-restricted shows refuse viewers. Show creation is refused when eligibility can't be read and isn't cached; going on air fails open. Typeahead and English trend suggestions return nothing. |
| `bsky.social` resolver or `plc.directory` | Sign-in by handle fails, and restoring a session for a DID that needs resolving fails. |
| rabble.radio account | No announcements and no mention collection. Nothing else depends on it. |
| Rabble labeler | New topic labels are not issued, and a failed emit is not retried (the show's next recording emits again). Retractions stay pending and the cron sweep re-sends them once it is back. Rabble's own topic stations and search are unaffected. |

## 4. Data

### D1

D1 (SQLite) is accessed through Prisma 5 (`prisma/schema.prisma`, client in
`src/lib/db.ts`). Migrations are SQL files in `prisma/d1/`. D1 has no JSON
column, so JSON is stored as text.

| Area | Models |
|---|---|
| People | `User` (DID, handle, profile, bans, gift plan, locale, Stripe/Play ids) |
| Shows | `Space` (a station: title, audience, schedule, live flag, music, podcast settings, calendar URI), `SpaceTag` (up to 3 categories), `ShowSession` (one on-air run), `ShowAiring` (weekly allowance, no cascade), `ShowSessionTag` |
| Stage | `StageInvite`, `StageSpeaker`, `StageBlock`, `ShowHost` (co-hosts), `ShowInvite` (invited-audience allowlist) |
| Metrics | `ShowParticipation`, `ShowReaction`, `ShowShare`, `ShowLike`, `HostTopicStats`, `TopicStats` |
| Recordings | `Recording` (egress id, R2 key, status, published, PDS copy status and URIs, transcripts, topics), `SpeakerTimelineEvent` (active speakers over time), `EpisodeDownloadDedup`, `EpisodeDownloadDaily` |
| Labels | `LabelEmission` (per subject and value: outstanding, pending retraction) |
| Follows and notifications | `HostFollow`, `ShowFollow`, `ShowReminder`, `PushSubscription` (Web Push), `DeviceToken` (FCM) |
| Bluesky caches | `FollowCache`, `BlockCache`, `ProfileCountCache`, `BlueskyMention` |
| Auth | `OAuthSession`, `OAuthState` |
| Money | `Tip`, `Subscription` (Stripe, App Store, Play), `AppStoreAccountToken`, `PlayVerifyCall`, `PlayVerifyFailure`, `PlanLimitEvent` |
| Moderation and support | `Report`, `ModerationAction`, `Feedback` |

### R2

One bucket per environment (`RECORDINGS` binding; LiveKit egress and signed
URLs use the S3 API).

| Prefix | Contents | Written by |
|---|---|---|
| `recordings/` | Show audio (MP4) and `*.transcript.json` | LiveKit egress, transcription |
| `artwork/<spaceId>/` | Album art, content-addressed | `POST /api/spaces/[id]/artwork` |
| `music/` | Pre-show music (Kevin MacLeod, CC BY 4.0) | `scripts/upload-music.mjs` |
| `builds/` | Android APK | deploy workflows |

### Retention

- Unpublished recordings and their transcripts are deleted after 30 days
  (`RECORDING_TTL_DAYS`, `expireOldRecordings`). Published episodes are kept.
  Copies already on a PDS are not touched.
- Stale shows are expired by `/api/spaces/expire`. Unclaimed suggested shows
  expire after an hour.
- `PlanLimitEvent`, `PlayVerify*` and `EpisodeDownloadDedup` are pruned by
  their cron sweeps.
- `OAuthState` rows are deleted on callback. Pending co-host invites expire
  after 14 days, checked when read.

## 5. Other external services

| Service | Use | Code |
|---|---|---|
| Stripe | Tips (Checkout) and Plus/Pro subscriptions (Checkout, Customer Portal), webhooks at `/api/tips/webhook` and `/api/subscriptions/webhook` | `src/lib/payments.ts`, `src/lib/tips.ts`, `src/lib/subscriptions.ts` |
| App Store | StoreKit 2 transaction verification, App Store Server API status, Server Notifications V2 at `/api/subscriptions/app-store/notifications` | `src/lib/app-store.ts`, `src/lib/app-store-api.ts` |
| Google Play | `subscriptionsv2.get` and acknowledge, RTDN at `/api/subscriptions/play/rtdn` | `src/lib/google-play.ts` |
| Firebase Cloud Messaging | Push to the Android and iOS apps | `src/lib/fcm.ts` |
| Web Push (VAPID) | Push to browsers | `src/lib/push.ts` |
| Workers AI | Whisper transcription and the topic classifier, both through the `WORKERS_AI` binding | `src/lib/transcription.ts`, `src/lib/show-topics.ts` |
| ESPN scoreboard API, Google Trends RSS (Japan) | Suggested-show sources, best-effort | `src/lib/suggested-shows.ts` |
| Cloudflare TURN | Optional ICE relay credentials in the join response, unset with LiveKit Cloud | `src/lib/turn.ts` |
| Cloudflare Web Analytics | Beacon, off until `NEXT_PUBLIC_CF_BEACON_TOKEN` is set | `wrangler.jsonc` |

Plans (Free, Plus, Pro, Admin) are resolved from the `Subscription` rows of
every provider plus admin gifts (`src/lib/plans.ts`). Limits are enforced at
the join, live and stage routes (`src/lib/show-limits.ts`,
`src/lib/listen-limit.ts`, `src/lib/weekly-show-limit.ts`).
