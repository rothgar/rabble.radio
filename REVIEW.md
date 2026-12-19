# REVIEW.md

Review notes earlier reviews and fixes left behind: what to check in this
code, and mistakes already made there.

## tests/components/space-room.test.tsx

- Before trusting a green run against a mocked LiveKit boundary, check
  every mocked context hook is actually wired: `useLocalParticipant` here
  must hand out the room's local participant (through `RoomContext`, as the
  real SDK does). It once read a module variable that nothing ever set, so
  it always returned `null` — `HostAutoUnmute` was inert under the mock,
  and any later test of local-participant behaviour (mic toggle,
  `isMicrophoneEnabled` state) would have passed vacuously.
- Assert the contract the issue states, not a stricter shape the real
  system cannot produce: the real `useRoom` hook always calls
  `setMicrophoneEnabled(!!audio)` on `SignalConnected`, so a listener join
  records one *disable* call (which never captures the microphone). "No mic
  request on join" is "no call *enables* the microphone"
  (`not.toContain(true)`), not "no call at all".

## src/components (fixed-position dialogs)

- A `fixed inset-0` dialog resolves against the nearest ancestor with
  `backdrop-filter`/`filter`/`transform` (CSS gives that ancestor a
  containing block for fixed descendants), not the viewport. Check every
  `fixed inset-0` dialog against its actual ancestors, not just where it
  looks like it sits in the JSX; render it through `createPortal` to
  `document.body` when a `backdrop-blur` (or `filter`/`transform`) ancestor
  is in the way. `BottomControlBar`'s leave dialog hit this nested inside
  `NocturneShell`'s `backdrop-blur` footer (issue #6); `FeedbackButton`'s
  dialog had the same bug nested inside `SiteHeader`'s `backdrop-blur`
  header, fixed the same way (issue #8).
- A confirmation dialog's action buttons should compose
  `src/components/ui/Button.tsx` (it already has `secondary` and `danger`
  variants, 44px touch targets, and the design system's 8px-corner
  `rounded-sm`), not hand-roll Tailwind classes. `BottomControlBar`'s leave
  dialog hand-rolled its own `ACTION_BTN`/`ACTION_BTN_SECONDARY` constants
  (including `rounded-full`, which the design system does not use for
  dialogs) before `Button` covered this case; a second hand-rolled dialog
  (`SpeakerCard`'s report dialog) repeated the same drift until issue #11's
  review caught it. Check a new dialog's buttons against `Button` first.
- The same hand-rolling means a motion fix lands as N copies instead of one.
  A previous pass gave `ACTION_BTN` (used well beyond the leave dialog — the
  on-air, mic, leave and raise-hand controls), `CreateSpaceForm.tsx`'s
  submit button, and the four hand-rolled join/listen/sign-in elements in
  `SpacePageClient.tsx` (the "Open the studio", "Listen" and "Join the show"
  buttons, plus the "Sign in" link beside "Listen") the same
  `transition-colors duration-150 active:opacity-80` individually, because
  none of them compose `Button`, which already carries that pattern on
  every variant; `DeleteSpaceButton.tsx`'s close-station button did move to
  `<Button variant="danger" fullWidth>`, since its classes were already a
  byte-for-byte match for that variant. `ShowListCard.tsx`'s action link
  and `AudienceRows.tsx`'s invite chip don't compose `Button` either
  (`ShowListCard`'s switches colour by `action.kind`, `Button` has no
  variant for that; `AudienceRows`'s chip is a sub-44px pill already tracked
  by the touch-target note below) and kept their own hand-rolled copies.
  Before patching another property onto any hand-rolled button in this
  file, check whether `Button` has grown (or should grow) a variant that
  fits its shape, not just whether one exists today.
- Issue #352 (the signal-arc delivery) was the predicted "next motion-token
  change", and added a `.pressable` class to `globals.css` precisely so it
  wouldn't need re-applying by hand everywhere: `Button`'s `classes()`,
  `ACTION_BTN`, `CreateSpaceForm`'s submit button, all four `SpacePageClient`
  join/listen/sign-in elements, `ShowListCard`'s action link and
  `AudienceRows`'s invite chip all now compose `.pressable` instead of
  carrying `transition-colors`/`active:opacity-80`/`active:translate-y-px`
  as literal copies — one declaration, nine call sites. `.pressable` is a
  plain CSS class, not tied to `Button`, so `ShowListCard` and
  `AudienceRows` could move to it even without `Button` growing a variant
  for their shapes; that's why they're on the list above despite the shape
  blockers still applying to a move to the `Button` *component*. The
  "Invited to the stage? Enter the studio" link this note previously
  tracked here no longer exists — removed by issue #380's host-invited
  rework (commit c446c9e; c4109072/c410907 is the earlier commit that
  added it) before this change.
- A portaled dialog's own `onKeyDown` only ever fires for an Escape pressed
  while focus is already somewhere inside its subtree. Neither dialog here
  moves focus into itself when it opens (no `autoFocus`/`ref.focus()` — it
  opens from a tap, and grabbing focus on a touch interaction would be its
  own trap), so right after the triggering click, `document.activeElement`
  is still the trigger button outside the portal — an `onKeyDown` on the
  backdrop div is dead code there, never reached. Issue #276's review caught
  both dialogs' backdrops justifying a `jsx-a11y/no-noninteractive-element-interactions`
  disable with exactly this non-working handler. Fixed with a document-level
  `keydown` listener in a `useEffect` gated on the open state instead —
  `FeedbackButton.tsx` and `SpeakerCard`'s own outside-click handler
  (`menuOpen`'s `mousedown` listener, same file) already use this shape.
  Any future dialog that wants Escape-to-dismiss needs the same document
  listener, not a handler on the dialog's own root element, unless that
  dialog also moves focus into itself on open.

## src/components/SpaceRoom.tsx

- `HostAutoUnmute` guards its once-only `setMicrophoneEnabled(true)` call
  against the `Room` instance (`autoUnmutedRooms`, a `WeakSet<object>`), not
  a component-local ref. The LiveKit `Room` lives in `ActiveRoomProvider` and
  survives SpaceRoom unmounting when the host leaves the studio page and
  comes back through `PersistentShowBar`; a per-mount ref would re-fire on
  every such remount and silently override a host's own mute. Any future
  "do this once per connection" effect in this file needs to key off the
  room, not the component's mount lifecycle.
- A new floating notification in this file must reuse `ReminderToasts.tsx`'s
  card recipe (`rounded-lg` panel radius, `text-body`/`text-caption` type
  tokens) rather than inventing a shape: the host_changed toast (issue #317)
  first landed as `rounded-full` with raw `text-sm font-medium` Tailwind
  classes, a third instance of the same drift already caught twice for
  dialog buttons (`rounded-full`, "which the design system does not use for
  dialogs", in the note above). It must also sit clear of `NocturneShell`'s
  own `sticky top-0 z-30` header — position below it (as `ReminderToasts`
  positions around `PersistentShowBar` via `barVisible`), not merely above it
  with a higher `z-index`.
- A field added to the `on_air_changed` data message that drives more than
  cosmetic UI needs the same `!sender` guard `host_changed` already carries
  (a few lines below), not just the message's own type/field checks: every
  stage speaker, not only the host, holds LiveKit `canPublishData: true`
  (`src/lib/livekit.ts`'s `videoGrantForRole`), so anyone on stage can
  publish a forged `on_air_changed` directly, same as `host_changed`'s own
  comment already warns. Issue #503 added `endsAt`/`maxShowMinutes` to this
  message so a listener who stays in the room refreshes the duration-cap
  countdown — but without the guard, a forged `endsAt` reaches the host's own
  `ShowDurationBanner`/`onLimitReached` and force-ends their show, something
  a plain forged `onAir` could never do before (caught in #503's review,
  round 1). Any further field added to `on_air_changed` that reaches a
  privileged action (not just a flag the UI merely displays) needs this
  checked again, not assumed to be as safe as `onAir` itself.
- A client-side countdown of a server-metered budget must start when the
  server starts metering, not when the listener joins or the component
  mounts. The anonymous 5-minute budget (issue #865) is metered from
  go-live — `recordJoin` no-ops until a `ShowSession` opens (see the
  pre-show note under `src/app/api/spaces/[id]/live/route.ts`) — so the
  anon `ListenLimitBanner` is gated on `isLive`, exactly like
  `ShowDurationBanner`: counting a pre-show hold against the budget would
  cut a guest off early even though the server would still admit them on
  rejoin. If you add another banner that counts down a server-metered
  allowance, start its clock on the same signal that starts the metering,
  not on mount.
- `spawnReaction` lifts a reaction chip to just above the sticky footer when
  the sender's tile sits just behind it, so the chip still rises in the
  sender's column instead of appearing to come out from behind the control
  bar. It is keyed off the `data-room-footer` hook on the `NocturneShell`
  footer — a production hook, deliberately **not** a `data-testid`, because
  production code must not depend on the test suite's ids (a test-only rename
  would otherwise silently drop the lift). The lift is clamped: it only fires
  when the tile is within 40px of the bar's top, and never lifts the chip more
  than ~40px above the tile, so a tile that is *deep* behind the bar keeps its
  chip at the tile itself (still visible, being z-50 over the z-30 bar) rather
  than having it teleported far away. This is coupled to the e2e expectations
  in `tests/e2e/room.spec.ts`: `expectSpawnedInTheSenderColumn` requires the
  chip to clear the footer, while `expectSpawnedFromAvatar` only tolerates a
  chip within ~40px of the avatar. If the footer's height/padding changes, or
  either of those helpers' expectations changes, re-check the lift window and
  the two helpers together.

## src/components/StageInvitePrompt.tsx and src/components/SpaceRoom.tsx (PDS-copy disclosure intentionally absent)

- The on-stage and stage-invite notices that told a stage guest their audio
  would be copied to the host's public PDS were deliberately removed (issue
  #1012), not lost. The product owner opted to document PDS storage on the
  about page (`src/app/about/page.tsx`, the `PDS_RECORDS` list) instead of a
  per-guest in-UI notice. Don't re-flag the absence of an in-UI "your audio
  will be copied to the host's public PDS" disclosure as a missing consent
  notice — that's a deliberate product decision, not a regression. If the
  owner later wants it back, that's a product call, not a bug to fix here.

## src/lib/livekit.ts (participant permission defaults)

- A LiveKit `ParticipantInfo.permission` can be missing or omit
  `canPublish` right after a participant joins (not yet synced), and the
  two helpers that read it must not share one default for that case.
  `getRoomParticipantSummary` only reports a count, so it defaults unclear
  permission to listener (`canPublish === true` ⇒ speaker, else listener) —
  a brief undercount self-corrects on the next sweep. `setAudienceSubscriptions`
  *mutates* the participant (it force-sets `canPublish: false` on anyone it
  doesn't skip), so it keeps the opposite, more conservative default
  (`canPublish !== false` ⇒ skip/leave alone): defaulting unclear permission
  to listener there risks audibly muting a host or co-host still mid-connect,
  which is worse than the display bug it would have avoided (issue #3).
  Check any new reader of `permission.canPublish` against which failure mode
  it can cause before picking a default.
- `getRoomParticipantSummary`'s documented undercount was only ever safe
  because its one caller at the time, the metrics sweep, self-corrects on
  the next pass. `src/app/api/livekit/webhook/route.ts`'s auto-end-show path
  (issue #21) is a caller that cannot tolerate that: acting on a false
  zero-speakers reading ends the show, deletes the host's live bsky status,
  and stops recording for a host who never left. It confirms over several
  rechecks (`SPEAKER_RECHECK_CONFIRMATIONS`, `SPEAKER_RECHECK_INTERVAL_MS`
  apart, issue #272) in the background and only acts if every reading agrees
  the stage stayed empty. Any new caller of this function must decide for
  itself whether a brief undercount is tolerable, not assume the sweep's
  tolerance carries over.
- `getRoomListenerIdentities` (issue #480's weekly listen limit) feeds a
  third failure mode neither of the above covers: its one caller
  (`removeListenLimitedListeners`) calls LiveKit's `removeParticipant` on
  every identity it returns, so defaulting unclear permission to listener
  (like `getRoomParticipantSummary`) would risk forcibly disconnecting a
  host or co-host from their own room over unsynced permission, not just
  under- or over-counting one. A destructive action needs
  `setAudienceSubscriptions`'s conservative default, not the display
  helpers': it only includes a participant whose `permission.canPublish` is
  explicitly `false`, leaving an unclear one out of the sweep rather than
  risk removing it (self-correcting on the next 5-minute pass, same as a
  mute mid-connect would). Any future reader that acts destructively on
  what it reads needs this same direction of caution, not the display
  helpers' tolerance for an undercount.

## src/app/api/livekit/webhook/route.ts (participant_left ordering)

- `getRoomParticipantSummary` (`listParticipants`) called synchronously
  inside a `participant_left` handler does not race the departure it is
  reacting to: verified against a real LiveKit dev server (not the mocked
  unit tests) that `listParticipants` excludes a participant within one
  poll interval (~25ms) of that participant's own `disconnect()` resolving
  client-side — before any webhook notification about the departure could
  plausibly be dispatched, since a webhook is a side effect of the same
  internal state change. An ungraceful disconnect (network drop, no clean
  close) is detected by the server's own heartbeat timeout first, which
  delays the webhook and the room's participant list by the same amount —
  so this ordering holds for both disconnect paths, not just a clean leave.
  Any future code reacting to a `*_left`/`*_disconnected` webhook with an
  immediate room-state query can rely on this; it does not need to
  re-verify it.
- The auto-end-show confirmation (issue #272) runs in the background for up
  to `SPEAKER_RECHECK_CONFIRMATIONS * SPEAKER_RECHECK_INTERVAL_MS` (~10s)
  before calling `endLiveShow`. `roomNameForSpace(space.id)` is derived from
  the stable space id, not from any particular show, so a host can end this
  show and start a new one on the same space inside that window; the new
  show briefly reading zero speakers (host joined but not yet synced
  `canPublish`) would otherwise let a stale confirmation end a show it never
  observed. The fix is to capture the currently-open `ShowSession` id
  (`getOpenSession`, `src/lib/metrics.ts`) before waiting, and re-check it is
  still the same session right before acting — `space.isLive` alone is not
  enough, since a new show also has `isLive: true`. Any future change that
  widens this (or any other) confirmation window on a space-keyed resource
  must re-derive its target's identity at the end of the wait, not just
  reuse what it resolved at the start.
- The departed-speaker seat release (issue #549) is this same rule applied a
  second time: round 1 of that change deleted the leaver's `StageSpeaker` row
  unconditionally right after `roomStaysEmpty` confirmed, before any
  staleness re-check, so a host who ended the show and re-invited the same
  identity onto a fresh show inside the ~10s window would have had the new,
  legitimate seat deleted out from under them. Fixed by moving the delete
  behind the same still-open-session re-check the auto-end-show decision
  above already does. Any seat-mutating action added to this background task
  must stay behind that same end-of-wait re-derivation, not run as soon as
  `roomStaysEmpty` resolves.

## src/app/api/livekit/webhook/route.ts (participant_joined revoke guard needs one atomic read)

- The revoke guard's "did the host just unmute this seat" check must read a
  seat's presence and its `muted` flag in a single query (`speakerSeatMuted`,
  `src/lib/stage.ts`), not as two separate reads. `isSpeakerMuted` returns
  `false` for a seat with no row, so a seat deleted between a presence read
  and a separate mute read comes back "present, then not muted" — a phantom
  unmute — and the revoke that should have fired for the deleted seat is
  skipped instead (issue #890). This applies to both re-reads in the
  `participant_joined` handler — the pre-grant guard and the post-grant
  re-check after a restore grant: a seat deleted between a split presence
  and mute read in either one reads as "present, then not muted" and its
  revoke is skipped. Any change that splits either re-read back into an
  `isSpeaker` + `isSpeakerMuted` pair reopens that race.

## src/lib/spaces.ts (findDefaultHostedSpace)

- `findDefaultHostedSpace` identifies a host's "default" show by matching
  `Space.title` against the exact string `defaultShowTitle` would render
  today, not by any marker on the row itself. Issue #23 changed that
  rendered shape from handle-only (`"@alice's show"`) to display-name-first
  (`"The Alice show"`) and had to add a second `title: { in: [...] }` branch
  matching the old shape too, or every host with an existing default-titled
  show would have silently lost it to a duplicate on their next "Start a
  show". That branch only covers the one known prior shape: a host whose
  Bluesky display name changes between sessions can still stop matching
  their own default show, since `displayName` is captured at login
  (`src/app/api/auth/bluesky/callback/route.ts`) and the title text isn't
  re-synced after. Filed as issue #33 to replace text-matching with a
  dedicated marker on `Space`; any further change to `defaultShowTitle`'s
  shape needs the same "match the old shape too" treatment until that lands.

## src/lib/spaces.ts (expireStaleSpaces hard-TTL retry scope)

- Issue #327's fix retries only the hard-TTL `updateMany` on a transient D1
  "internal error", because that's the query the one observed incident
  actually hit. The incident's own evidence was that *every* query opening
  that cron tick — the hostless-placeholder `findMany`/`updateMany` loop
  above it, and the occupancy pass's `findMany`/`update` calls below it —
  stalled together; an uncaught throw from any of those still aborts the
  whole sweep exactly as this one did, just from a different line. If the
  same transient error is ever observed on a different query in this
  function, treat it as this bug recurring on a new query, not a fresh one
  to re-diagnose, and extend the retry rather than special-case it again.

## src/lib/session.ts (getCurrentUser)

- `getCurrentUser` is the single enforcement point for a platform ban
  (`src/lib/admin.ts`): it reads the session cookie's DID, then checks the
  `User` row's `bannedAt` itself, so every caller gets `null` for a banned
  account without re-checking. That guarantee only holds for code that
  actually calls `getCurrentUser` — `src/app/api/me/route.ts` read
  `getSession()` directly and skipped it, so a banned user's still-valid
  cookie kept `/api/me` answering 200 until issue #10's review caught it.
  When adding a check inside `getCurrentUser`, grep every `getSession()`
  caller, not just the ones that already call `getCurrentUser` — a route
  can hold a valid session and still bypass it.

## src/components (split buttons)

No current caller (`StartShowMenu`, the last one, was removed by issue #292);
keep this note for the next component that stacks two bordered buttons edge
to edge.

- `Button`'s bordered variants (`primary`, `secondary`, `accent`, `danger`)
  each render a complete 1.5px outline on all four sides; two of them placed
  edge to edge (a main action plus a chevron) stack their touching borders
  into a ~3px seam instead of the brand's single
  1.5px/2px outline, and an explicit `border-l` on the second button doubles
  down on it rather than fixing it. Collapse the seam with `-ml-px` on the
  second button (standard adjoining-button trick: it overlaps the shared
  edge by one pixel, leaving one line) instead of adding a border class, and
  check it against every variant a caller can pass — `ghost` has no border
  at all, so an explicit added border there is also the odd one out, visible
  on one button and not its neighbour.

## src/lib/host-follows.ts, src/lib/show-follows.ts and src/lib/push.ts (host-follow / show-follow due/push race)

- `pushHostFollowersOnAir` and `takeDueHostFollows` both do a read-then-write
  over the same `HostFollow.notifiedAt` rows (query where `notifiedAt: null`,
  then mark the ones it handled), so a `GET /api/me/reminders?due=1` poll
  landing between the push path's query and its own `updateMany` can claim
  and return the same due item the push path is about to deliver —
  double-notifying a follower who has the site open (toast + push) on that
  go-live. `src/lib/reminders.ts`/`pushRemindersOnAir` has the identical
  shape for `ShowReminder`, but there it only matters once per reminder's
  lifetime since `notifiedAt` is never reset; `resetHostFollowNotifications`
  reopens this window on every single go-live (issue #19's review, round 1).
  Wrapping the read+mark in `prisma.$transaction` would not close this
  window: D1 has no real transactions (see the note at the top of
  `prisma/schema.prisma` — `$transaction` calls run statement by statement).
  Closing it for real needs a single atomic claim (e.g. a parameterized
  `UPDATE ... RETURNING`) shared by both call sites; until that lands, don't
  assume the push and poll paths for `HostFollow` are mutually exclusive.
  `pushShowFollowersOnAir`/`takeDueShowFollows` (`src/lib/show-follows.ts`,
  added for `ShowFollow` in issue #36) repeat this exact shape on a third
  table, `resetShowFollowNotifications` included — the eventual atomic-claim
  fix needs to cover `ShowFollow` too, not just `HostFollow`.
- `takeDueHostFollows` (src/lib/host-follows.ts) picks one live space per
  followed host with no ordering when a host is live on two spaces at once,
  and marks the `HostFollow` row notified regardless — so the follower never
  hears about the second room until the host's next go-live resets things.
  Space selection is now ordered (`createdAt` ascending) so which one wins
  is at least deterministic; the second-room gap itself is still open if a
  multi-show host going live twice at once turns out to be reachable.
- `acceptStageInvite` (src/lib/stage.ts) is a second call site into the same
  `pushHostFollowersOnAir` read-then-write race described above, for a guest
  accepting a stage invite while the show is already live (`space.isLive`
  gates it — not during the pre-show hold), going on-air as a speaker, not
  only on a host's own go-live. The same `GET /api/me/reminders?due=1` poll
  can land between `markSpeaker` and the push path's
  `resetHostFollowNotifications`/query/`updateMany` cycle and double-notify
  the guest's own follower. Any future caller of `pushHostFollowersOnAir`
  (host-live or guest-accepted-to-stage) shares this window — don't assume
  the push and poll paths for `HostFollow` are mutually exclusive from
  either call site. History: issue #55 moved this call into `inviteToStage`
  (immediate promotion, no accept step); issue #238 moved it back to
  `acceptStageInvite` once the accept/decline step was restored for human
  guests (`inviteToStage` itself no longer calls it — it only records a
  pending invite). Whichever function grants the stage, it inherits this
  race.
- `takeDueHostFollows` and `takeDueShowFollows` used to read the due set and
  mark it notified in one `findMany`/`updateMany` pair each; fixing the D1
  98-bind-parameter limit (issue #325, #326) split the marking step into one
  `updateMany` per `BIND_CHUNK_SIZE`-sized batch (`src/lib/bind-limit.ts`),
  so there can now be several round trips between the due set being read and
  the last batch committing. That widens the exact read-then-write window
  described above rather than shrinking it: check any future fix for that
  race (the atomic-claim `UPDATE ... RETURNING` mentioned above) against the
  batched marking loop too, not just the single-statement version this note
  was written against.
- The same fix (issue #334) chunked `pushHostFollowersOnAir`,
  `pushRemindersOnAir` and `pushShowFollowersOnAir`'s own notified-marking
  `updateMany` calls in `src/lib/push.ts`, for the identical reason: a
  popular host's or show's accepted-delivery fan-out can itself cross the
  bind limit. Unlike the `takeDue*` loops, a batch here that fails to mark
  is logged and skipped rather than retried or surfaced — the push already
  went out, so the only cost is that follower being notified again next
  go-live, not a lost notification — but it still means more round trips
  between the push path's query and its last batch committing, widening the
  same window further on the push side.
- A batch's catch block, anywhere one of these `in:`-filtered `updateMany`
  calls can throw, must follow `src/lib/db.ts`'s error-redaction rule —
  log the caught error's `name`/`code`, never its `message` — the same rule
  `src/app/api/me/reminders/route.ts`'s "late-rejection logging" note above
  already tracks. A Prisma validation error's `.message` embeds the full
  call arguments, so logging it here would put that batch's follower DIDs
  straight into the warn log; issue #334's first draft of the three
  `push.ts` catch blocks above made this exact mistake at all three call
  sites before review caught it.
- The bind limit isn't only a `updateMany`/`in:` problem: `setShowInvites`
  (`src/lib/audience.ts`, issue #331) writes a host's invite allowlist with
  one `createMany`, 3 bound params per row (`spaceId`, `did`, `handle`), so
  anything past `MAX_SHOW_INVITES` / 3 ≈ 33 rows in one list would have
  crossed the same 98-param ceiling this section already tracks for three
  other files — caught and chunked (via `chunk()`, batch size `BIND_CHUNK_SIZE
  / 3` to leave room for the 3-params-per-row shape) before it ever shipped,
  since `MAX_SHOW_INVITES` is 500. Grep for every new multi-row
  `create`/`createMany`/`update` against an array, not just an `in:`-filtered
  `updateMany`, before assuming a new write is under the bind limit — the
  failure mode is the same D1_ERROR either way, just from a different shape
  of statement.
- Issue #712 checked this convention against a real Prisma 6.19.3 +
  `@prisma/adapter-d1` client (`engineType = "client"`): its query compiler
  now auto-chunks `createMany` and `findMany({ in: })` under the bind limit
  on its own, but **not** `updateMany({ in: })`, which still throws `P2029`
  past 98 binds. Don't propose dropping the `updateMany` chunking above on
  the strength of that finding — it's still the only thing standing between
  this code and #325/#326/#334. The plain fan-out `createMany`/`findMany
  in:` chunking elsewhere (`audience.ts`'s `setShowInvites`, plus
  `host-follows.ts`'s own `findMany` calls, `users.ts`, `plans.ts`) is now
  belt-and-suspenders and was kept, not removed, as the decision in
  `src/lib/bind-limit.ts`'s own comment explains — a future review proposing
  to delete it as dead weight should read that comment and issue #712 first.

## src/lib/push-queue.ts (queue fan-out due-logic must stay in sync with the in-app poll and the go-live reset)

- The queue-based fan-out (issue #972) replaced the inline push. Its due-test
  for `host_follows`/`show_follows` (`loadDueRecipients`) is
  `notifiedAt IS NULL OR notifiedAt < eventTime` — deliberately BROADER than
  the in-app poll's `notifiedAt IS NULL` (`takeDueHostFollows` /
  `takeDueShowFollows`, `src/lib/host-follows.ts` / `show-follows.ts`). The
  two only agree because the go-live route
  (`src/app/api/spaces/[id]/live/route.ts`) re-runs
  `resetHostFollowNotifications` / `resetShowFollowNotifications` *before* it
  enqueues: the reset sets `notifiedAt` back to NULL, so both the poll
  (`IS NULL`) and the queue (`IS NULL OR < eventTime`) see the same due set.
  That reset is gated by the SAME audience condition as `planFanouts`
  (public, or a followers/following mode) — a restricted show must not
  re-arm a banner its followers were never promised. If you change the reset's
  gate, the queue's due-test, or the poll's due-test, re-check all three
  together: drop the reset and repeat followers silently lose the in-app
  banner (the poll only ever sees `IS NULL`, and a repeat follower's
  `notifiedAt` is no longer NULL); widen the queue's due-test without the
  reset and it re-notifies people the poll considers already handled.

## src/lib/atproto-runtime.ts (resolveDidMigrationTarget)

- `resolveDidMigrationTarget` looks for a `did:`-prefixed entry in a PLC
  operation's `alsoKnownAs` array as proof a retired DID migrated to a new
  one. The real did:plc method has no such field: `alsoKnownAs` only ever
  holds `at://<handle>` URIs in practice (this file's own
  `handleFromDidDocument`, a few lines above, reads the same field that way),
  and no PLC operation type records "this identity continues as a different
  DID" — did:plc has no redirect/successor concept today. Against the real
  `plc.directory`, this function will never return non-null, so
  `findMigratedHostDid` (src/lib/users.ts) can never fire in production; it
  was built this way anyway; the only alternative weaker signal
  (handle-matching plus the old DID failing to resolve, tried first) is a
  forgeable host-takeover vector — see the issue #41 security review — and
  the owner chose shipping an inert-but-safe check over a working-but-forgeable
  one. If atproto ever adds a real cross-DID continuity mechanism, this is
  the function to update; until then, don't read a green test suite here as
  proof the feature does anything against the live PLC directory — the test
  fixtures invent a log shape the real service doesn't produce.

## src/components/RoomSidebar.tsx (host editing gated on isLive)

- A new `isHost && !isLive` gate on a web editing control (issue #53 hid
  `ShowDetailsForm` once the show goes live, following the `MusicCard`
  (then `PreShowMusic`) precedent in `SpaceRoom.tsx`) has no Android/iOS
  counterpart unless someone adds one: `ShowScreen.kt`'s and
  `ShowView.swift`'s `Edit` buttons gate on `isHost` alone, with no on-air
  check, since "show details" is a shared flow (`mobile-apps` skill) that
  predates this gate. Check both apps' gating whenever a host-only editing
  control on web picks up a new `!isLive`/on-air condition; filed as issue
  #56 for this one.
- Issue #676 went further: title, topics and who-can-join are now fixed at
  creation, so `RoomSidebar` never renders `ShowDetailsForm`/`ShowAudienceForm`
  at all any more (not just hidden once live) — `isLive` no longer gates
  anything here. `ShowScreen.kt`'s and `ShowView.swift`'s `Edit` affordances
  still let the host change these after creation; filed as issue #698 to
  bring the apps in line. Check both apps whenever this file's rendering
  condition for a host-only editing control changes again.

## src/components/MusicCard.tsx (host editing, on stage vs. audience while live)

- Issue #111 deliberately reversed the precedent this note used to
  describe: `MusicCard`'s host-only menu was gated `isHost && !isLive`
  (passed into its `isHost` prop from `SpaceRoom.tsx`) from issue #69 until
  #111, which opens it on air too so the host can pull music off stage
  while live. `SpaceRoom.tsx` now passes `isHost` unconditionally and an
  `isLive` prop (copy only, not gating). Before touching this call site,
  understand `musicOnStage` (schema field, `UpdateSpaceInput`,
  `PublicSpace`): it is a second, independent flag from `musicMood` —
  `musicMood` is which mood is chosen, `musicOnStage` is whether it is
  currently rendered on stage or has been removed to the audience/listening
  list while live. `showMusicCard`/`musicInAudience` in `SpaceRoom.tsx`'s
  `Inner` derive the tile's placement from both; `musicOnStage` is ignored
  off air (the tile is always on stage there once a mood is set, same as
  before #111).
- The stage tile's "Remove from stage" button always calls `onMoodChange`
  with `null` (unchanged in `MusicCard.tsx` itself). `SpaceRoom.tsx`'s
  `handleMusicMoodChange` wrapper is what gives that `null` a different
  meaning depending on `isLive`: off air it still clears `musicMood`
  outright (as issue #69 built it); on air it calls
  `onMusicOnStageChange(false)` instead, keeping `musicMood` so an "Invite"
  from the audience list (`AudienceRows`'s `musicGuest` prop,
  `AudienceBubbles`'s `musicGuest` prop) can restore the exact same mood
  automatically via `onMusicOnStageChange(true)`, with no picker. Any
  change to that wrapper that lets a live "remove" fall through to
  `onMusicMoodChange(null)` would silently lose the mood instead of parking
  it in the audience — check it is still intercepted whenever `isLive &&
  musicOnStage`.
- Android's `ShowScreen` and iOS's `ShowView.swift`
  (`canPick: model.isHostOfShow && !connected.onAir`) still gate their own
  music picker off-air only, and neither has the `musicOnStage` field or an
  audience-list placement for removed-while-live music: issue #111 only
  shipped on web. Filed as issue #119 for Android/iOS parity — check it
  before assuming this flow behaves the same on every platform.
- The two actions this issue added are asymmetric in how a failure reaches
  the host, and should stay in step: "Remove from stage" runs through
  `MusicCard`'s own `pick()`, which awaits `onMoodChange` and shows a failed
  save inline in the menu (`music-error`). "Invite" from the audience list
  (`SpaceRoom.tsx`'s `inviteMusicToStage`) has no such surface — the
  audience row is not inside `MusicCard` — so it only logs a failure to the
  console instead. If a later change gives the audience list its own error
  UI, move `inviteMusicToStage`'s handling there instead of leaving it
  console-only.

## src/components/AudienceRows.tsx (invite chip touch target)

- `MusicRow`'s "Invite" button (issue #111) is a second hand-rolled copy of
  `Row`'s own Invite chip (`rounded-full bg-[var(--color-accent)] px-3
  py-1 text-xs…`), which is itself under the 44px touch-target minimum
  (`DESIGN.md`: "at least 44px tall and wide … on every tappable thing,
  including chips and icon buttons"). `MusicRow`'s copy was fixed to add
  `min-h-touch min-w-touch` when review caught it; `Row`'s original was left
  as is, same as the `AddToCalendar.tsx` precedent above. Check both before
  a third Invite-chip copy appears — route all of them through
  `<Button size="sm">` rather than hand-rolling a fourth one.

## src/components/MusicCard.tsx (CC BY attribution visibility)

- The file's own header comment promises "Attribution is shown wherever a
  track plays." Issue #110 moved the full copyright/attribution string and
  licence link out of the always-visible `music-track` line and into the
  host-only mood-picker popup (`canPick = isHost && onMoodChange`), which
  would have left every non-host listener — the actual audience hearing a
  CC BY 4.0 track — with no attribution at all, since the popup only a host
  can ever open. Caught in round 1 of #110's review. Fixed by keeping a
  compact, always-visible licence link in `music-track` (everyone sees
  title+artist via the guest name, plus licence type+link) while the fuller
  `attribution()` string (title, full artist-with-site, licence) is
  additional detail in the host popup, not the only place attribution
  appears. Any future change to this file's attribution display must keep
  at least title, artist and licence visible to every viewer, not just the
  host.

## android/.../ui/ShowScreen.kt + ios/Rabble/Views/ShowView.swift (licence text missing from the music tile)

- The web rule above — every viewer sees at least title, artist and licence
  on the music tile, not just the host — was never carried to the apps.
  `MusicTrack` on both platforms already has `license`/`attribution`
  getters, but neither `MusicTile` composable/view renders them anywhere:
  not on the tile, not in the host's mood menu. Issue #114 (mood icon +
  guest name parity) added title+artist to both tiles without adding the
  licence, since that was outside its scope; caught in its review. Filed as
  #116 rather than fixed there. A future change to either app's music tile
  should close this gap, not just preserve it.

## src/components/ShowDetailsForm.tsx (unmount while dirty)

- `ShowDetailsForm` keeps its draft (title/description/tags) as local state
  with an explicit Save button (`dirty` check, `ShowDetailsForm.tsx`); it is
  not a controlled, always-synced field. Issue #53 made `RoomSidebar` unmount
  it the moment `isLive` flips true (driven by the independent "On air"
  toggle), which would have silently discarded an in-progress, unsaved edit
  on unmount with no warning. Fixed by flushing a dirty draft in the
  unmount-cleanup effect (`keepalive: true` PATCH, via a ref so the flush
  reads the latest values without re-running on every keystroke). Any future
  code that can unmount this form from outside the user's own save action
  (another new on-air-style gate, a route change) needs to go through this
  flush path too, not add a second ad hoc save-before-unmount.
- That flush effect has to tell "unmounted mid-edit" apart from "unmounted
  because its own save just succeeded": `RoomSidebar` keys `ShowDetailsForm`
  on `title|description|tags`, so a successful save changes the key and
  remounts a fresh instance — and the old instance's `dirty` (computed
  against its own frozen-at-mount `initialTitle` etc.) is still true at that
  point, since nothing ever resets its local state back to the saved values.
  Without the `justSavedRef` guard set at the end of a successful `onSubmit`,
  every normal explicit Save would fire a second, redundant PATCH (and a
  second `onSaved` call) from the remount it causes — caught in round 2 of
  issue #53's review because the standalone component test never triggers
  that key-driven remount. Any other "skip the flush" condition added here
  needs to be checked against this same key-remount path, not just the
  going-live path the issue was about.
- `justSavedRef` is a one-way latch (set `true` on a successful save, never
  reset) and is only safe because the one production caller, `RoomSidebar`,
  is guaranteed to remount a fresh `ShowDetailsForm` (a fresh, `false` ref)
  right after every successful save — `onSaved` feeds back into the
  `title|description|tags` key. Any future caller of `ShowDetailsForm` that
  wires `onSaved` to something that does *not* change that key (or renders
  it without `onSaved` at all) would let the same instance survive its own
  save with `justSavedRef` stuck at `true`, silently disabling the
  flush-on-unmount protection above for every edit made after that point.
  A new caller must either preserve the remount-on-save contract or make
  this guard reset itself (e.g. clear `justSavedRef.current` when the
  `title`/`description`/`tags` props actually change).

## src/app/hosts/page.tsx and src/app/page.tsx (blocked-host filter buffer)

- `getTopHosts`'s `blockedDids` option filters before ranking, but neither
  call site (issue #70) uses it that way: each passes only `excludeDid` and
  fetches `HOSTS_LIMIT`/`HOME_HOSTS_LIMIT` + `BLOCK_FILTER_BUFFER` (10) extra
  candidates, then filters `blockedDids` out of that fixed window afterward —
  so `getTopHosts`'s DB query and `getBlockedDids`'s OAuth-backed Bluesky call
  can run concurrently instead of the latter serializing ahead of the former.
  A viewer who has blocked more than `BLOCK_FILTER_BUFFER` of the current top
  `HOSTS_LIMIT + BLOCK_FILTER_BUFFER` hosts gets fewer than the intended count
  rather than a backfilled page/strip from further down the ranking — accepted
  as unlikely given realistic block-list sizes, not fixed. Raising either
  limit, or anything that could make a viewer's blocked-host overlap with the
  top ranks larger, should re-check whether the buffer is still big enough, or
  switch to passing `blockedDids` into `getTopHosts` directly (pre-ranking,
  always correct) and accept the serialization cost that brings back.

## src/app/station/[tag]/page.tsx (decoding the `tag` param)

- `decodeURIComponent` throws a `URIError` on a malformed percent sequence
  (e.g. a bare `%`) instead of returning an invalid string, so `isValidTag`
  never gets a chance to reject it — a crawler or link-preview bot hitting a
  stray-`%` station link would 500 the page and crash `generateMetadata`
  too. Issue #78 added `generateMetadata` and both it and the page body now
  decode through the shared `decodeTagParam` helper in this file, which
  catches that and treats an unparseable tag as just another invalid one.
  Any further decoding of this param (or a similar route param elsewhere)
  needs the same guard; `decodeURIComponent` is never safe to call directly
  on a value that came from the URL.

## src/app/podcast/[handle]/feed.xml/route.ts and src/app/podcast/[handle]/show/[id]/feed.xml/route.ts (decoding the `handle`/`id` param)

- Same `decodeURIComponent` guard as the `station/[tag]` note above (issue
  #267): each file now has its own private `safeDecode`, byte-for-byte
  identical between the two, even though both already import the shared
  `src/lib/podcast-feed.ts`. That's deliberate for now — issue #267's triage
  found the same helper mid-review in the still-open `following/[token]`
  feed route (issue #269), so lifting it into `podcast-feed.ts` was left
  for whichever of the two merges second, to avoid a conflict over code
  neither PR owns yet. Once a third copy exists (or #269 merges), move the
  one helper into `podcast-feed.ts` and have all three decode through it
  instead of adding a fourth copy.

## src/components/AddToCalendar.tsx (trigger touch target)

- The "Add to calendar" trigger button had no `min-h-touch`/`min-w-touch`,
  under the design system's 44px touch-target requirement (`DESIGN.md`:
  "at least 44px tall and wide … on every tappable thing, including chips
  and icon buttons"). It went unnoticed while the component only rendered
  inside `HostCard.tsx`'s dense `/hosts` ranked-host list; issue #72 added a
  second call site on the show's own page (`SpacePageClient.tsx`), the
  primary per-show surface, which is what caught it. Check this component's
  interactive elements against `min-h-touch`/`min-w-touch` again before
  adding a third call site — the dropdown menu's own items
  (`calendar-google`, `calendar-ics`) have the same gap and were left as is
  this time since no new surface put them in front of more users.

## src/components/ui/PageLayout.tsx and src/components/Footer.tsx (sticky-footer composition)

- `Footer` has no `mt-auto` to pin itself and needs none: it only pins to
  the bottom of a short page because its page wraps `SiteHeader`,
  `PageLayout` and `Footer` in a `<div className="flex min-h-screen
  flex-col">` instead of a bare `<>` fragment, and `PageLayout`'s `<main>`
  is `flex-1` (not `min-h-screen`) so it fills exactly the remaining space
  in that column rather than forcing its own 100vh. Issue #95's first
  version skipped the wrapper and kept `main` at `min-h-screen`: with no
  flex ancestor, `mt-auto` resolved to nothing, and `main`'s own
  `min-h-screen` meant every short page (an empty state, a not-found
  branch) pushed the footer a full extra viewport below the fold — caught
  in round 1 of its review, independently, by both the general and the
  design-system reviewer. `PageLayout`'s `flex-1` is a no-op outside such a
  wrapper (today's six other callers — `me`, `admin`, `admin/reports`,
  `admin/feedback`, `stations/new`, `downloads` — none of which use
  `Footer`), so
  adding `Footer` to a page that doesn't compose this wrapper reintroduces
  the bug silently rather than visibly breaking; check for the wrapper, not
  just for the import, whenever a page gains a `Footer`.

## Bottom-fixed UI (PersistentShowBar, ReminderToasts)

- `ActiveRoomProvider` exposes a single `barVisible` flag (session connected,
  not on the session's own `/show/[id]` page) that both `PersistentShowBar`
  and `ReminderToasts` read, and that also drives the bottom padding
  reserved around `children` in `ActiveRoomProvider`. Any new fixed-bottom
  UI must read `barVisible` too — either to reposition itself above the bar
  (as `ReminderToasts` does) or to stay out from under it — rather than
  assuming it has the bottom of the viewport to itself.

## .github/workflows/deploy.yml (ios-tests needs a real LiveKit)

- The `ios-tests` job's own comment used to claim "not a real LiveKit: the
  join route only signs a token, it never has to reach LIVEKIT_URL" — false:
  `POST /api/spaces/[id]/join` calls `createRoom()` (`src/lib/livekit.ts`)
  before it mints anything, which reaches `LIVEKIT_URL` over HTTP and 503s
  if nothing is listening, and the app's own `lkRoom.connect()`
  (`ShowModel.swift`) then opens a real WebSocket to it. Nothing in this job
  ever started a LiveKit server, on the GitHub-hosted `macos-latest` path the
  job runs by default (confirmed from a real failing run's own
  `/api/health` log line: `"checks":{"db":true,"livekit":false}}`) — the
  job's `/api/health` retry loop only checks for HTTP 200, which `degraded`
  (one dependency down) still returns, so it never caught this. `RabbleUITests`
  and `ShowRoomUITests` happened to pass anyway because both only assert
  things with a non-LiveKit fallback (`ShowView.swift`'s `onAir = connected?.onAir
  ?? show.isLive`, `listening = room?.listening ?? show.listenerCount`);
  `LeaveConfirmationUITests` genuinely cannot pass without one, since the
  "Leave the show" button only renders inside `ReactionBar` once
  `model.room.connected` is set, which requires a real connection to
  succeed (issue #148). Fixed by adding a `livekit-server --dev` step (the
  job's existing `LIVEKIT_API_KEY=devkey`/`LIVEKIT_API_SECRET=secret` already
  matched `--dev`'s built-in keypair) before the dev server starts. Any
  future change to this job that asserts something gated on a real
  `connected` room needs this step to still run before it; don't trust a
  green `RabbleUITests`/`ShowRoomUITests` run alone as proof LiveKit is
  reachable here.
- The "Warm the home, show, and join routes" step (issue #212) calls
  `POST /api/spaces/demo_space_1/join` with plain `curl`, which only mints a
  token and never actually connects — safe today only because
  `recordJoin()` (`src/lib/metrics.ts`) no-ops when `getOpenSession` finds
  no open `ShowSession`, and `scripts/seed-demo.mjs` never opens one for any
  demo space. If a future change makes this job open a `ShowSession` for
  `demo_space_1` (e.g. to exercise go-live metrics), this warm-up call would
  start silently inflating `peakListeners`/`ShowParticipation` before the
  real suite runs. Check that invariant still holds before seeding an open
  session here.

## ios/RabbleUITests/LeaveConfirmationUITests.swift (setUp warmup)

- There are three independent, layered warm-ups for the same cold-start
  problem (#212, #432), and they are not redundant with each other. The
  CI-level "Warm the home, show, and join routes" `curl` step above pays for
  Next.js's first route compile and `createRoom()`'s first server-side call
  into LiveKit — it never opens a real client connection.
  `ios/scripts/run-ui-tests.sh`'s warm launch pays the app's own first process
  start after an install (dyld closures for the LiveKit and Firebase images,
  container setup, the SwiftUI first frame), which is the window #432's
  "Timed out while requesting launch progress" runs out inside; it launches
  plain, deliberately without `-showId`/`-autoJoin`, so it never joins
  `demo_space_1` ahead of the suite, and it terminates the app before XCTest
  starts. This file's `setUp()` pays the third, a real LiveKit room connection
  from a client, by retrying a launch-and-wait pass (untimed and unasserted)
  up to 3 times until it actually observes the reaction bar — a single 30s
  wait was not reliably long enough on a cold GitHub-hosted runner (a failing
  run's xcresult showed the app launch alone taking ~57s). Dropping any one of
  the three because "the others already warm things up" silently reopens #212
  or #432.
- Every launch in this file goes through `launchRoom()`, which terminates
  first and polls `app.state` until the process is really gone, and
  `tearDown()` leaves nothing running for the suites that follow. XCTest is
  not known to bring the app down between suites, so `RabbleUITests` and
  `ShowRoomUITests` would otherwise launch on top of this class's still-up
  app — the condition that makes a launch never report its progress. Check
  that any new launch here goes through the helper rather than calling
  `app.launch()` directly; that is what the diff hides.

## .github/workflows/deploy.yml (ios job: generic-destination archive diagnostics)

- The `xcrun simctl delete unavailable` step this section used to describe
  (added for issue #316) was removed in #336: the triage on that issue found
  it logged zero nil-architecture devices on the runs it was credited with
  fixing, and the archive failed identically with or without it, so the
  nil-architecture device set was never the cause. The real archive failure
  is still open — `ios/scripts/testflight.sh`'s `xcodebuild archive` was
  piping through a lossy `grep` and swallowing its exit status with
  `|| true`, so no run ever logged the actual `error:` line. #336 fixed the
  diagnostics (a `-resultBundlePath` and the real exit code, plus the
  `.xcresult` uploaded as an artifact like `ios-tests` already does) without
  touching the archive step itself; whoever reads the next failing
  `ios/**` deploy's uploaded `.xcresult` is the one who finds the actual
  cause.

## .github/workflows/deploy.yml and scripts/deploy-changes.mjs ("What changed"'s last-successful-run baseline)

- Issue #349's fix resolves the diff base for change detection to the last
  run of this workflow that actually succeeded (`lastSuccessfulSha`,
  `scripts/deploy-changes.mjs`), instead of just the push's own parent, so a
  run a concurrency group cancels before it deploys can't have its changes
  silently skipped by the run that supersedes it. That query has to stay
  narrowed to `event=push` and `branch=<the pushing ref>`, and the returned
  sha has to pass `isAncestor` (`git merge-base --is-ancestor`, not mere
  local existence — `fetch-depth: 0` pulls every branch's history): without
  the event filter, a `workflow_dispatch` run with partial inputs (e.g.
  `web=false`) can succeed overall and get treated as proof web is fully
  deployed at that commit, even though this run never actually diffed or
  deployed web — the identical silent-skip failure #349 reports, just
  reached through a dispatch run instead of a cancelled one (round 1 of
  #349's own review); without the branch filter and ancestry check, a
  successful dispatch run against an unrelated branch could become the
  baseline for main (round 1 of #349's own review, same finding class as
  the "deploy-vs-fix skip" notes above for `log-triage.mjs`/
  `latency-triage.mjs`). Any future change to this query needs all three
  guards kept together, not just the one the next bug happens to expose.

## ios/scripts/testflight.sh (zsh `pipestatus` after a `||` fallback)

- Don't read `$pipestatus` after a pipeline that ends `| grep ... || true`
  (or any `|| <fallback command>`): in zsh, running the fallback is itself a
  one-element pipeline, so it overwrites `$pipestatus` with its own exit
  code (`true` → 0) before the next line can read it — a failing
  `xcodebuild` silently reports success. Found while fixing #336, where this
  was exactly the bug the diagnostics fix was meant to remove, just moved
  into the fix itself. Bracket the pipeline in `set +e` / `set -e` instead
  and read `$pipestatus[1]` right after, with no `||` anywhere in between.

## ios/scripts/testflight.sh (GNU vs BSD `base64` flags)

- This script runs only on macOS, where `/usr/bin/base64` is the BSD build:
  it accepts `-D` to decode, not GNU coreutils' lower-case `-d`, and has no
  `-w`/line-wrap flag at all. Issue #346's CI-side certificate import first
  used `base64 -d`, which exits "invalid option -- d" on every real run
  under `set -euo pipefail`, aborting before the certificate is ever
  imported — caught in review before merge. `openssl base64 -d -A`/`openssl
  base64 -A` decode and encode identically on GNU and BSD and are already a
  dependency on this path (`openssl rand -hex` a few lines above); use
  those, not `base64`, for anything this script or its docs tell a human to
  run on a Mac.

## src/app/.well-known/security.txt/route.ts (EXPIRES staleness)

- `EXPIRES` is a hardcoded literal (RFC 9116 requires it), refreshed by
  hand "a year out" on each edit, per issue #160. Nothing enforces that: if
  this file goes untouched past the date, the route keeps serving an
  expired `Expires` field indefinitely with no test, lint or CI failure to
  notice. `tests/app/security-txt-route.test.ts`'s `has not yet expired`
  test only catches it once CI runs against a stale `EXPIRES` — i.e. after
  the date has already passed — not before. Whoever next edits this file
  for any reason should push `EXPIRES` another year out while they're in
  it; don't assume a green test suite means the contact information is
  still current.

## src/app/show/[id]/opengraph-image.tsx (next/og / satori rendering)

- This is the repo's first use of `next/og`'s `ImageResponse`: it renders a
  tree with satori, which has no CSS engine. Tailwind `className` strings
  and `var(--color-*)` custom properties are silently ignored, not an
  error — a component built for the DOM (`src/components/ui/Logo.tsx`'s
  `Monogram`, which sizes itself with `className` and defaults its wave
  colour to `var(--color-accent)`) can't be dropped in here as-is. Pull
  shared *data* instead (`src/lib/brand-mark.ts`'s path constants, used by
  both `Monogram` and this file) rather than duplicating literals a third
  time or assuming a ui/ component "just works" in a satori tree; check any
  future ui/ import here the same way.
- satori fetches a custom `fonts[]` entry and every `<img src>` itself
  during rendering, and throws on failure — there is no Next error
  boundary for a route handler like this, so an uncaught throw here is a
  bare 500 with no image at all, worse than a graceful branding-only
  fallback. Every fetch this file makes (the font, each avatar) must
  degrade to a fallback rather than propagate — but satori also throws if
  `fonts` is passed as an empty array ("No fonts are loaded"); a failed
  font fetch must omit the `fonts` option entirely, which falls back to
  next/og's own bundled default face, not pass `fonts: []`. This file
  pre-fetches each avatar itself and inlines it as a data URI specifically
  so satori never makes its own avatar fetch to fail mid-render.
- `host.avatarUrl` is the one place in the app a Bluesky profile field is
  fetched by the server rather than rendered by a browser (satori needs
  the bytes to rasterize the PNG). It's allowlisted here to `*.bsky.app` /
  `*.bsky.network` hosts as defense in depth, independent of the deployed
  Worker's `global_fetch_strictly_public` compatibility flag
  (`wrangler.jsonc`) that's the other thing standing between an
  attacker-chosen `avatarUrl` and an outbound fetch from the Worker. Check
  both are still true — the flag present, the allowlist intact — before
  changing how this file handles avatars.
- `cdn.bsky.app`'s image proxy defaults to serving WebP, which next/og's
  bundled resvg rasterizer cannot decode — not an error, a silently blank
  circle where the avatar should be, caught only by fetching a real
  `cdn.bsky.app` URL and looking at the rendered PNG (the demo seed's
  avatars are dicebear PNGs, so no unit test surfaced this). Bluesky's CDN
  honours an explicit encode via an `@<ext>` path suffix; `fetchableAvatarUrl()`
  rewrites the request to `@jpeg` for a `bsky.app` hostname before
  fetching, replacing any format suffix already on the stored URL. A raw
  `*.bsky.network` PDS blob host has no such proxy or suffix convention and
  is fetched as stored. Before trusting a next/og avatar/image render as
  correct, open the actual output PNG — a failed decode does not throw.

## android/.../ui/Common.kt (grouping a Compose icon+label as one accessibility element)

- `Modifier.semantics(mergeDescendants = true) { ... }` is not the Compose
  equivalent of SwiftUI's `.accessibilityElement(children: .ignore)`:
  `mergeDescendants` *merges* descendant nodes' own semantics (a child
  `Text`'s content) into the parent rather than discarding them, so an
  explicit `contentDescription` set alongside it can still get announced
  together with the child's own text (a double announcement under
  TalkBack). To fully replace descendant semantics with one explicit
  label, the way the iOS counterpart does, use
  `Modifier.clearAndSetSemantics { contentDescription = "..." }`
  (`androidx.compose.ui.semantics.clearAndSetSemantics`) instead. Hit when
  porting iOS's `Wordmark` (icon + text, one accessibility element) to
  Android's `Wordmark` in `Common.kt` for issue #157. `HostAvatarButton` had
  the same shape (the `Avatar` it wraps falls back to a `Text(initials)`
  child with no `avatarUrl`), caught and fixed the same way in issue #280's
  review.

## android/.../ui/ShowScreen.kt (accessibility pass: grep every `.clickable(` in a touched composable)

- When adding `role = Role.Button` to hand-rolled clickables in a Compose
  file, check every `.clickable(` call site in each touched composable
  individually (`grep -n '.clickable(' <file>`), not just the first or most
  visible one. Issue #280's audit fixed the `ReactionBar`'s `REACTIONS`
  emoji buttons but missed the hand-raise toggle and the Leave button sitting
  in the same function, both also hand-rolled `Box` + `.clickable`.
- A `.clickable(...)` merges its descendants' own semantics into the same
  node (`mergeDescendants = true` internally) — chaining a plain
  `.semantics { contentDescription = "..." }` after it does not replace a
  child `Text`'s own text, it accumulates alongside it, so TalkBack
  announces both (e.g. "React with 👍, 👍"). Use
  `.clearAndSetSemantics { contentDescription = "..." }` instead whenever a
  clickable's only descendant is a `Text`/emoji glyph that isn't itself the
  wanted label (same mechanism as the `Common.kt` Wordmark note above). A
  clickable whose only descendant is an `Icon(contentDescription = null)` or
  whose descendant text already *is* the wanted label (`StationChip`,
  `ShowCard`) has nothing to double up and doesn't need this.

## src/lib/admin.ts (getPlatformActivity week-bucket boundary)

- The 12-week series queries compute `week = floor((now - col) / 7days)` in
  SQL and only keep buckets 0..11 (`seriesFromBuckets`, `WEEKS_OF_SERIES`).
  Admitting rows with `col >= seriesStartIso` (the naive range) lets a row
  whose timestamp lands exactly on `seriesStartIso` compute `week = 12` —
  inside the WHERE clause but outside the array `seriesFromBuckets` ever
  reads, so it is silently dropped from the output instead of landing in the
  oldest bucket (issue #178's review, round 1). Fixed by admitting `col >
  seriesStartIso` (strictly exclusive) so every admitted row's week is
  provably in 0..11. Any future "N buckets of fixed width, bucketed in SQL,
  consumed as a dense 0..N-1 array in JS" query needs the same exclusive
  lower bound, or a clamp where the array is built — the WHERE clause and
  the array's index range must agree exactly, not just be "close enough".

## src/lib/admin.ts (listUsersForAdmin's search needle, LIKE-pattern limit)

- D1 throws `LIKE or GLOB pattern too complex` once `%<needle>%` passes
  ~50 **bytes**, not characters — a 48-character needle that is partly
  multibyte (a pasted CJK string, an emoji) can still be over 48 UTF-8
  bytes and hit the same limit a naive `.slice(0, 48)` (JS string length,
  UTF-16 code units) was meant to avoid. Cap by encoding to UTF-8 first
  (`truncateToUtf8Bytes`, `src/lib/admin.ts`) and never split a multi-byte
  character when truncating (issue #596's review, round 1).

## src/lib/security-headers.ts (THEME_SCRIPT_HASH)

- `THEME_SCRIPT_HASH` is a sha256 of the exact inline theme-bootstrap script
  string in `src/app/layout.tsx`, hand-computed and pasted in as a literal
  (issue #180's report-only CSP). Nothing ties the two together: an edit to
  that inline script in `layout.tsx` — even reformatting it — without
  recomputing and updating this hash makes `script-src` reject the app's
  only inline script on every single page view, burying the real signal the
  report-only rollout exists to collect under self-inflicted noise at
  `/api/csp-report`. `tests/lib/security-headers.test.ts` only asserts the
  policy contains *a* sha256 hash, not that it matches `layout.tsx`'s actual
  script, so a green suite doesn't catch the drift. Any future edit to that
  script must recompute the hash (`openssl dgst -sha256 -binary | openssl
  base64`, or the equivalent in Node) and update `THEME_SCRIPT_HASH` in the
  same change.

## src/app/api/spaces/[id]/live/route.ts (err.message leaks outside the error envelope)

- Issue #185 scrubbed `err.message` from every non-2xx `jsonError` call
  across `src/app/api`, but a leak with the identical shape survives in a
  *200* body here: `recordingError`, set from `startRecording`'s catch
  block, used to return `err.message` (or a fallback) verbatim in the
  success response alongside `ok: true`, carrying a LiveKit/Egress internal
  error string to the browser the same way the scrubbed 5xx bodies did —
  just outside the `jsonError` call a `grep` for that helper would find.
  Fixed to a fixed `'recording_failed'` code, matching the sibling
  `'recording_unavailable'` branch just above it; the real error still goes
  to `logger.error('recording.start.failed', ...)`. Caught in issue #185's
  security review. Any future pass removing a leaked-message pattern from
  this codebase should also check success-response fields set inside a
  catch block, not just the client-facing error envelopes.

## src/app/api/spaces/[id]/live/route.ts (pre-show listeners never backfilled into recordJoin)

- Issue #480's weekly listen limit went live with a gap a security audit
  caught: `recordJoin()` (`src/lib/metrics.ts`) no-ops when `getOpenSession`
  finds no open `ShowSession` (see also the deploy.yml note above, same
  mechanic), and a listener who joins during the pre-show hold — the join
  page itself offers this, before the audience's subscribe grant opens —
  hits exactly that no-op: no `ShowParticipation` row, no metering, and the
  `*/5` cron backstop sees zero usage for them. `action: 'start'` now calls
  `getRoomListenerIdentities(roomName)` right after `startShowSession` opens
  the session and backfills `recordJoin` for everyone it returns. Counting
  their listened time from `now` (go-live), not their original join time, is
  correct and not a shortcut: the pre-show hold keeps their subscribe grant
  off, so they hear nothing until this moment. Any future path that can add
  a participant to a room before a `ShowSession` is open (another kind of
  hold, a waiting room) needs the same backfill when the session opens, or
  it reopens this gap.

## src/app/api/spaces/[id]/live/route.ts (a sweep-blind recovery must log its own failure)

- Issue #576's audience-open race fix added a second re-check, after the
  audience-open loop returns, that undoes the open
  (`setAudienceSubscriptions(roomName, false)`) when the show ended while
  the loop ran. A silent failure of that undo would leave exactly the state
  the branch exists to prevent — part of the audience still subscribed
  under `isLive=false`, invisible to both sweeps (`endOverlongShows`, the
  listen-limit backstop) until the Space's 24-hour TTL — with nothing in the
  logs to say so, even though the open it is undoing logs its own failure
  a few lines above. Caught in review: the recovery close now logs its own
  `-1` failure (`live.start.ended_during_audience_open.close_failed`). Any
  future action in this route whose failure would reopen a sweep-blind
  state must report its own failure the same way — nothing downstream of it
  has another way to notice.

## src/app/api/spaces/[id]/live/route.ts (a lost single-winner mark: re-read, and only ride along on the SAME claimed session)

- `markSessionClaimed` is a single-winner conditional update
  (`UPDATE "ShowSession" SET "claimed"=1 WHERE "id"=? AND "claimed"=0`): it
  returns `false` only when it flipped no row — either a racing "start"
  already flipped `claimed` to true, or a racing "end" deleted the row. A
  `false` is therefore ambiguous on its own; re-read the session to decide.
- Ride along (release your own slot, let the winner's charge stand) ONLY
  when the re-read returns the SAME session still open AND now claimed:
  `stillOpen.id === openSession.id && stillOpen.claimed`. That is the "a
  racing start claimed ours first" case. Never `discardShowSession` it —
  that would delete a live, paid, in-use session (its metrics row,
  duration-cap enforcement and end-of-show roll-up all key off it).
- Any other re-read result must fail the start with 409 `session_conflict`
  and KEEP the slot: the session is gone, or the only open session is a
  *different* id (a racing start opened an unrelated one after ours was
  deleted), or it is still unclaimed. Riding along on a different session
  would go live for free with no ShowAiring row of your own. (Issue #772's
  first draft rode along on ANY non-null `getOpenSession(space.id)`, which
  let a foreign session be ridden along on for free; the id + claimed check
  closes it.) A lost mark is a benign race, not an error: never a 500.

## src/app/api/spaces/[id]/live/route.ts (every refusal path after a co-host charge must release it)

- `mayHostAiring` (`src/lib/cohosts.ts`) charges the co-host's weekly slot
  the moment a start is even *considered* (it calls
  `claimCoHostWeeklySlot` as soon as an open session exists), well before the
  route has decided the start will actually go through. So `mayHostAiring`
  must hand back the id of the row it charged (`MayHostResult.slotId`), and
  the route must release it (`releaseCoHostWeeklySlot(slotId)`) on **every**
  refusal path that ends the request after the charge without the show
  airing. Issue #775's first draft released the slot on the owner-claim
  refusal but not on `host_ineligible` or the restricted-audience refusal —
  the co-host was charged for a show that never went on air. This is the
  same mistake class as #682/#774 (owner's slot charged then not released),
  now on the co-host's slot. When you add a new early-return refusal in this
  route that runs *after* `mayHostAiring`, release `coHostSlotId` on it too —
  the invariant is "any request that charged a co-host and ends without the
  show airing must give the charge back", not "the specific refusals we
  remember today". A new refusal path that forgets this leaves a co-host
  billed for a show that never aired.
- The mirror rule: once the show has demonstrably aired, a later 500 must NOT
  refund the charge. "Aired" means the atproto banner published
  (`publishLiveStatus` returned ok) OR a claimed live session was confirmed in
  the "already on air" fast path; the route tracks this with an `aired` flag
  it sets in both cases, and the 500 catch releases slots only while `aired`
  is still false. A 500 thrown after the banner published (push, recording,
  audience open) — or anywhere in the already-airing fast path — must keep the
  charge, because the show is on air and refunding it hands out a free show.
  Issue #777's first draft set `aired` only after `publishLiveStatus`, so the
  fast path (which never calls it) still refunded a co-host for a show that
  was already on air.

## src/components/SiteHeader.tsx and src/components/NocturneShell.tsx (brand link touch target)

- A fix that adds `min-h-touch` to a tappable element without `min-w-touch`
  keeps recurring in this repo (`AudienceRows` invite chip, `AddToCalendar`
  trigger — both above), and the site-brand `Link` in both files hit it a
  third time: on phones, `Wordmark compact`'s text span is `hidden
  sm:inline` (`src/components/ui/Logo.tsx`), so the link renders as just
  the bare `Monogram` (40px since issue #157's size bump, 32px before it)
  with no horizontal padding of its own — under 44px wide either way.
  Check both classes together, every time, on anything that collapses to
  an icon on narrow screens — `DESIGN.md`: "Touch targets are at least
  44px tall and wide (`min-h-touch`, `min-w-touch`) on every tappable
  thing."

## src/components/ShowDetailsForm.tsx (tag-picker touch target)

- A fourth instance of the same miss: the station-topic tag-picker buttons
  used `min-h-[36px]` instead of `min-h-touch min-w-touch` (issue #322),
  after `AudienceRows`, `AddToCalendar` and `SiteHeader`/`NocturneShell`
  above. The regression test for it (`tests/components/
  show-details-form.test.tsx`) initially asserted only `min-h-touch`, which
  would still pass a future edit that dropped `min-w-touch` alone — caught
  by review and fixed to assert both classes, as the `site-header.test.tsx`
  and `nocturne-shell.test.tsx` tests already do. Write (or review) any new
  touch-target regression test for both classes from the start, not just
  the fix for both classes.

## src/components/ui/Logo.tsx (Wordmark is shared by SiteHeader and NocturneShell)

- `Wordmark compact` is rendered by both `SiteHeader.tsx` and
  `NocturneShell.tsx` (issue #279: its text span was `hidden sm:inline`,
  leaving the brand link with no accessible name below 640px once the
  `Monogram` icon is `aria-hidden`; fixed to `sr-only sm:not-sr-only`). A
  behavioural fix to `Wordmark` fixes both call sites at once, but each
  file has its own regression test (`tests/components/site-header.test.tsx`,
  `tests/components/nocturne-shell.test.tsx`) because nothing re-renders the
  other from one test file. Add or update the test in both when changing
  `Wordmark`'s accessible-name or touch-target behaviour — the same pairing
  the touch-target note above already groups these two files under.
- The same pairing caught a second bug in issue #352: `SiteHeader` unmounts
  the instant `session` is set in `ActiveRoomProvider` (synchronous, at
  `join()`'s call time, before the room actually connects), so for the
  entire "connecting" window it is `NocturneShell`'s own `Wordmark` on
  screen, not `SiteHeader`'s. A brand-motion change driven by room state
  (the signal-arc echo, the connecting-state repeat) has to be wired through
  both headers' mount points or it silently never plays. `useHeaderLogoMotion`
  (`ActiveRoomProvider.tsx`) is the shared hook both now call for exactly
  this reason — extend it, don't re-derive motion ad hoc in one header.

## scripts/log-triage.mjs and scripts/latency-triage.mjs (deploy-vs-fix skip only covers the gone-quiet case)

- The skip added for issue #230 (`log-triage.mjs`) and carried over verbatim
  for #232 (`latency-triage.mjs`, whose aggregate row has no event timestamp
  of its own, so it resolves one via an extra telemetry query — `lastSlowAt`
  — instead of reading `g.last` directly) compares a group's/service's
  newest breaching event to the last successful deploy, matching the owner's
  accepted triage-comment shape: it catches a fix that has already deployed
  and the error has gone quiet (stale pre-fix events still sitting in the
  scan window after the deploy). That is the #176/#215 scenario the issue
  reports, by its own timestamps: #176 closed 2026-11-27T17:44:37Z, the
  v0.2.0 deploy carrying the fix ran 18:52:40–18:55:17Z, and the scan that
  re-filed it as #215 ran at 21:24Z — after the deploy, re-surfacing
  14:05–14:11Z events that predate the issue's own close by over three
  hours, not anything recurring during the merge-to-deploy gap. Neither
  script catches the mirror case — a fix merged and its issue closed, but
  production has not redeployed yet, and the (expected, still-undeployed)
  breach keeps recurring right up to the scan: there the newest event/
  invocation is recent and `deployedAt()` still resolves to the older
  pre-fix deploy, so the "last < deployTime" comparison is false and the
  group/service is filed again even though a closed issue with a merged fix
  already explains it. That case isn't the one #176/#215 evidences, but it
  has the same root cause (a fingerprint's closed issue outrunning its own
  deploy) and is worth closing the same way in both scripts: catching it too
  needs comparing `deployedAt()` against the closed issue's own `closed_at`
  as well (skip if *either* comparison says "already handled, just not live
  yet"), which is a product-behaviour choice for the owner, not something
  either fix changed on its own. Any further change to this skip in either
  script should check both gaps, not just the one #230/#232 closed, and
  should keep the two scripts on one rule rather than fixing only one.

## src/app/api/spaces/[id]/route.ts (calendar-event republish on PATCH)

- Issue #221's republish of `community.lexicon.calendar.event` on a
  still-scheduled show's `PATCH` deliberately does not call
  `setCalendarEvent` after a successful `publishCalendarEvent`, unlike the
  first-publish call site (`src/app/api/spaces/route.ts`): `rkey` is always
  `space.id`, so `result.uri` never changes, and the owner's own triage
  comment on #221 established that `calendarEventCid` is written on create
  but never read anywhere — this republish path leaves it stale from the
  very first edit onward, and that is accepted, not a bug. Before adding a
  reader of `calendarEventCid`, check every write site (create, delete/cancel,
  this republish) actually keeps it current first; right now only create and
  delete do.

## src/app/api/spaces/[id]/route.ts (DELETE must never remove a space whose egress is still running)

- `DELETE`'s live-show teardown (issue #709) gates on `space.isLive` *or* a
  `starting` recording (`findActiveRecordingForSpace(...)?.status ===
  'starting'`), not `isLive` alone: `endLiveShow` flips `isLive` false
  before it stops the egress (`src/lib/live.ts`), so a transient failure
  between those two steps (a D1 hiccup in
  `endShowSession`/`clearStageForSpace`, a LiveKit API error in
  `setAudienceSubscriptions`) leaves the row already not-live with its
  egress still recording. A host's retry that only checked `isLive` would
  then skip the teardown entirely and delete the space with the egress
  still running — the exact orphan state #709 fixes, reopened by the retry.
  The check must stay narrowed to `starting`: `findActiveRecordingForSpace`
  also matches `available` (egress already stopped, nothing left to tear
  down), and `endLiveShow` unconditionally deletes the host's one Bluesky
  live-status record — running it for every space with any past recording
  would wipe the banner of a show the host has live elsewhere right now.
  Any future change to this gate must keep the invariant: a space is never
  deleted while an active recording still points at a running egress, and
  the teardown never runs when there isn't one.
- "`available` means stopRecording already succeeded" only became true with
  issue #721: before it, `endLiveShow` (`src/lib/live.ts`) called
  `completeRecording` (which sets `available`) regardless of what
  `stopRecording` returned, so a LiveKit API error or timeout during the
  stop still flipped the row to `available` with the egress possibly still
  running — the DELETE route above would then see `available`, not
  `starting`, and delete around it. `stopRecording` (`src/lib/livekit.ts`)
  now only returns `false` for a genuine failure (distinct from the egress
  already having ended, which it treats as success), and `endLiveShow`
  leaves the row `starting` on `false` instead of completing it. The DELETE
  route also re-checks `findActiveRecordingForSpace` after calling
  `endLiveShow` and refuses (409) if it is still `starting`, rather than
  trusting that `endLiveShow` always clears the egress.

## src/app/api/spaces/[id]/route.ts (DELETE: the recording-row and space-row deletes are not atomic)

- D1 has no real transactions (`src/lib/db.ts`: `$transaction` runs statement
  by statement), so the recording-row delete
  (`deleteShowRecordingsAndCollectRetractions`, a `DELETE ... RETURNING`) and
  the space-row delete (`prisma.space.delete`) are two independent statements,
  not an atomic unit. If the space-row delete fails *after* the recording rows
  are gone (a documented transient D1 failure, #327/#709), a retry can no
  longer re-derive the retraction (topics) or the S3 object refs from the rows.
  The route therefore applies the retraction and deletes the S3 objects
  *regardless* of whether the space-row delete succeeded, and returns 500 (not
  200) so the client retries to finish deleting the now-orphaned space row. Do
  not "simplify" this into a single atomic delete, and do not move the
  retraction or the S3 cleanup back inside a success-only branch: doing so
  reopens a permanent label leak (the retraction is never applied) and permanent
  S3 orphans (the audio/transcript objects are never deleted) whenever the
  space-row delete fails after the recording rows are gone.

## custom-worker.ts, src/lib/downloads.ts and src/lib/music.ts (routes answered before Next.js)

- A route whose shared `serve*` function branches on `method === 'HEAD'`
  (so it can return the real content-length with no body) only reaches
  that branch under `next dev` if its `route.ts` exports `HEAD` itself.
  Next.js does not synthesize a `HEAD` handler from `GET` — it 405s
  instead — so without that export the HEAD branch is dead code locally
  and untested, even though it works in production once `custom-worker.ts`
  answers the request before Next.js ever sees it. `/music/<file>` (#194)
  exports `HEAD` explicitly; `src/app/downloads/[file]/route.ts` (#192)
  does not (#195). Any further route built on this
  split — shared lib function plus a `custom-worker.ts` early return —
  needs the same explicit `HEAD` export in its `route.ts`, with a test
  that actually calls it.

## android/.../ui/HomeScreen.kt and ui/MeScreen.kt (SectionLabel copies)

- Android's upper-case caption header (`labelSmall` + `TextSecondary` +
  `SemiBold`, e.g. "ON AIR NOW", "SHOWS YOU HOST · n") had no shared
  composable: `HomeScreen.kt` defined its own `SectionLabel` as `private`,
  so `MeScreen.kt` and issue #216's new `AdminScreen.kt` each hand-copied
  the same three style arguments inline rather than reusing it — iOS's
  `SectionLabel` (`Theme.swift`) is shared and every screen there already
  calls it. Moved `SectionLabel` into `Common.kt` as a public composable
  (both apps' shared-widgets file, per the `mobile-apps` skill) and pointed
  every caller at it. Check for this composable before hand-rolling the
  style again; a fourth inline copy should become a bug, not a repeat of
  this note.

## src/lib/db.ts (Prisma client cache key)

- The client cache is keyed by the request's `ExecutionContext` (issue
  #214), one client per `ctx`, so two requests never share one client's
  DataLoader. That isolation is only as good as `ctx` actually being
  one-per-request: `custom-worker.ts`'s `scheduled()` handler fires the two
  sweep routes (`/api/spaces/expire`, `/api/spaces/recording/expire`) as
  `for (const path of [...]) ctx.waitUntil(handler.fetch(request, env, ctx))`,
  passing the *same* `ctx` to both `fetch` calls, so they share one cached
  client here. It's harmless today only because both are wrapped in that
  same `ctx.waitUntil` (neither's context tears down before the other's
  queries settle) — not because `db.ts`'s cache key isolates them. Any
  change that lets one sweep route's request return independent of the
  other's DB work (or a new cron path built the same way) needs its own
  `ctx`, or it reopens #214's cross-request DataLoader hang through the
  scheduled handler instead of a user request.
- The invariant is about the wrapping, not the count: it holds for any
  number of routes in that `for` loop as long as every one of them is
  fired through `ctx.waitUntil(handler.fetch(request, env, ctx))` on the
  same shared `ctx`, since none of their `fetch` calls then returns (and
  tears `ctx` down) before the others' DB work settles. The loop has since
  grown to five routes and then six (`/api/spaces/announce-popular`,
  `/api/spaces/end-overlong`, `/api/spaces/remove-listen-limited` — issue
  #480 — and `/api/users/resync-follows`), each added the same way as the
  original two; the invariant still holds for all of them for that reason.
  It would stop holding the moment a route in this loop is called any other
  way — a bare `handler.fetch(...)` not wrapped in this `ctx`'s
  `waitUntil`, or a path given its own `ctx` — since then one route's work
  could outlive the shared client's cache entry.

## src/app/api/me/reminders/route.ts (late-rejection logging)

- A handler that attaches a bare `.catch()` to a promise it abandoned (here,
  the `?due=1` fan-out after its 10s timeout wins the race) must follow
  `src/lib/db.ts`'s own error-redaction rule — log the caught error's
  `name`/`code`, never its `message` — not just log whatever the error
  object carries. A Prisma validation error's `.message` embeds the full
  call arguments (`src/lib/db.ts`'s `withQueryTelemetry` comment), so a
  late-settling validation or constraint error here could otherwise leak
  another caller's DID or filter value through this route alone, even
  though `db.ts`'s own telemetry already keeps it out of the query logs.

## src/lib/stage.ts (inviteToStage's publish-rights timing is a shared-flow contract, not web-only)

- `inviteToStage` no longer grants LiveKit `canPublish` itself (issue #238
  restored the accept/decline step for human guests after #55/#83's
  immediate-promotion decision turned out to apply only to the non-human
  music guest, which never goes through this module): it now only records
  a pending `StageInvite` and sends a `stage_invite` data message, and
  `acceptStageInvite` is what grants the stage. The `mobile-apps` skill's
  wire-contract table documents the "Stage" row; before touching
  `inviteToStage`'s or `acceptStageInvite`'s publish-rights timing again,
  check that table and both apps' actual behaviour. Android (`ShowScreen.kt`)
  and iOS (`ShowModel.swift`) now implement the accept/decline prompt
  (issue #247), reusing the same `stage(action)` reconnect helper that
  `leave` already used. A client the server contract changed under,
  silently, is the mistake to avoid repeating here.
- That reuse nearly reintroduced the exact bug this contract exists to
  avoid: `stage("accept")`'s reconnect path initially passed the same
  `enableMic` flag `joinShow()`/`connectWith` use for a direct host/speaker
  join (true whenever the new role isn't audience), which turned the mic on
  — and prompted for `RECORD_AUDIO` — the instant "Join stage" was tapped,
  before the user ever chose to unmute. `acceptStageInvite`'s own doc
  ("stay muted — the grant only lets them publish if they choose to — so
  the browser/app only asks for microphone permission when they unmute")
  and the wire-contract table's Mic row ("Ask for the permission at the
  moment of unmuting, never on launch") both say this explicitly. When a
  reconnect helper is shared between "join directly" and "answer a stage
  invite", `enableMic` must be gated on the action (`action != "accept"`),
  not just on whether the new role can publish — check this explicitly,
  not just that a prompt appears, the next time either app's stage-accept
  path changes.

## src/lib/stage.ts (claimHost: the claimer's own client needs the same self-refresh as the broadcast)

- A "claim/become X" action that broadcasts a live-redraw payload to the
  *other* participants in the room (`claimHost`'s `host_changed`, issue
  #265/#317) does not reach the actor's own just-opened session: the actor
  isn't in the room yet when the broadcast goes out, and the claim response
  (`{ ok: true }`) and the subsequent join response carry no updated field
  either, on any of the three platforms. Without its own refresh, the
  claimer's own room opens still showing the pre-claim placeholder —
  web's `RoomHeader`/`FollowHostButton`/`TipHostButton`, Android's host row
  at `ShowScreen.kt`, iOS's `show?.host` — until a reload. The fix is the
  same shape on all three: before calling `joinShow()`/`onJoin()`, refetch
  the show (web: `GET /api/spaces/[id]`; Android: `app.api.show(showId)`;
  iOS: `env.api.show(id:)`) and apply the fresh value locally first. Any
  future claim-style action needs this same self-refresh check on all three
  platforms, not just a broadcast to everyone else; a claim-only test that
  never asserts what the claimer's own client displays afterward (as the
  first versions of this issue's tests didn't) will not catch its absence.

## src/lib/stage.ts (leaveStage minted a token with no stage-seat check)

- A security audit (issue #480) caught `leaveStage` minting a fresh audience
  token for any signed-in caller regardless of whether they ever held a
  stage seat — `unmarkSpeaker`'s `deleteMany` count was discarded, so a
  listener the join route refused (weekly listen limit, a block, an
  invite-only audience, a full room) could call `action: 'leave'` instead
  and connect anyway, indefinitely, since this path runs none of the join
  route's gates. Fixed: `unmarkSpeaker` now returns the delete count, and
  `leaveStage` throws `StageError('not_on_stage', 409, …)` when it's zero
  before minting anything. `removeFromStage`/`kickFromSpace`/
  `blockFromSpace` still ignore the count — correctly, since all three are
  already host-gated (`requireHost`) and act on a `targetIdentity` the host
  chose, not a self-service path a caller can point at themselves. Any
  future stage action that mints a token or grants a capability for the
  *caller themselves* (not host-gated) needs this same "did this caller
  actually hold the thing they're claiming to give up" check, not just an
  auth check — being signed in is not the same as being entitled to what
  the action returns.

## src/lib/stage.ts (removeFromStage minted a token in the target's identity)

- A second finding from the same audit (issue #480): `removeFromStage`
  minted a LiveKit audience token *in the removed target's identity* and
  returned it to the *host* who called it — a shape unique to this
  function among the module's token-minters (`acceptStageInvite` and
  `leaveStage` both mint only for the caller themselves, about themselves).
  A host could mint one for any victim DID with no check the victim was
  ever on stage or even in the room, connect on it themselves, and the
  LiveKit webhook's `recordJoin` (`src/app/api/livekit/webhook/route.ts`)
  would then burn the victim's weekly listen quota — repeatable for any
  number of victims, any number of times a week, with the victim seeing
  403 `weekly_listen_limit` on every real show for up to 7 days and no clue
  why. Fixed by minting no token at all: no client ever read the field
  (`SpacePageClient.tsx` discards the whole response), and the target's own
  client derives being off stage from LiveKit's permission-changed push
  (`muteParticipant`, still called), not a token or the `stage_removed`
  data message, which is purely informational for the room. Any future
  action that mints a token naming someone other than the caller needs the
  same scrutiny this module's other three token-minters already get: who
  receives the response, and could they be someone other than the identity
  the token names.

## src/lib/stage.ts and src/app/api/spaces/[id]/join/route.ts (capped-listener TTL formula, duplicated)

- Issue #580 found `leaveStage` minting its audience token with no
  `ttlSeconds` at all, so a weekly-capped listener invited to stage and then
  leaving stage got the join route's own #535 hole back, just through a
  different door: an uncapped 1-hour token a backstop removal could be
  walked back in on. Fixed by giving `leaveStage` the exact same formula the
  join route already uses, `Math.min(60 * 60, listenLimit.secondsLeft +
  BACKSTOP_GRACE_SECONDS)` — but as a second, independent literal, not a
  shared helper. A future change to one call site (rounding, the backstop
  grace constant, the 1-hour ceiling) can silently desync the other and
  reopen #580 or #535 on whichever side didn't change. Before changing
  either formula, grep for the other (`BACKSTOP_GRACE_SECONDS` in
  `src/lib/stage.ts` and in `src/app/api/spaces/[id]/join/route.ts`) and
  update both, or pull the shared shape into one helper so a future change
  only has one to catch.

## .github/workflows/ci.yml (dorny/paths-filter on pull_request needs pull-requests: read)

- `dorny/paths-filter` on a `pull_request`-triggered workflow fetches the
  changed-file list through the GitHub REST API by default (its own README:
  "Uses GitHub REST API to fetch a list of modified files … Requires
  pull-requests: read permission"), not a local `git diff` — unlike
  `deploy.yml`'s own `changes` job, which sidesteps this by diffing
  `github.event.before`/`GITHUB_SHA` itself. Once a workflow declares an
  explicit top-level `permissions:` block (this one has `contents: read`),
  every unlisted scope becomes `none`, not the repo default, so the step
  403s on every PR without its own `pull-requests: read`. Caught in issue
  #255's review before merge, since nothing in this repo runs `.github/`
  workflows in CI to catch it otherwise. Any future job that adds
  `dorny/paths-filter` (or another action reading PR metadata through the
  API) on a `pull_request` trigger needs its own scoped `permissions:` for
  the read it actually performs — check the action's docs for which scope,
  don't assume `contents: read` covers it.

## android/.../ShowScreen.kt and ios/.../ShowView.swift (stage-invite host name has no web equivalent)

- The stage-invite prompt's host name falls back to a literal `"The host"`
  (Android `ShowScreen.kt`, iOS `ShowView.swift`) when the show hasn't
  loaded yet. Web's `SpaceRoom.tsx` has no such fallback — its `host` prop
  is never optional, so there is nothing to fall back from. The apps can
  reach this state only because the invite dialog derives the name from
  `ShowState`/`Show` rather than from room/join data that's guaranteed
  present once connected (unreachable today: the room can't be connected,
  and so the dialog can't show, before the show has loaded). A new
  fallback string with no web counterpart is worth calling out in review
  explicitly, even when it is unreachable, rather than assuming it is
  harmless by construction — the next change to how/when this dialog can
  render might make it reachable.

## android/.../ui/HomeScreen.kt (editable text fields get `label`, not a raw `contentDescription`)

- Every `OutlinedTextField` elsewhere in the app exposes itself to screen
  readers through `label = { Text(...) }` (`FeedbackDialog.kt`'s "Details",
  `AdminScreen.kt`'s "Reason (optional)", `ShowScreen.kt`'s "Title" and
  "What's the show about?"), which Compose merges into the field's own
  semantics alongside its live typed value. Issue #253's search field first
  used `Modifier.semantics { contentDescription = "..." }` on the
  `OutlinedTextField` itself instead — that adds a second, separate semantics
  node above the field's own (it does not set `mergeDescendants = true`, so
  it does not fold into the field the way a `label` does), risking a
  confusing double stop under TalkBack rather than one announcement that
  includes the live value. Caught in #253's design-system review before
  shipping. Give an editable field a `label` for this; reserve a raw
  `contentDescription` override for non-editable, icon-only controls (the
  appearance toggle's `IconButton` in this same file, `ThemeAction`, is one).

## android/.../ui/HomeScreen.kt (debounced search: don't swallow CancellationException)

- The search `LaunchedEffect(searchQuery)` relies on Compose cancelling the
  previous coroutine when `searchQuery` changes, so a stale in-flight search
  never overwrites a newer one's state — the web `SearchBox.tsx` gets the
  same guarantee from aborting the previous `fetch`. That only holds if the
  suspend call the effect awaits is allowed to actually stay cancelled:
  wrapping it in `runCatching { api.search(q) }.getOrDefault(...)` catches
  `CancellationException` along with every real failure, so a cancelled
  effect keeps running past the await and writes `searchResults`/`searching`
  from the old, irrelevant query — caught in issue #253's review (round 1).
  Fixed by catching `CancellationException` first and rethrowing it before
  the broader `catch (e: Exception)`. Any future `try`/`runCatching` around a
  suspend call inside a `LaunchedEffect` whose correctness depends on
  cancellation actually stopping it (a debounce, a race against a newer
  effect) needs the same rethrow — this file's `reload`/`sessionVersion`
  effect a few lines above already has the identical `catch (e: Exception)`
  shape and was not touched here; check it too before relying on either as a
  template.

## android/.../ui/Common.kt and ios/Rabble/Theme.swift (ShowCard's host-follow avatar needs the viewer's did, not just signedIn)

- A reusable host-avatar follow toggle on a generic list card (`ShowCard`,
  shared by Home, Station and Search on both platforms) needs the viewer's
  own did threaded down, not just a `signedIn`/`hasSession` flag:
  `getSpacesForUser` (`src/lib/spaces.ts`) deliberately includes a
  signed-in host's own hosted shows in that same general listing (`OR
  hostId: userDid`), so a host's own live or upcoming show is reachable
  there, not hypothetical. Tapping their own avatar posted a self-follow
  the server correctly 400s ("You cannot follow yourself"), but the client
  only logged it to `Diagnostics` and silently no-op'd — no feedback, a
  dead-looking tap. The per-show screen's own avatar (`ShowHeader` on both
  platforms) already derives `isHost` from the loaded `Show` and gates on
  `signedIn && !isHost`; a list card has no such flag unless the screen
  also loads the viewer's own profile and passes a `viewerDid` down to
  compare against `show.host.did`. Issue #246's review caught this missing
  on `ShowCard`'s Home/Station/Search call sites on both platforms (fixed
  by fetching `me`/`Me` on `StationScreen`/`StationView`/`SearchView`,
  mirroring the pattern `HomeScreen`/`HomeView` already used, and comparing
  `viewerDid == show.host.did`). Any further avatar or host-affordance
  added to this same generic list card needs the same `viewerDid`
  comparison, not just a signed-in boolean.

## ios/Rabble/Views/FeedbackView.swift (selection conveyed by tint alone)

- A control whose selected state is set only through `.tint(...)` (or another
  colour-only cue) carries no accessibility signal at all: VoiceOver reads a
  `Button` by its label text regardless of which tint it was given, so a row
  of mutually-exclusive choices styled this way announces identically
  whichever one is picked. `FeedbackSheet`'s category picker (issue #281) hit
  this — `category == value` only ever reached `.tint()`, never an
  accessibility trait — while the same screen's `TextEditor` two lines below
  got a real `.accessibilityLabel` fix in the same change, because an issue
  audit tends to fix what it was pointed at, not every selection-by-tint
  control nearby. Fixed with
  `.accessibilityAddTraits(category == value ? .isSelected : [])`, mirroring
  `ShowView.swift`'s existing `handRaised ? .isSelected : []` pattern on the
  raise-hand button. Any future accessibility pass through a screen should
  grep that screen for `.tint(` driven by a selection boolean, not just the
  icon-only controls an issue happened to name — this one was caught by
  review, not by the audit that opened the issue.

## src/components/FloatingReaction.tsx (reduce-motion parity with the apps)

- The floating-reaction animation is a flow the `mobile-apps` skill lists as
  shared (`reactions`), but web's `prefers-reduced-motion` handling (issue
  #278) is web-only: Android's `FloatingReaction` (`ui/ShowScreen.kt:1383`,
  `Animatable.animateTo`) and iOS's `FloatingReactionView`
  (`Views/ShowView.swift:681`, `KeyframeAnimator`) run the identical rise/fade
  animation unconditionally, with no reduce-motion check anywhere in either
  app (`grep` for `ReduceMotion`/`accessibilityReduceMotion`: zero hits).
  Filed as issue #298. Check any future ambient (not state-conveying)
  animation added to a shared flow against both apps' reduce-motion support
  before assuming "web does it" means the flow is covered everywhere.

## src/lib/feed-token.ts (token mint race)

- `getOrCreateFollowingFeedToken` mints a listener's feed-capability token
  on first use rather than at signup. D1 has no real transactions (see the
  `src/lib/host-follows.ts` note above), so the mint can't be a plain
  read-then-write: two concurrent first-visits (a double-nav, two tabs)
  would each see no token, each generate their own, and whichever `update`
  landed second would silently overwrite the first — handing out a feed URL
  that 404s as soon as the second write lands. The fix is an atomic claim,
  `prisma.user.updateMany({ where: { did, followingFeedToken: null }, ... })`:
  only the first writer's statement matches any rows, and a loser re-reads
  the winner's token instead of returning its own. Any other lazily-minted,
  per-user secret column needs the same claim-not-overwrite shape, not a
  `findUnique` followed by an `update`.

## android/.../ui/ShowScreen.kt + ios/Rabble/Views/ShowView.swift (reduce-motion toggled mid-reaction)

- Issue #298 made the floating-reaction chip hold static under reduce
  motion instead of rising and fading: Android reads
  `isReduceMotionEnabled()` once per overlay and passes it down to every
  chip, iOS reads `@Environment(\.accessibilityReduceMotion)` per chip.
  Neither chip's own removal timer (`ShowScreen.kt:373`'s `delay`, iOS
  `ShowModel.swift:444`'s `Task.sleep`) is tied to the animated/static
  branch it rendered under: the setting toggling mid-flight — a real OS
  settings change during the ~3.2s window, not a race either app causes —
  leaves a chip that restarts its animation from scratch (Android, each
  chip's own `LaunchedEffect(item.id, reduceMotion)` reruns when the
  hoisted value flips) or swaps to a fresh view with its own `fired` state
  (iOS), so it can be cut off before completing either its hold or its
  rise/fade. Narrow and outside #298's acceptance criteria, so not fixed
  there; a future change to this animation should decide whether a
  reaction's visual branch should be pinned for its
  lifetime instead of re-read live.

## android/.../ui/SignalMark.kt + ios/Rabble/SignalMark.swift (reduce-motion toggled mid-loop)

- Same family of bug as the reaction chip above, in the signal-arc
  connecting loop (issue #403): the loop's own restart condition is keyed
  on `reduceMotion` along with `moment`/`connecting`, so reduce motion
  being on has to beat loop ownership in *every* guard that otherwise
  defers to the loop, not just the one on `reduceMotion`'s own change — a
  `moment` or `connecting` change that lands while reduce motion is
  already on needs to snap too, or the arcs freeze wherever the loop left
  them. Android's single `LaunchedEffect(moment, connecting, reduceMotion)`
  handles this for free (the `if (reduceMotion)` branch runs first,
  unconditionally, whichever of the three changed); iOS's `.task(id:)`-based
  loop needed the same `!connecting || reduceMotion`-shaped guard (or
  `|| isReduced`/`|| isConnecting` for the two onChanges reacting to their
  own parameter) on all three of its `onChange(of:)` handlers, since its
  task and its settle-on-stop `onChange`s are separate. Any future loop
  built the iOS way should check this against every one of its guards, not
  just the obvious one.
- Issue #438 moved the mark's *rest* value for `Quiet`/`Reverse` from the
  dot (0) to the full mark (1), since a mark that stays on screen (the
  on-air toggle, the header logo) must never show the bare dot at rest —
  only `Out`/`In`'s own spring may pass through it, transiently. That first
  pass left the spring itself a no-op: `Out`/`In` animate *to* 1, and once
  the state they transition from also rests at 1, `animateTo(1f)`/
  `withAnimation { … = 1 }` has no distance to cover and paints nothing,
  silently dropping #352's "you are transmitting"/"you are tuned in" motion
  everywhere outside the connecting loop (which already snaps to 0 itself).
  Caught in #438's own review before merge. Fixed by tracking the previous
  moment (`Ref<SignalMoment>` on Android, a `lastMoment` `@State` on iOS)
  and snapping to the dot first on a genuine transition into `Out`/`In` —
  but not when a mark mounts already in one of those (an already-live page
  load), which must still render full immediately with no replay. Whenever
  a rest/target value changes, re-check every animation that targets it for
  a now-silent no-op, and snap to a collapsed start first if the motion
  still needs to be visible.

## ios/RabbleWidgets/RabbleLiveActivityWidget.swift (RabbleSpeakerAvatar duplicates Theme.swift's Avatar)

- `RabbleSpeakerAvatar` (issue #285) re-implements `Theme.swift`'s `Avatar` —
  same ink-circle/`AsyncImage`/initials-extraction shape — because
  `Theme.swift` is not compiled into the `RabbleWidgets` target and `Avatar`
  renders its initials with `RabbleFont`, which the widget extension
  deliberately avoids (it has none of the app's bundled Fraunces/Inter
  fonts; see this file's own header comment, and the font exception noted
  there). `RabbleColors` moved into `RabbleShared/RabbleColors.swift` for
  exactly this cross-target reason; `Avatar` did not, because its font
  dependency doesn't move as cleanly. If `Avatar`'s circle/ring/sizing shape
  changes, check `RabbleSpeakerAvatar` too — they will not drift into a
  compile error, only a visual one. Moving `Avatar`'s non-font parts (the
  circle, the image/initials fallback shape) into `RabbleShared` with the
  font injected by the caller would close this gap properly; not done here
  since it means changing `Avatar`'s existing callers across the app, out of
  scope for this issue.

## ios/Rabble/Data/Music.swift (fixed-vocabulary labels need String(localized:) too)

- Issue #295's string-catalog sweep fixed `Appearance.label` (`Theme.swift`)
  with `String(localized:)` but initially left `MusicMood.label` ("Lounge",
  "Upbeat", "Focus", "Groove") as plain `String` literals rendered through
  `Text(verbatim:)` — treating it like genuinely dynamic data (a track title,
  a participant name) instead of recognizing it as the same kind of thing as
  `Appearance.label`: a small, fixed, hardcoded English vocabulary that is
  entirely under this app's control. Check every `String`-typed property on a
  struct/enum whose values are a closed, hardcoded list (not user content, not
  server data) for this same miss, even when it lives outside
  `Views/`/`Theme.swift`/`Reminders.swift` — `MusicTrack.title`/`guestName` in
  the same file are proper nouns (real song titles) and correctly stay
  verbatim; `MusicMood.label` is UI copy that happens to live in `Data/`.

## src/app/globals.css and docs/brand.md (a web contrast audit isn't complete until the mirrored mobile Theme files are checked too)

- Issue #277's WCAG AA audit of `src/app/globals.css`/`DESIGN.md` is a web-only
  change, but `docs/brand.md` says the same tokens are mirrored in
  `android/.../ui/Theme.kt` and `ios/Rabble/Theme.swift` "so the visual
  language stays consistent across platforms" — and both files still hardcode
  the pre-audit hex values #277 changed, and both apps already have the exact
  bug class #277 fixed on web (a fill colour, `RabbleColors.Live`/`RabbleColors.live`,
  reused directly as the on-air badge/pill's text colour and as inline error-message
  colour). Caught in #277's design-system review, filed as issue #312 rather than
  fixed there. Any future change to a brand colour token in `globals.css` needs to
  say whether `Theme.kt`/`Theme.swift` need the same value, not just update the web
  side and `docs/brand.md`'s table.
- #312 fixed the fill-as-text bug above by adding one `liveText`/`LiveText` field
  to both theme files, used at every remaining text/icon call site that read
  `live`/`Live` (the on-air badge, "Log out", "Leave", "Ban", and inline error
  text) — matching web's `--color-live-text` value, since neither app has ever
  had a working `error`/`errorText` field (`RabbleColors.Error`/`.error` is dead
  code on both platforms; nothing reads it). Web keeps `--color-live-text` and
  `--color-error-text` as separate tokens that merely share today's value
  (`UserMenu.tsx`'s "Log out" and the admin ban button use `--color-error-text`,
  not `--color-live-text`). If a future brand pass gives them different values,
  `Theme.kt`/`Theme.swift` have no `errorText` field to receive it — check
  whether that pass needs to split `liveText` into `live`/`error` text variants
  on mobile too, not just carry the new web value over to the one field that
  exists today.

## tests/design/contrast.test.ts (translucent-background text needs its own pairing)

- This file's pairing list only covers text on an opaque `background`/
  `surface`/`surface-raised`, because that's what issue #277 started from.
  Real text also renders on the translucent tokens (`--color-surface-translucent`:
  `AudienceRows.tsx`'s empty state, `SpaceRoom.tsx`'s; `--color-bg-translucent`:
  the sticky bars in `SiteHeader.tsx`, `PersistentShowBar.tsx`, `NocturneShell.tsx`),
  and composited contrast there is not automatically the same as the opaque case —
  it depends on what's actually behind the translucent layer (`base` in this
  file's pairing tuples). Caught in #277's review (round 1 missed these entirely).
  Any new text on a `*-translucent` background needs its own pairing added here
  with the right `base`, not an assumption that the opaque row already covers it.

- A fill token used as text colour is a second way the same file's enumerated
  pairings miss a real combination: `--color-accent` ("Rebel Red") is tuned to
  carry white text on top of it, not to read as text itself, and a link
  styled `text-[var(--color-accent)]` (issue #672's `/admin/mentions`, caught
  in its review before merge) never appears in `pairings` because nothing
  there anchors on `--color-accent` as a foreground. Every other link/badge
  in `src/` uses `--color-accent-2-700` for exactly this reason (`HostCard`,
  `SpeakerCard`, `HostedShowCard`, `ShowListCard`). A new `text-[var(--color-accent*)]`
  call site is a finding unless it is `--color-accent-2-700`/`-800`/`-900` or
  already in `pairings`.

## scripts/lib/android-version.mjs (monotonic version/build numbers need a retry tiebreaker, and `GITHUB_RUN_ATTEMPT` only tells apart retries of *one* run)

- A scheme whose whole job is "always higher than the last upload" has to
  stay higher across a *retry* of the same upload, not just across real
  time: `defaultVersionCode` was originally plain hours-since-epoch, so
  GitHub's own "Re-run failed jobs" on a failed `android-release` recomputed
  the identical versionCode within the same clock hour — failing
  deterministically on exactly the retry the scheme exists to make reliable
  (issue #310's review, finding `t1`). The first fix folded in
  `GITHUB_RUN_ATTEMPT` (1 on the first try) as a sub-hour tiebreaker, but
  that only distinguishes retries of the *same* workflow run — a second,
  separate `v*` tag pushed a few minutes later is a fresh run, whose
  `GITHUB_RUN_ATTEMPT` is back at 1, so it still landed in the same hour
  bucket and still collided (`t1`, round 2: the reviewer caught that the fix
  covered only the "re-run" half of the finding, not the "second tag" half).
  Fixed properly by narrowing the bucket to the minute instead of the hour,
  so two pushes "minutes apart" almost always fall in different buckets
  regardless of `GITHUB_RUN_ATTEMPT`; two runs starting in the exact same
  calendar minute would still collide, accepted as unreachable at this
  project's release cadence (a human pushing tags) rather than solved.
  Check any future monotonic version/build-number default the same way:
  does retrying the exact job that produced it produce a strictly higher
  number, *and* does a second, independent run a short time later also
  produce one — a counter that only reacts to one of the two is still
  broken. The iOS build-number scheme (`ios/scripts/testflight.sh:50`,
  `date -u +%Y%m%d%H%M`) has the opposite problem — it already overflows
  `versionCode`'s Int range and Play's 2100000000 ceiling — so don't copy it
  as a model for a new scheme without checking the ceiling too.

## src/components/AppInstallBanner.tsx (install CTA touch target)

- The install CTA anchor had `min-h-[36px]` instead of `min-h-touch`
  (issue #319), under the 44px touch-target minimum (`DESIGN.md`: "at
  least 44px tall and wide … on every tappable thing"), while the dismiss
  button three lines below already used `min-h-touch min-w-touch`
  correctly. Fixed to `min-h-touch`; `min-w-touch` wasn't needed here since
  the CTA always renders a text label with its own horizontal padding, so
  it can't collapse to an icon-only hit area the way the cases below did.
  The same literal `min-h-[36px]` class was found still live in
  `ShowDetailsForm.tsx`'s station-topic tag-picker buttons — a fourth
  occurrence of the pattern this file already tracks three times over
  (`AudienceRows` invite chip, `AddToCalendar` trigger,
  `SiteHeader`/`NocturneShell` brand link), filed and fixed as issue #322
  (its own note is below, under `src/components/ShowDetailsForm.tsx
  (tag-picker touch target)`). Check for every remaining
  `min-h-[36px]`/hand-rolled sub-44px class across the repo, not just the
  one call site an issue happens to report.

## src/app/api/spaces/[id]/route.ts and src/app/api/spaces/[id]/join/route.ts (issue #331 audience gate: reads, not just joins)

- `GET /api/spaces/[id]` resolved a restricted ("followers"/"following"/
  "invited") show by id or slug and returned its full record — title,
  description, host, `isLive` — to any caller at all, with no audience
  check, even though the join route right next to it (same file pair,
  `join/route.ts`'s own comment: "Match the behaviour of GET
  /api/spaces/[id]") already gated who may actually join. `isSpaceVisible`
  (`src/lib/spaces.ts`) existed for exactly this and nothing called it
  (issue #331's own review, finding `t3`). Fixed by reusing the join
  route's own `canJoinRestrictedSpace` gate in GET too — host, or a viewer
  who clears the gate, sees the record; everyone else gets the same 404 a
  nonexistent show would, so a restricted show's existence isn't
  distinguishable from "not found" either. Any future read of a Space by
  id/slug (a new route, an RSC page) needs this same check, not just
  join/listing/search — `isSpaceVisible` alone is not enough for a
  non-host *authorized* viewer (a follower, or an invitee), since it treats
  every non-host as unauthorized; what GET needed was the join route's own
  per-viewer gate, not the listing-only visibility check.
- Restricting an already-live show's audience (PATCH) only blocked *future*
  joins — anyone already admitted while the show was public (or under a
  looser mode) kept full room access indefinitely, with no equivalent of
  `blockFromSpace`/`kickFromSpace`'s (`src/lib/stage.ts`) immediate
  `removeParticipant` on a permission change (issue #331's own review,
  finding `t4`). Fixed by re-running the new gate against everyone
  currently in the LiveKit room right after the PATCH that tightens
  `audience` or edits the invite list, evicting (via `kickFromSpace`, so it
  also clears their `StageSpeaker`/`StageInvite` rows the same way a host
  block does) anyone who isn't the host and doesn't clear the new gate —
  an anonymous identity never clears it, so it's always evicted too. Any
  future per-viewer permission tightened on a *live* room (not just
  `audience`) should check whether it needs the same "evict who's already
  in, not just gate who joins next" treatment.
- The live route's "start" action already skips `publishLiveStatus` for a
  restricted show (the public `app.bsky.actor.status` banner would
  otherwise advertise a room meant to be kept off a public listing), but
  the PATCH handler's own title-republish path (same file, triggered by
  editing the title of an already-live show) published it unconditionally,
  with no `isRestrictedAudience` check of its own — so renaming a live
  restricted show would still post the public banner the live route was
  careful to avoid (issue #331's own review, finding `t6`). Every call site
  that publishes `app.bsky.actor.status` (or anything else public on the
  host's own Bluesky repo) for a show needs this same
  `isRestrictedAudience(space.audience)` guard — check for a new one before
  assuming only the live route's "start" action needs it.
- The gate also has to reach a show's *recordings*, not just the live show
  itself (issue #679): publishing a restricted show's recording as a
  podcast episode, all three podcast feeds (`getPublishedEpisodesForHost`/
  `ForSpace`/`ForFollowedHosts`, `src/lib/recording.ts`) and the stable
  `/api/recordings/[id]/audio` enclosure URL had no `audience` check at
  all, each leaking a restricted show's title, description or audio past
  the same gate `GET /api/spaces/[id]` enforces. Fixed the same way: the
  feed queries filter to `audience: "public"`, publishing 403s outright for
  a restricted show (unpublishing stays allowed, for an episode published
  before the show turned restricted), and the audio route reuses
  `canJoinRestrictedSpace`. The per-show feed route
  (`src/app/podcast/[handle]/show/[id]/feed.xml/route.ts`) needed its own
  fix even after the episode query was filtered: it still served the
  show's title/description/host at 200 for anyone who knew the id, since it
  checked only `podcastFeedEnabled`, not `isRestrictedAudience` — a
  podcatcher has no session to clear the gate with, so that route 404s a
  restricted show outright rather than trying to gate it per-viewer. A
  tightened gate on Space data doesn't automatically reach the host-facing
  UI that depends on it either: `HostedShowCard.tsx`'s "Publish episode"
  button and "Published to feed"/feed-URL affordances were left showing
  success for a restricted show after this fix made the server refuse it
  (follow-up issue, not fixed here) — check a new audience check here
  against both directions, not just the server route it sits in. Issue #685
  fixed the `/me` page side of that (the publish lock and the "not in any
  feed" caption, `HostedShowCard.tsx`), and #692 closed the gate's second
  mirror surface: `src/app/show/[id]/layout.tsx`'s `generateMetadata` used
  to emit `alternates.types['application/rss+xml']` from
  `space.podcastFeedUrl` whenever the feed was enabled, with no
  `isRestrictedAudience` check, so a restricted show's public page
  advertised a feed URL to crawlers and podcatchers that the feed route
  itself 404s (not a leak, but a false claim); it now advertises the feed
  only for a public-audience show. A new audience check needs to look at
  every place a feed or recording URL is handed out, not just the feed
  queries and the host-facing card.
- Any field that changes *where a recording ends up* needs an in-room
  consequence, not just host-facing copy on `/me` (issue #923's `saveToPds`
  was the first such field): the people on stage must be able to find out
  before their voices are copied. Either broadcast the field in the
  `space_updated` data message and show it in the room, or refuse to change
  it while the show is live — `saveToPds` takes the latter (it can only be
  switched on while off air, and can always be switched off). Check any new
  "where does this recording go" field for the same.

## src/app/api/spaces/[id]/cohosts/route.ts (audience/block gate on the co-host roster)

- When you add the audience/block gate to a route's `GET`, check its `POST`
  verbs too, not just the verb the issue named (issue #761's review, finding
  `t1`). The GET was gated but the POST still resolved the space and
  dispatched ungated, so a signed-in viewer posting `{action:'invite'}` to a
  restricted show got `403 forbidden` (show exists) where a nonexistent id
  gives `404 not_found` — the same existence oracle #761 closed on the GET.
  The fix gates only the owner-only actions (`invite`, `remove`) with
  `canAccessSpace`; the self-service actions (`accept`/`decline`/`leave`) must
  stay ungated because the invitee of a restricted show may not clear the
  audience gate. Any future route that gains an audience/block gate on its
  read path needs the same sweep of its write verbs.
- The GET's gate must let a *show host* through, not just the owner: an
  accepted co-host of a restricted show who does not clear the audience gate
  must still see the roster this route exists for (issue #761's review,
  finding `t2`). The gate is therefore `canAccessSpace(space, viewer) OR
  (not blocked AND isShowHost(space, viewer))`, where `isShowHost` (owner OR
  accepted co-host) mirrors the join route (`src/app/api/spaces/[id]/join/
  route.ts`). Do not "simplify" this back to a bare `canAccessSpace`: that
  would 404 an accepted co-host who is not on the audience list, locking the
  co-host out of the very roster the route serves, while the join route still
  lets them in — an asymmetry the join route's own `isShowHost` exemption
  exists to avoid. A blocked co-host is still refused (the `isBlocked` check
  runs before the `isShowHost` exemption), matching the join route's
  block-first ordering.

## src/components/SiteHeaderServer.tsx (importing a dynamic-API component silently converts a static page)

- `cookies()` (and anything that transitively calls it, like
  `getCurrentUser()`) is a Next.js dynamic API: using it anywhere in a
  route's render tree opts the whole route out of static generation, with
  no lint, type or test failure to flag it. Issue #359 pointed
  `src/app/about/page.tsx`, `src/app/downloads/page.tsx` and
  `src/app/privacy/page.tsx` at this file instead of the unseeded
  `SiteHeader` — the only three of the twelve pages rendering `<SiteHeader
  />` that had no `getCurrentUser()`/`force-dynamic` of their own already —
  converting them from build-time-prerendered to per-request dynamic, each
  now also running a `getCurrentUser()` D1 lookup for a signed-in visitor.
  `about/page.tsx`'s own header comment calls it a "Static about page"
  (#211) and `privacy/page.tsx`'s calls out that it must stay reachable for
  Play Console / App Store Connect review — accepted here since the two
  calls are mutually exclusive per request (`getCurrentUser` only touches
  D1 once a session cookie is present) and the call is wrapped
  (`.catch(() => null)`) so a session/DB failure degrades to the unseeded
  client fetch instead of 500ing the page. Check any future caller of this
  file (or of `getCurrentUser`/`cookies()`/`headers()` directly) against
  the page's own header comment for a "static"/"stable" claim before
  assuming a shared-component swap is free, and keep it wrapped so a
  failure degrades rather than crashes.

## src/app/api/auth/bluesky/callback/route.ts (classifying a cancelled sign-in)

- Don't classify an OAuth callback failure from anything in the request
  itself — not the raw query string, and not the thrown error's own
  `.message` either, since both are ultimately built from the same
  attacker-controlled input. Issue #348's first draft treated any callback
  failure as a benign "visitor clicked Cancel" (logged at `warn`, redirected
  to `/login?cancelled=1`) whenever the request carried `?error=`; round 1 of
  security review caught that `@atproto/oauth-client`'s `callback()`
  validates `state` against its store *before* it ever looks at the error
  param, so a forged/replayed `state` throws "Unknown authorization session"
  regardless of `error=`. The second draft tried matching the thrown
  `OAuthCallbackError`'s `.message` against what the library's default
  construction would produce from `error_description` — still broken
  (round 2): that "Unknown authorization session" message embeds the
  request's own `state` value, so an attacker can craft `error_description`
  to reproduce it exactly and collide with the check. Fixed by checking our
  own `OAuthState` row for the `state` param *before* calling `callback()`
  (which deletes it on first use) — only a `state` this app actually issued
  via `authorize()` and hasn't consumed yet counts as a genuine
  cancellation, which an attacker cannot forge since it's never reflected
  back to them. Any future "is this failure the user's own choice"
  classification needs a signal the requester doesn't control, not string
  matching on the request or on an error built from it.

## src/lib/recording.ts (getPublishedEpisodesForFollowedHosts: a chunked *read* with orderBy+take needs a merge-resort-recap, not just batching)

- Every bind-limit fix this file's siblings describe (`src/lib/host-follows.ts,
  src/lib/show-follows.ts and src/lib/push.ts`, `src/lib/audience.ts`) chunks a
  *write* (`updateMany`/`createMany`), where the chunks' order never matters:
  each batch commits independently and nothing downstream cares which batch a
  row came from. `getPublishedEpisodesForFollowedHosts` is the first chunked
  *read* carrying its own `orderBy: { startedAt: 'desc' }` and `take:
  FOLLOWING_FEED_EPISODE_LIMIT` — issue #355's reproduction (a demo user given
  120 `HostFollow` rows, since the Bluesky-follow import has no cap, issue
  #240) hit D1's 98-bind-parameter limit here (Prisma `P2029`) the same way
  #325/#326 did for host-follows.ts, 500ing `GET /api/me` and reading as
  signed out everywhere. Simply chunking the `hostDid: { in: … }` filter with
  `chunk()`/`BIND_CHUNK_SIZE` and concatenating each chunk's rows would be
  wrong here: each chunk's own `take` only caps *that chunk's* top N, so the
  concatenated list is sorted within each chunk but not across them, and
  truncating it at `FOLLOWING_FEED_EPISODE_LIMIT` could drop a newer episode
  from a later chunk in favor of an older one from an earlier chunk. The fix
  keeps each chunk's own `take: FOLLOWING_FEED_EPISODE_LIMIT` (provably
  enough — no single chunk can ever contribute more than the final cap's
  worth of rows to the true global top-N), then merges every chunk's rows,
  re-sorts the merged list by `startedAt` descending, and re-slices to
  `FOLLOWING_FEED_EPISODE_LIMIT`. Any future chunking fix for a query that
  carries its own `orderBy`/`take` needs this same merge-resort-recap step,
  not just the batch-and-concatenate shape that's correct for an unordered
  write.
- Issue #712 found that Prisma's query compiler now auto-chunks a plain
  `findMany({ in: })` under D1's bind limit on its own. That doesn't make
  this file's `chunk()` call redundant the way it does for a plain fan-out
  read (`host-follows.ts`, `users.ts`, `plans.ts`): the chunking here is load-
  bearing for the merge-resort-recap correctness above regardless of what
  the compiler does at the bind-limit layer, since each chunk's own `take`
  is what bounds how many rows any one chunk can contribute to the final
  top-N. Don't reclassify this call site as "belt-and-suspenders" insurance
  against a Prisma downgrade — removing it changes the result, not just the
  risk of a `P2029`.

## .github/workflows/ci.yml (the e2e job)

- `room.spec.ts`'s first test pays a cold-route-compile-plus-first-LiveKit-
  call cost inside its own 15s `expect()` budget, the same cost
  `deploy.yml`'s `ios-tests` job warms up explicitly (`/api/spaces/
  demo_space_1` and its join route) before XCTest boots (issue #212). A CI
  step here could do the same — start `pnpm dev` itself, curl-warm, and let
  `playwright.config.ts`'s `reuseExistingServer: true` pick it up with no
  port collision — but `playwright.config.ts`'s `retries: process.env.CI ?
  2 : 0` is simpler and was chosen instead: a retry hits the route already
  compiled from the failed attempt. If retries ever stop being enough
  (flakes that don't clear on a second try), reach for the warm-up step,
  not a longer timeout.
- `livekit-server:v1.13.5` is now pinned in two places with nothing tying
  them together: this job's `Start LiveKit` step and
  `.discobox/services/20-livekit.sh`'s `IMAGE=`. A version bump to one is
  silently untested against the other. Check both when bumping either.
- The `.env.local` dev-only heredoc (`SESSION_SECRET`, `LIVEKIT_*`) is now a
  third verbatim copy: `.discobox/scripts/pre-harness`, `deploy.yml`'s
  `ios-tests` job, and this job. Harmless while all three agree, but a
  fourth copy or a drift between them won't be caught by anything — check
  all three before changing one.

## src/lib/fcm.ts (isUnregistered needs the structured FcmError, not a bare status)

- A plain HTTP 404 from `POST /v1/projects/{project_id}/messages:send` is
  not proof the device token is dead — a wrong or stale project id in
  `FIREBASE_SERVICE_ACCOUNT_JSON` 404s on every single send through that
  endpoint too, and that response carries no FcmError at all. `sendToDevice`
  (`src/lib/push.ts`) wires an `'unregistered'` outcome straight to
  `prisma.deviceToken.deleteMany`, with none of `'failed'`'s 5-strikes
  grace period (`bumpDeviceFailure`, `PUSH_MAX_FAILURES`) — so trusting the
  bare status code would wipe every `DeviceToken` row on the first push
  fan-out after a config typo, silently. Only the structured
  `error.details[].errorCode === 'UNREGISTERED'` the v1 API documents for a
  dead token (https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode)
  is trusted; a bare 404 with no such detail is `'failed'` like any other
  rejection. Check any future change to `isUnregistered()` keeps requiring
  that structured detail rather than reaching for the HTTP status as a
  shortcut.

## src/components/ActiveRoomProvider.tsx (a backgrounded host keeps publishing — deliberate, not a gap)

- `disconnectOnPageLeave: false` (issue #382) applies to every `join()`,
  host included: a host who backgrounds the app now keeps publishing their
  mic, with no auto-mute and no on-screen indicator (`PersistentShowBar`
  only renders in the foreground). That is the owner's explicit decision on
  #382 ("yes, if a host switches apps their audio should not be muted"),
  not an oversight. Before this fix, backgrounding happened to mute a host
  by disconnecting the whole room; don't reach for that as a safety net
  again — a host-side auto-mute-on-background needs a fresh owner decision,
  not a revert of this fix.

## src/components/ActiveRoomProvider.tsx (the `freeze` listener is page-wide, and `startAudio()` fights the mute)

- The provider's own `window.addEventListener('freeze', ...)` calls
  `stopImmediatePropagation()` to stop livekit-client's own freeze-driven
  disconnect (issue #382). That suppresses the `freeze` event for the
  *entire page* for as long as the provider is mounted — always — not just
  for LiveKit's listener. Any future `window.addEventListener('freeze', ...)`
  added elsewhere in the app would silently never fire; there is none today,
  but check again before adding one.
- `room.startAudio()` (livekit-client) unconditionally sets every attached
  remote-audio element's `.muted` back to `false` and plays it, with no
  awareness of this app's own mute state. The foreground-recovery effect
  that calls it on `visibilitychange` must gate on the current `muted` ref
  first, or it silently un-mutes a listener who muted from the lock screen
  the next time they background and foreground the tab. Any other code path
  that calls `room.startAudio()` needs the same guard.
- `<RoomAudioRenderer muted={muted} />` (`@livekit/components-react`) isn't
  a purely local mute either: its `muted` prop is documented `@alpha` on
  its own public type ("the server will stop sending audio track data to
  the client"), and under the hood it calls
  `RemoteTrackPublication.setEnabled(!muted)` per track — a signal message
  to the SFU, not an instant toggle. Unmuting from the lock screen has a
  resubscribe round trip before sound resumes; that's accepted as the
  bandwidth-correct behaviour for a backgrounded listener, not a bug, but a
  future change shouldn't assume muting this way is instant.

## android/app/src/main/res/drawable(-night)/ic_splash_monogram.xml (brand red must come from globals.css, not another drawable)

- `ic_launcher_foreground.xml` and `colors.xml`'s `brand_red` now match
  `src/app/globals.css`'s `--brand-red` (`#E32231`, issue #413); before that
  fix they'd drifted to an older Rebel Red (`#E63946`) that
  `ic_splash_monogram.xml` (issue #352) inherited by copying
  `ic_launcher_foreground.xml`'s geometry. Nothing keeps Android's
  hand-authored hex values in sync with `globals.css` automatically, so any
  new Android mark asset — copied from an existing drawable or not — must
  take red from `globals.css`'s current `--brand-red`, never from another
  Android resource file, which can itself have drifted.

## android/app/src/main/res/values-v31/themes.xml (splash animated icon has no reduce-motion path)

- `windowSplashScreenAnimatedIcon` has no OS hook in the theme XML to skip
  the animation when the user has animations disabled — a theme can't
  branch on `Settings.Global` animation scales or `AccessibilityManager
  .areAnimationsDisabled()`. **Resolved in issue #428**: confirmed on an API
  35 emulator that the system itself already skips playing the AVD when
  `Settings.Global.ANIMATOR_DURATION_SCALE` is 0 (the same signal
  `isReduceMotionEnabled()`, `ui/Common.kt`, reads) and renders
  `ic_splash_monogram.xml`'s settled end frame instead — so no app-side
  check (`installSplashScreen()`/`setAnimatedIconIcon`, or gating the theme
  attribute itself) is needed for this asset. Before assuming the same of
  a *new* splash/launch-time animated asset, re-check on a device or
  emulator rather than relying on this note: nothing here is a documented
  platform guarantee, only an observed result.

## src/components/ActiveRoomProvider.tsx (useActiveRoomOptional is a test convenience, not a production fallback)

- `useActiveRoomOptional()` returns `null` outside a provider so SiteHeader,
  StartShowButton, CreateSpaceForm and BottomControlBar can each render
  standalone in their own unit tests. In production every one of them is
  always inside the root `ActiveRoomProvider` (`src/app/layout.tsx` wraps
  the whole app) — the `null` branch never actually runs there. That's a
  deliberate trade: `useActiveRoom()` (throws outside a provider) stays the
  one to reach for in any new code that isn't a leaf component needing a
  bare unit test, so a missing provider stays loud. Don't add a new
  `useXOptional` pattern to make a test easier before checking whether
  wrapping that test's own render in the real provider is the smaller
  change — it usually is, once there's more than a line or two of
  provider-shaped state to fake.

## android/.../ui/ShowScreen.kt and ios/Rabble/Views/ShowView.swift (a join button inside the idle/failed branch never needs its own busy label)

- Both files gate their whole room panel on the outer room state
  (`when (room) { RoomState.Idle, is RoomState.Failed -> … RoomState.Joining ->
  … }` in `ShowScreen.kt`; `switch` on `.idle`/`.failed` vs `.joining` vs
  `.connected` in `ShowView.swift`'s parent), and `joinShow()`/`model.joinShow()`
  sets that state to `.joining` synchronously as its very first line, before
  any suspend/async work starts. So any button rendered inside the
  idle/failed branch is gone — the whole branch is replaced by the
  `.joining` branch's `"Connecting…"`/`status_connecting_ellipsis` text —
  before a second real tap could ever land on it; a per-button `enabled =
  room != RoomState.Joining` / `.disabled(model.room.isJoining)` guard inside
  that branch can never actually evaluate true, and the "Opening…"/"Joining…"
  label it guards never renders. The host's "Open the studio" button
  (`ShowScreen.kt` around the claim-host block, `ShowView.swift`'s matching
  button) already carries this exact dead pattern; issue #396's review raised
  it again against the new off-air Join button before confirming it was
  copying dead code, not missing real busy-state coverage. The panel's actual
  busy feedback — satisfying the `mobile-apps` skill's documented "'Connecting…'
  while joining" convention — is the branch swap itself, which needs no
  per-button label. Before adding a disabled/busy state to a button in this
  branch, check whether the outer branch switch already makes it
  unreachable; don't copy the existing dead pattern as if it were live.

## android/.../RoomHolder.kt (an old Room instance's own Disconnected can outlive its collector)

- `RoomHolder` owns the LiveKit `Room` connection at application scope
  (issue #398) and swaps to a new `Room` instance on a call-mode change or a
  `stage()` reconnect: the old room is disconnected and released, then a new
  one is created and a new `events.collect` is started on it. LiveKit does
  not guarantee the old room's own `RoomEvent.Disconnected` is dispatched
  before that swap finishes — it can still arrive after the new collector is
  installed. Acting on it unconditionally tore down the session that had
  just replaced it. `startEventCollection` now ignores a `Disconnected`
  event unless `lkRoom === room` (the instance the collector was started
  for is still the one the holder currently tracks). Any future direct
  `room.events.collect` on a `Room` this holder can later replace needs the
  same identity check before acting on `Disconnected`, not just this one.

## android/.../RoomHolder.kt and ui/ShowScreen.kt (a holder-bound suspend call must run in the holder's own scope, not a screen's)

- `RoomHolder` outlives any one `ShowScreen` composable (issue #398), but
  `setOnAir` used to be a `suspend fun` awaited from `ShowScreen`'s own
  `rememberCoroutineScope` — cancellable by navigating away, which the move
  to an application-scoped holder was specifically meant to stop mattering.
  Its `catch (e: Exception)` also swallowed `CancellationException`, the
  same shape `android/.../ui/HomeScreen.kt (debounced search: don't swallow
  CancellationException)` above already bans, just reintroduced on a
  holder-bound call instead of a `LaunchedEffect`. Fixed by making
  `RoomHolder.setOnAir` a plain `fun` that launches in the holder's own
  `scope`, rethrows `CancellationException`, and reports its result back to
  whichever screen is mounted through the `onShowUpdated` callback. Any
  future method added to `RoomHolder` that calls the API and updates
  `RoomState` needs the same shape — launch in the holder's own scope, never
  `suspend` for a screen to await — and a screen wrapper around it should
  never be a `scope.launch { try { ... } catch (e: Exception) { ... } }`
  around a holder call; that pattern is the holder's job now, not the
  screen's.

## android/.../RoomHolder.kt (a single app-wide callback slot must still be gated by showId)

- `RoomHolder`'s cosmetic callbacks (`onShowPatch`, `onReaction`,
  `onShowUpdated`) were plain public vars that `ShowScreen` set in its
  `DisposableEffect(Unit)` and nulled on dispose, with no check that the
  showId they were registered for was the one the holder was actually
  connected to. The `RoomState` the UI reads is already filtered by showId
  (issue #398, t6), but this callback path bypassed that filter entirely: a
  screen mounted for show B, while the holder was still connected to show
  A (the window between B mounting and B's own `joinShow()` tearing A
  down), received A's `space_updated` patch, A's reactions and A's
  `setOnAir` result, and applied them to its own, unrelated `Show`. Fixed by
  `setScreenCallbacks(showId, ...)`/`clearScreenCallbacks(showId)`, which
  store the showId the callbacks were registered for and gate every
  dispatch (`notifyShowPatch`/`notifyReaction`/`notifyShowUpdated`) on it
  matching `currentShowId`. Any future per-screen callback added to a
  holder this shape (one slot, multiple possible screens) needs the same
  showId gate at the point it is invoked, not just at the point `RoomState`
  is read.

## android/.../RoomHolder.kt and ios/.../ShowModel.swift (a data-message reaction gated on "am I a host" must not trust join.role alone)

- The `cohost_removed` gate (`shouldVerifyCohostRemoval`) decides, before the
  server-confirmed refetch, whether a `cohost_removed` data message is worth
  acting on at all. It must not key off `join.role == "host"` alone: a
  co-host who joined before their co-host invite was accepted still carries
  `role: "audience"`/`"speaker"`, yet the host UI is already shown to them —
  the UI keys off the co-host roster, not the role. Gating on `role` alone
  would silently drop such a co-host's legitimate, server-sent
  `cohost_removed`. The gate therefore ORs in the roster the way the host UI
  does — Android `coHostDids.contains(identity)` (pushed from `ShowScreen` via
  `setCoHostDids`), iOS `isHostOfShow` (hosting OR owner OR in `coHosts`) —
  mirroring the web's `isHost || role === 'host'`. Any future data-message
  reaction that decides "am I a host?" the same way must use that roster-aware
  predicate, not `join.role` alone, or it drifts from both the web guard and
  the host UI.

## src/components/ui/SignalMark.tsx (SIGNAL_OUT_MS/SIGNAL_OFF_MS mirror CSS tokens, not derived from them)

- Issue #424's deferred-navigation wait is computed in JS (`useStartShow.ts`,
  `CreateSpaceForm.tsx`'s submit, `PersistentShowBar.tsx`'s Leave), which
  can't read a CSS custom property without laying out an element first, so
  `SIGNAL_OUT_MS`/`SIGNAL_OFF_MS` duplicate `globals.css`'s
  `--duration-signal-out`/`--duration-signal-off` as plain numbers, held
  together only by a "keep in sync" comment (review round 1, `design-system`
  reviewer). If the two drift, DESIGN.md's own claim — "navigation waits
  only for the arc's remaining time, capped at signal-out's own duration" —
  silently breaks: either the page navigates mid-arc (JS constant too
  small) or waits past a motion nobody is still watching (JS constant too
  large). `tests/design/action-motion.test.tsx` now asserts the two actually
  match, by parsing the real `globals.css` the same way its other cases do;
  any future change to either the CSS duration or the JS constant that
  leaves the other behind fails that test.

## src/app/globals.css (a composite custom property can only see overrides made on the element it is declared on)

- A `var()` inside a custom property is substituted at computed-value time
  on the element that **declares** it, not where it is used. Issue #585's
  first cut put `--ring-plan-dj: … calc(var(--plan-ring-inset) + 1.5px) …`
  on `:root` and set `--plan-ring-inset` inline on the avatar; the token's
  value was already resolved against `:root`'s own `0px` and inherited down
  frozen, so every plan ring drew at inset 0 — underneath the state ring
  that the avatar, a descendant, then painted over. A speaking DJ's ring was
  invisible (review round 1, `reviewer`, verified in Chromium). Dark mode
  worked and hid the problem, because `:root[data-theme="dark"]` is the same
  element the tokens are declared on. **A token that has to resolve a value
  set further down the tree must be an ordinary property in a rule, not a
  composite custom property**: `.plan-ring[data-plan-badge='dj'] {
  box-shadow: … }` resolves the inset on the element the rule matches.
  Neither happy-dom nor jsdom computes `var()`, so no render test can see
  this; `tests/components/plan-ring.test.tsx` instead asserts against
  `globals.css`'s text that `--plan-ring-inset` never appears inside another
  custom property. Same shape of trap as the SignalMark note above: a CSS
  claim no unit test can check.

## src/components/ui/PlanRing.tsx (a ring well is padding, and padding has to be derived from the ring it reserves)

- Box-shadow spreads are absolute, so a ring passed `inset` reaches
  `inset + band` from the avatar's edge. A fixed Tailwind pad (`p-1`, 4px)
  against a band landing at `inset + 4px` means the ring escapes its own
  well at every call site, and the one surface where it fit only fit because
  that call site happened to add its own `p-1` the primitive could not see
  (review round 1, `design-system`). **Derive the well from the ring's own
  geometry** and keep `RING_REACH_PX` equal to the largest spread in
  `.plan-ring[data-plan-badge]`; two hand-matched numbers in two files drift
  with nothing failing.
- **Derive it from what the surface can draw, not from what it is drawing.**
  The first fix above fed the live `inset` to the padding, and on the stage
  `inset` follows LiveKit's voice-activity flag: the well then flipped
  6px↔7px on every utterance, and `speakers-grid` stretches its row to the
  tallest card, so one person talking raised every tile in the row and
  pushed the page below it down for the length of a conversation (review
  round 2, `design-system` — a regression introduced by the round-1 fix).
  Hence `reserve`, separate from `inset`: a reservation that changes is not
  a reservation. A test that compares two *badges* at one inset is blind to
  this; compare the same badge across the surface's two states.
- The same split is what keeps a list level when its members differ: the
  bubbles row reserves 2 for everyone because the local "you" bubble draws
  `ring-2` while the rest draw `ring-1`.
- The `inset` is the width of the avatar's **actual** ring, read off its
  class — `0` when it draws none. A value larger than the real ring shows a
  band of the backdrop between the two rings, which is the "paper gap" the
  accepted design rejected; the default is 0 so a forgotten call site draws
  flush rather than gapped.
- The well is padding on a wrapper, and **padding on a wrapper is not hit
  area**. Where the avatar is the tappable thing, the button goes outside
  the ring and carries `min-h-touch min-w-touch` itself (`UserMenu.tsx`), or
  the trigger silently stays 36px. Assert both dimensions in the regression
  test, not just the height — see the SiteHeader/NocturneShell note.
- Any tile in a list that also holds ringed avatars needs the same well even
  when it is not a person, or it drops off the line — **and the line is a
  different one in each list**: the bubbles row is `items-end` so it is the
  bottom of the circle, the audience rows are horizontal so it is the
  avatar's left edge, and the stage grid's tiles are columns so it is the
  *top* of the circle, set by the wrapper's padding. Enumerate the list's
  tiles, don't pattern-match on the ones that look like avatars: issue #585
  caught `MusicRow`, missed all three `ShareEntry` variants in round 1, and
  in round 2 regressed `MusicCard` — which had lined up with `SpeakerCard`
  on main only because both wrapped their circle in `p-1`, so removing
  SpeakerCard's in favour of the derived well moved one and not the other.
  The stage grid holds four kinds of tile (`SpeakerCard`, `ShareEntry`'s
  stage variant, `MusicCard`, `StageInviteEntry`); all four reserve the
  same well now, each putting the top of its circle the same distance below
  the top of its card (20px at `p-3`, 24px at `sm:p-4` — they move
  together, which is the point; neither number is fixed).
- **`MusicCard` holds that line only because its `<audio>` generates no
  box.** It is the one stage tile with a child before its body, sitting
  directly in a `flex-col gap-3` card, and Tailwind's preflight sets
  `audio { display: block }` — which would make it a zero-height flex item
  and push the whole column 12px down. It doesn't, because the UA's
  `audio:not([controls]) { display: none }` is marked `!important` in Blink
  and so beats author CSS — including author `!important`, which is the
  check that distinguishes this from an ordinary specificity win (review
  round 4, `design-system` measured the outcome; the cascade reading was
  then confirmed in Chromium: an `audio` under both `display: block` and
  `display: block !important` still computes `none`, while the same element
  with `controls` gets a 54px box). So the trap is `controls`, and only
  `controls`: give that element the attribute and the tile drops out of the
  row this bullet exists to keep straight — 86px instead of 20px where it
  sits now, the 54px box plus the card's `gap-3`, or 54px plus the body's
  `gap-2` if it were moved inside `music-card-body`. *Where* it sits is not
  part of the trap, because the UA rule keys on the attribute and not on the
  tree: with no `controls` the circle's top is 20px before the body, inside
  the body, or with no `<audio>` at all (review round 5, `reviewer`, who
  caught this bullet claiming otherwise). Nothing is wrong today; this is
  the trap for whoever touches it.

## src/app/api/spaces/[id]/join/route.ts (the plan badge has three resolvers, and a disagreement between them is a leak)

- Issue #585's badge is resolved in three places: `planBadgeFor` (one did),
  `planBadgesFor` (bulk, for listings and rosters), and — since the join
  path was flattened to stop re-reading the caller's `User` row — inline in
  this route, which calls `resolvePlan` itself with the row it already
  fetched. The first two cannot disagree, because the bulk one delegates to
  the same `resolvePlan`; the inline one is hand-wired and can. **Treat a
  difference between any two of them as a security bug, not a display one**:
  an admin holding no paid plan reads as `producer` everywhere precisely so
  that no avatar reveals who is on `ADMIN_DIDS` (the half of #529 this must
  not reopen), and a ring that appears on `/api/users` but not on that
  person's own join response is exactly the cross-surface difference that
  identifies them.
- Two edits break it silently and neither fails a type check (review round
  2, `security`): dropping the concurrent `subscriptionPlanFor` call to save
  a round-trip, since `null` is a valid `subscriptionPlan`; and
  `resolvePlan` later growing an input the other two call sites pass and
  this one doesn't. `tests/api/join.test.ts`'s `planBadge` block therefore
  pins this surface's own answers for an admin and for a subscriber, the
  same pair `tests/lib/plans.test.ts` pins for the helper — keep both in
  step if a fourth resolver ever appears, and prefer giving it `resolvePlan`
  over a fresh query.

## src/components/SpaceRoom.tsx (the viewer's own badge comes from their join response, and `mergedProfiles` is what makes that true)

- `mergedProfiles` spreads `{ ...profiles, ...seededProfiles }`, so for the
  local identity the seeded object — built from the `planBadge`,
  `handle`, `displayName` and `avatarUrl` **props**, i.e. this person's own
  join response — wins over anything `/api/users` returned. The
  `current.X ?? seeded.X` lines below that spread read like a precedence
  but are not one: `current` *is* `seeded` whenever `seeded` exists, so
  each resolves to the seeded value. **Don't "fix" that by preferring
  `profiles`**: it would point the viewer's own ring at the bulk oracle
  instead of their own join response, which is the cross-surface
  difference the join-route note above calls a security bug, not a display
  one (review round 7, `reviewer`).
- The consequence for tests is the trap worth remembering: a test that
  renders `SpaceRoom` with no `handle`/`planBadge` props leaves
  `seededProfiles` empty, and then the ring *does* come from the
  `/api/users` stub — green on a path the app never takes for this avatar.
  The nav-avatar tests therefore pass the badge as a prop and have the
  stub answer with the **opposite** badge, so repointing the component at
  the oracle fails them. Keep that shape for anything asserting the local
  user's own profile fields.
- The anonymous case is the only one here where a defect shows *someone
  else's* tier rather than dropping a ring. Two things stop it, and a test
  should hold both: `useResolvedProfiles` filters `isAnonymousIdentity`
  out before building the request, and `localResolved` is an exact lookup
  on `identity` with no fallback. Assert the request as well as the pixel
  — against an empty stub, "resolved nothing" and "resolved the wrong
  person" are indistinguishable (review round 7, `security`).

## src/app/me/page.tsx and src/app/api/me/shows/route.ts (/me has two renderers)

- The account screen is rendered twice from different code: the web page
  builds it server-side, and the native apps read `GET /api/me/shows`. A
  field added to one is only half the change — issue #585 resolved plan
  rings on the page and left the route returning the raw Prisma host row, so
  the same list of hosts would have been ringed on the web and bare in the
  apps (review round 1, `reviewer`). **Change both, and keep the shared
  display fields required rather than optional** in `JoinedShowView`, so
  the type catches the next one.
- The one deliberate exception to "keep shared display fields required" is
  `HostedShowCard`'s `downloadCount` (per episode) and `downloadTotal`
  (per show): both are optional with a zero default on purpose. Unlike a
  `JoinedShowView` field, where a missing value means a renderer bug, a
  download count of zero is a *real* value — a show or episode can
  genuinely have had no downloads yet — so `0` is the correct default, not a
  "caller forgot to wire it" sentinel. The card also gates the stat on
  `> 0`, so an unwired value degrades to "no stat shown" rather than a
  misleading "0 downloads". If you add another count to this card, make it
  required (like `JoinedShowView`) unless zero is a genuine value, in which
  case keep it optional-with-zero-default like these.

## src/app/api/users/route.ts (a display field here is a bulk oracle for every DID a caller can name)

- This route takes up to 100 caller-supplied DIDs per call, has no rate
  limit, and resolves people the caller shares no room, show or follow with.
  Any field added to its response is therefore enumerable for arbitrary
  accounts, not just for the avatar in front of the viewer — issue #585's
  `planBadge` makes a listener's paid tier queryable where it was previously
  visible nowhere (review round 1, `security`; accepted under the owner's
  "a person's paid tier is fine to see"). **Before adding a field here, ask
  what it discloses in bulk, not what it shows on one avatar.** In
  particular the design's reasoning that anonymous listeners get no rings
  depends on this route being `requireUser`-gated: dropping that gate — the
  obvious way to ring avatars for signed-out viewers — or raising
  `MAX_IDENTITIES` turns it into an unauthenticated subscriber-status
  oracle.

## tests/design/contrast.test.ts (a non-text boundary that carries meaning needs its own 3:1 pairing)

- That test is text-only by its own header, so a boundary doing semantic
  work — the plan ring (#585) — had its whole WCAG 2.2 1.4.11 case living in
  two prose comments, which a brand pass moving `--color-border`,
  `--color-highlight` or `--color-accent-2` would leave wrong with a green
  suite (review round 1, `design-system`). It now has a 3:1 section. **Note
  the shape of the assertion**: the ring has two concentric edges and which
  one clears 3:1 swaps with the appearance (hairline-on-band in light, since
  neither accent clears 3:1 on cream; band-on-backdrop in dark), so the test
  asserts the *better* of the two per appearance and backdrop. Asserting
  only one edge would go green while the other broke.

## android/.../RoomHolder.kt, ios/.../ShowModel.swift (every deliberate-unmute path writes the mic preference, not just the obvious one)

- A persisted preference written on "the user deliberately toggled the
  mic" (issue #449) has more than one code path that counts as that
  action: `toggleMic()`'s own direct enable, but also
  `onMicPermissionGranted()` on Android (the deferred second half of the
  same tap, once the OS permission prompt it triggered resolves). Review
  round 1 (`reviewer`) caught that the first fix wrote the preference only
  in `toggleMic()`, leaving a host who unmutes through the permission-grant
  path (preference off, OS permission since revoked, taps mic, grants the
  prompt) to join their next show muted again despite having just chosen
  to unmute. Any future deliberate-mic-state-change path on either platform
  needs the same write, not just the one that looks like "the toggle".

## android/.../ui/ShowScreen.kt + RoomHolder.kt, ios/.../ShowModel.swift ("last one on stage" mirrors the web's `!scheduled`, not an aired-before check)

- Issue #464 matched the web's `lastOnStage` (`SpaceRoom.tsx`:
  `!scheduled && localOnStage && speakers.length <= 1`) by excluding only a
  still-`scheduled` show, not by checking whether the show has aired
  before — review round 1 (`reviewer`) caught a first draft that instead
  latched an `everAired` flag (on air, or had a session before), which
  under-warns for a show that is off air, non-scheduled, and has never
  aired: the LiveKit webhook deletes that show once its last speaker
  leaves (`webhook/route.ts`), the same as the web does, but the aired-before
  proxy said it "stays open". `(!scheduled)` is correct here only because a
  `scheduled` show can never have aired — `scheduledAt` is set once at
  creation with no reschedule path. A future reschedule feature breaking
  that invariant needs this condition revisited on all three clients.

## src/app/api/spaces/route.ts and src/app/api/spaces/[id]/route.ts (paid-plan gate: two checks, not one redundant pair)

- The paid-feature gate (`canUsePaidFeatures`, `src/lib/paid-features.ts`)
  was only consulted when a request *named* a restricted audience
  (`wantsRestricted` in `route.ts`, computed from the request body). A
  reopen (`startNow` + `spaceId`, or the untitled-default reuse) with no
  `audience` field skipped it entirely and kept reviving the show's stored
  restricted audience; a PATCH that only edited `inviteDids` skipped it the
  same way on an already-`invited` show (issue #515). Fixed by adding a
  second check in each route: `route.ts`'s reopen path checks the
  *existing* show's stored `audience` when the request names none, right
  before `reopenSpace` runs; `[id]/route.ts`'s PATCH checks the *effective*
  audience (`patch.audience ?? resolved.space.audience`) when `inviteDids`
  is being edited. **These are not redundant with the gates already there**
  (`wantsRestricted` in `route.ts`, `isRestrictedAudience(patch.audience)`
  in `[id]/route.ts`): those only ever look at the request body, so they
  catch a request that *names* a restricted audience; the new checks catch
  a request that *doesn't* and so would otherwise ride on a show's already-
  restricted stored state. Don't dedupe the two into one — collapsing onto
  the body-only gate reintroduces #515; collapsing onto the stored-state
  gate un-gates creation of a *new* restricted show (there's no stored
  audience yet to check). Any future per-field edit to an already-
  restricted show's gated properties needs the same "check the stored
  state too, not just what the request names" treatment.

## src/lib/weekly-show-limit.ts (raw-SQL DateTime values must go through toSqliteIso)

- Any `$queryRaw`/`$executeRaw` statement comparing or writing a DateTime
  column must bind `toSqliteIso(d)` (now `src/lib/db.ts`), never a raw `Date`:
  Prisma/D1 stores DateTime as text in that exact
  `toISOString().replace('Z', '+00:00')` format, and a bound `Date` isn't
  guaranteed to serialize to it. `claimWeeklyShowSlot`'s first draft (issue
  #531) bound raw `Date`s for both the inserted `startedAt` and the
  `windowStart` range check — caught in review before merge, since the unit
  tests mock `$executeRaw` and can't see a format mismatch. `toSqliteIso`
  was previously private to `src/lib/admin.ts`'s raw aggregate queries;
  hoisted to `src/lib/db.ts` as part of this fix so every raw-SQL call site
  shares one implementation instead of a second copy drifting from it.

## src/lib/subscriptions.ts (syncSubscription's guard has to be part of the write, not a prior read)

- `syncSubscription`'s first version (issue #534) guarded against a stale
  Stripe event with a `findUnique` read followed by an unconditional
  `upsert`. That's two separate statements: two deliveries for the same
  subscription (a retried `updated` racing a `deleted`) can both read the
  row before either writes, both pass the staleness check against the same
  pre-write snapshot, and whichever writes last wins — an in-process lock
  around the read+write only orders calls within one Worker isolate, and
  does nothing for two isolates handling the two deliveries at once (caught
  by this PR's own security audit; a first attempt shipped exactly that
  lock and called the cross-isolate gap accepted, which it is not). D1 has
  no transaction to make read-then-write atomic — same constraint as the
  `src/lib/host-follows.ts` note above — but a single `UPDATE ... WHERE
  ...` is itself atomic with no transaction needed, so the fix folds the
  guard into the `where` of a conditional `updateMany` (status not
  terminal, and for a non-terminal payload, `lastEventAt` null or not newer
  than the event): the condition is re-evaluated against whatever the row
  actually is at that statement, not an earlier read, so no isolate can act
  on a stale snapshot. `updateMany` matching zero rows is ambiguous between
  "no row yet", "a row that failed the guard" and (non-terminal payload,
  first pass) "a same-second tie": a miss there reads the row once, after
  the write has already lost rather than before it, to tell those apart —
  `create` only runs for the first two, never for a same-second redelivery
  or a row unambiguously staler than the event, which both break with no
  write at all (issue #573's security-audit fix; see the next entry). Don't
  reintroduce a lock (in-process or otherwise) in place of this — it brings
  back the exact cross-isolate gap the audit flagged — and don't wrap the
  conditional update in `prisma.$transaction`, which would not add atomicity
  here either: D1 runs it statement by statement, same as everywhere else
  in this codebase.
- An instant-equality guard (`lastEventAt <= eventCreatedAt`) is not a safe
  stand-in for "this is a redelivery": Stripe's event timestamps are
  whole-second, so two *different* events in the same second carry the
  exact same `eventCreatedAt`, and a guard that treats that equality as
  identical content lets whichever lands last silently win with no Stripe
  read — regressing #563 one layer down, and reopened a second time by its
  own fix's pass-1 write re-stamping the row to that same instant (issue
  #573's security-audit finding, on a first #573 fix that shipped exactly
  this). Same-second rows, the exact instant included, must always miss the
  guarded write and be resolved by a post-miss read comparing actual
  content (plan, status, period end, cancel flag), never by timestamp
  alone. When `syncSubscription`'s guard or its miss-handling changes, update
  this file's doc block (above `syncSubscription`) and
  `src/app/api/subscriptions/webhook/route.ts`'s header comment in the same
  commit — both described the old always-`create`-on-miss behaviour after
  the guard had already stopped doing that, which is exactly the kind of
  drift a later worker would trust without checking the code.

## src/app/api/subscriptions/checkout/route.ts (the non-Stripe guard is request-time only)

- The 409 that refuses to start a Stripe subscription when the caller
  already has an active Google Play / App Store subscription (issue #938)
  is checked only at request time, in this route. The Stripe `Subscription`
  row is not created here at all — it is created later, by the
  `customer.subscription.created` webhook via `syncSubscription`
  (`src/app/api/subscriptions/webhook/route.ts`), which does not re-check
  for a cross-provider conflict. So a user who obtains a Checkout URL, then
  buys an in-app (Play / App Store) subscription while the Stripe Checkout
  page is still open, then completes the Stripe payment, ends up with both
  rows and is billed twice, keeping the highest plan (`subscriptionPlanFor`
  takes the max). This is accepted as best-effort parity with the mobile
  apps, whose hidden purchase buttons have the same request-time-only
  nature; closing it for real would need the
  `customer.subscription.created` webhook to re-check
  `activeSubscriptionFor` before writing the Stripe row. Don't treat this
  route's 409 as a hard guarantee that a second subscription is impossible —
  it closes the common case, not the race.

## src/lib/live.ts and src/lib/spaces.ts (the end/start generation guard depends on every isLive flip bumping liveGeneration)

- The `liveGeneration` guard that lets `endShowSession` back off to a
  concurrent "start" that reused its session (issue #557) only works
  because every path that flips `Space.isLive` bumps `liveGeneration` in
  the same write, and only when it actually flips the row. The invariant
  is "every `isLive` flip is paired with a `liveGeneration` bump", not
  "every flip goes through `setSpaceLive`". Two writers uphold it today:
  `setSpaceLive` (an unconditional flip, so it always bumps) and
  `clearLiveIfNoOpenSession` (issue #776), a conditional
  `UPDATE ... WHERE isLive AND no open session` that bumps only when it
  actually flips a live, session-less Space off air. The second is safe
  precisely because of that condition: it can never bump after a host's
  End has already flipped `isLive` false, so it can never cancel that
  End's own generation-guarded close. A future go-live path that writes
  `isLive` some other way (a direct `prisma.space.update`, a new entry
  point) must preserve the invariant — bump `liveGeneration` in the same
  write, and only when it flips the row — or it silently defeats the
  guard: a concurrent start that never bumps lets a losing end's
  conditional close land after it, re-orphaning the Space exactly as
  issue #557 did. Do not "simplify" `clearLiveIfNoOpenSession` back into
  a plain `setSpaceLive(false)` on that basis: the unconditional bump is
  exactly what would let a rider's late clear cancel a host's in-flight
  End.
- Relatedly (issue #557 security follow-up): `endLiveShow`'s generation
  guard is opt-in (`EndLiveShowOptions.hostInitiated`), passed only by the
  host's own direct "end" (`src/app/api/spaces/[id]/live/route.ts`). Every
  other caller — the duration-cap sweep (`endOverlongShows`), admin kick/
  ban, the LiveKit webhook, and the route's own refusal to resuscitate an
  over-cap session — must keep closing unconditionally: a system-enforced
  policy must never be dodgeable by timing a client "start" against it. A
  future caller of `endLiveShow` should default to omitting `hostInitiated`
  and only set it `true` with a clear argument for why that caller is
  equally privileged to the host's own request.
- `endLiveShow` has no guard against being called twice for the same
  already-ended show: the host's own client retrying its "end" past the
  first success, or `endOverlongShows`' sweep landing within the same tick
  as that client's own countdown, both reach it with no isLive check in
  between (found in review, issue #727, before any caller recorded
  anything keyed off "this call actually ended a live show"). A caller that
  records something once per end -- the `show_length` plan-limit event is
  the first -- must read `Space.isLive` before `setSpaceLive` flips it and
  skip recording when it was already false, the way `endLiveShow` itself
  does for that event; a future caller adding its own once-per-end side
  effect here needs the same read, not just reuse of this one's result for
  something that isn't actually "did I just end the show, not re-close an
  already-ended one".

## src/lib/metrics.ts (getOpenSession vs. getLiveSession: isLive must never gate a reuse decision)

- `getOpenSession` (raw, any open row) and `getLiveSession` (null unless the
  Space's `isLive` is also true, issue #588) look interchangeable but are
  not: anything that decides whether *to reuse* an existing session as the
  one to keep airing — `startShowSession`'s own check, the live route's
  "already open" hint and its post-`setSpaceLive` "is this still the session
  I'm reusing" re-check (issue #541), `endShowSession`'s own close — must use
  the raw `getOpenSession`. A session a "start" just created and claimed sits
  open but not yet live for the few awaits between its own create and that
  same request's `setSpaceLive(true)`; reading it through the `isLive`-guarded
  version there made it invisible to a second, concurrent "start" in that
  window, which then claimed a second weekly slot and opened a second,
  orphaned session for the same show (caught in review before merge, never
  shipped). `getLiveSession` is only for a caller that accrues something
  against "is a show airing right now" — join/leave/stage/like — where
  missing that same narrow window costs nothing (a join a moment before
  `isLive` flips true is still live a moment later; a leave in the
  equivalent window at teardown is already covered by `endShowSession`'s own
  "everyone still present" sweep). A new caller of either should ask which
  question it's actually asking before picking one: "is this the session to
  reuse/close" is `getOpenSession`'s question; "is a show airing right now"
  is `getLiveSession`'s. The live route's own re-checks around opening the
  audience's subscriptions (issue #560/#576) ask the second question — the
  audience should only stay subscribed while a show is actually airing — so
  `getLiveSession` is the right call there, not an exception to this note.
- `endOverlongShows` (`src/lib/live.ts`) is neither of the above: its own
  candidates are already filtered to `isLive: true`, so an `isLive` guard on
  its session read would be a no-op, and the raw `getOpenSession` call it
  already makes would still read an unclaimed orphan under an `isLive=true`
  Space as a real show and measure the duration cap against its stale
  `startedAt` (issue #588's own acceptance case). Check `session.claimed`
  directly in callers like this one, rather than reaching for a shared
  helper that filters on `isLive` -- it has nothing left to filter here.
- More generally (issue #588, a correctness bug an earlier version of this
  same fix shipped with): `endShowSession` decides for itself, from
  `session.claimed`, whether to roll a session up or discard it as an
  orphan -- it takes no `wasLive`-shaped flag from any caller. An earlier
  draft had every caller derive that from the Space's `isLive` flag (the
  host's own "end", `expireStaleSpaces`) or hardcode it true (an admin's
  kick/ban, the LiveKit webhook's auto-end) and pass it in, which looked
  reasonable but is wrong: `isLive` being true says nothing about whether
  the *session* underneath it ever secured its weekly show slot, so an
  unclaimed orphan sitting under an `isLive=true` Space (exactly the
  scenario issue #588's first acceptance bullet describes) was still rolled
  up by every one of those callers except `endOverlongShows`, which checked
  `claimed` itself. `claimed` is a property of the session, not the Space,
  and never flips back to `false` once true, so it is the one signal safe
  to centralize: a caller ending a session has no way to get this wrong if
  it never has to compute it at all.
- The edge this centralizing didn't close was found and fixed by issue
  #603: `markSessionClaimed` failing after its `claimWeeklyShowSlot` call
  already succeeded (route.ts's `created && !claimedUpfront` branch) used
  to be swallowed as best-effort, leaving a session permanently `claimed:
  false` even though the show genuinely aired -- which `endOverlongShows`
  then read as an unclaimed orphan and killed within one cron sweep,
  cutting a paid, airing show short. `markSessionClaimed` now throws
  instead of swallowing, and its one caller fails the start on that throw:
  discards the session and, only once `discardShowSession` confirms it is
  actually gone (issue #607: `discardShowSession` now reports whether its
  delete happened), releases the weekly slot via `releaseWeeklyShowSlot`
  (`src/lib/weekly-show-limit.ts`, by the claim's own row id, not the
  non-unique `(hostDid, spaceId, startedAt)` triple) so the host isn't
  charged for a show that never aired -- a discard that fails instead
  leaves the slot charged, which fails closed rather than refund a slot
  behind a session that might still be open. Either way the 500 stands. A
  session under a live Space is therefore always `claimed: true` now --
  check that invariant, not `markSessionClaimed`'s old "best-effort" doc,
  before treating a live-but-unclaimed session as reachable again.

## scripts/ios-mcp/checkout-server.mjs (DerivedData pruning depends on an unverified plist format)

- `pruneBuildCaches` (issue #628) decides whether to delete a
  `DerivedData/Rabble-*` folder by regex-matching `WorkspacePath` out of its
  `info.plist`, a format this repo cannot observe directly — nothing here
  can reach the Mac mini's filesystem, only the `checkout` and MobileBuildMCP
  tools over MCP, so the regex was written against the issue's own
  description of the file, never against a real one. If MobileBuildMCP ever
  writes a different shape (a binary plist, a renamed key), the regex finds
  no `WorkspacePath` in every folder at once; `workspacePathOf` returns
  `present: true, path: undefined` for that case specifically (not the same
  as a missing file) so `pruneBuildCaches` logs `format mismatch?` and skips
  the folder instead of silently deleting every warm build cache on the next
  checkout — caught in issue #628's review, round 1, before a conflation
  with "no info.plist" could have made that mistake. Confirm the real format
  against `~ai/rabble-mcp/logs/prune.log` on m1 after this deploys (a
  `skipped build cache … format mismatch?` line there is the regex, not
  MobileBuildMCP, being wrong), and keep the two cases — file truly absent
  vs. present but unparsed — distinct in any future change to this
  function.

## android/.../ui/ShowScreen.kt (icons/text on an accent fill need `TextOnAccent`, not `TextOnInk`)

- `RabbleColors.TextOnInk` is paired with `Ink` fills and flips with the
  theme (dark teal in dark mode); `RabbleColors.TextOnAccent` is fixed
  white in both themes and is the token for a solid `Accent` fill, mirroring
  iOS's `textOnAccent` and the web's `text-white` on `bg-[var(--color-accent)]`.
  The on-stage grid's `ShareStageTile` (issue #629) first used `TextOnInk`
  for its icon on an `Accent`-filled circle, which renders dark-teal on red
  in dark mode — caught in review before merge. Check which fill a token is
  paired with before reusing it on a different one.

## android/.../ui/Common.kt and ui/ShowScreen.kt (porting PlanRing to Compose repeats the web's own well-reservation mistake)

- Issue #660 ported the web's `PlanRing.tsx` well-reservation pattern
  (`src/components/ui/PlanRing.tsx` section above) to Jetpack Compose and
  made both mistakes that section already lists, in the same order: round 1
  baked the well into the shared `Avatar()` composable itself instead of an
  opt-in wrapper, which grew every caller's footprint silently — including
  `MemberTile`'s corner-pinned 🔇/✋ badges and its `onAvatarCentre` reaction-
  anchor, both of which read the now-enlarged `Box`'s bounds instead of the
  avatar's own (review round 1, `reviewer`) — and missed that every
  non-person tile sharing a stage/listening `FlowRow` with a ringed
  `MemberTile` (`ShareStageTile`, `InviteStageTile`, the music tile,
  `MusicListenerTile`) needed the identical reserved well or the row fell
  out of alignment, the same enumerate-the-list's-tiles lesson from issue
  #585's `MusicRow`/`ShareEntry`/`MusicCard` rounds. Fixed by extracting a
  separate `PlanRing(badge, avatarSize, modifier, content)` composable that
  owns the well and is applied explicitly at each call site — mirroring
  web's own architecture exactly, not just its numbers — with every
  non-person stage/listening tile wrapped `PlanRing(badge = null, …)` so the
  row stays level. `PlaceholderSeat` turned out not to need it: it only
  renders in the stage-empty branch, which never shares a `FlowRow` with a
  `MemberTile` (check what a tile actually shares a row with before wrapping
  it, not what a list's tile enumeration suggests it might).
- The web note "a ring well is padding, and padding on a wrapper is not hit
  area" reached Android too: `HostAvatarButton`'s `clickable` modifier
  landed on the inner `Avatar`, inside `PlanRing`'s reserved well, so tapping
  the visible ring band around a followed host's avatar — which reads as
  part of the button — missed. `PlanRing` takes its own `modifier`, applied
  to its outer (well-sized) node, and a caller making the avatar tappable
  passes its `clickable` there instead of to `Avatar`.
- `RoomMember.planBadge` is "resolved the same way as the name and avatar:
  from the profile cache" (its own doc comment, now fixed) — but name and
  avatar both merely *fall back* to the join response for the local
  participant, profile cache first, and the first cut of `planBadge` copied
  that exact shape: `profile?.planBadge ?: if (p.isLocal) join.planBadge else
  null`. That shape is wrong for this field specifically (review round 2,
  `reviewer`, catching its own round-1 fix): `planBadge` is one of the three
  resolvers the join-route section above calls a security surface, and
  `JoinResponse` didn't even carry the field yet, because the server's join
  route already sends it but nothing read it. **A field the admin-masking
  requirement touches doesn't get the local/remote fallback shape a plain
  display field does** — the local participant's badge must come from their
  own join response *exclusively*, same as web's `mergedProfiles` spread (the
  SpaceRoom section above): `if (p.isLocal) join.planBadge else
  profile?.planBadge`, never falling through to the bulk oracle even once it
  lands, so a disagreement between the two resolvers can never surface as a
  ring that flips after the fact. Check which precedence a field actually
  needs before pattern-matching it onto name/avatar's.
- `HostSelfMicAvatarButton`'s own doc comment carried a stale rationale for
  omitting the ring ("a reserved ring well would push [the mic badge]
  outward") that was true of round 1's architecture — the well baked into
  `Avatar()` itself — and stayed in the comment after round 1 was reverted,
  so it read as a deliberate design decision when it was really a leftover
  (review round 2, `design-system`). Once `PlanRing` is the wrapper and
  `MemberTile`'s own corner badges already prove the pattern holds (wrap the
  *whole* badge group, not just `Avatar`), there was no surface left this
  avatar needed exempting from — web draws the ring here too, since the
  host's own on-stage card is the same `SpeakerCard` every other speaker
  gets (`SpaceRoom.tsx`, the `isHostAvatar` comment). **A "no ring here"
  comment that explains a now-superseded constraint is worse than no comment
  at all**: it reads as intentional and stops a later reviewer from asking.
  Re-check a documented exception's reasoning against the *current* code
  whenever the surface it refers to changes shape, not just whether the
  exception still compiles.

## scripts/ios-mcp/install.sh (CDPATH-induced `cd` output)

- Never capture a `cd` command substitution without neutralising `CDPATH`:
  with `CDPATH` set in the caller's environment, bash's `cd` prints the
  directory it resolved through `CDPATH` as an extra line, so
  `here="$(cd "$(dirname "$0")" && pwd)"` (issue #656) captured two lines
  and every consumer of `$here` silently got a corrupted, two-line value
  (here, `scp` read it as two bogus filenames). Write it as `here="$(CDPATH=
  cd -- "$(dirname -- "$0")" && pwd)"` instead — the prefixed `CDPATH=`
  assignment only affects that one builtin call, not the rest of the
  script. A test that executes this script must also force the non-Darwin
  branch (stub `uname` to print `Linux` on `$PATH`, the way
  `tests/scripts/ios-mcp-install-cdpath.test.ts` does), or it silently runs
  the Mac install body instead on a contributor's own Mac.

## ios/Rabble/Views/ShowView.swift (a plan ring's well has to be reserved by every tile in its row, not just the person avatars)

- `DESIGN.md`'s "The plan ring" section is explicit that "every tile in one
  of those lists that is not a person — the share, music and invite tiles —
  reserves the same space, or it falls off the line the list is aligned
  on." Issue #661's first pass gave the well (`Avatar`'s `planRingWell()`
  padding) only to `Avatar` itself, and missed that the `ON STAGE` and
  `LISTENING` `FlowLayout`s (`ShowView.swift`) also carry non-person tiles
  at the same size as the member avatars beside them: `MusicTile` and
  `ShareStageTile`/`InviteStageTile` (64pt, beside `MemberTile(large:
  true)`) and `MusicListenerTile` (44pt, beside `MemberTile(large: false)`).
  `FlowLayout` top-aligns its children, so without the same well these
  tiles' circles sat 4pt above the grown avatars' centres. Any tile added to
  either grid that is not a person's `Avatar` needs `.planRingWell()` on
  its own fixed-size circle to stay aligned, the same way `Avatar` reserves
  it internally.

## src/components/SpacePageClient.tsx (the off-air card's `pill` buttons stop at that card)

- Issue #678 gave `Button` a `pill` prop (`full` radius) and used it on
  every action in the off-air/scheduled card — Join, Notify me, Follow the
  host (plus its round avatar), Tip and Follow the show — so the card reads
  round as a set. It deliberately left the other three hand-rolled
  join-family elements this file already carries ("Open the studio",
  "Listen", the live "Join the show", all sharing `data-testid="join-button"`
  or `"listen-button"` across branches) square: those only render once the
  show is live or the viewer is the host, never alongside the off-air card,
  so there is no round-next-to-square seam today. The "fixed-position
  dialogs" note above already tracks these three as hand-rolled and asks
  "check whether `Button` has grown (or should grow) a variant that fits its
  shape" before patching another property onto them — `pill` is now that
  variant. A future change that makes any of them round (or that lets the
  off-air card and a live state render together, e.g. an optimistic
  transition) should move them onto `<Button pill>` rather than hand-rolling
  `rounded-full` a second time, and re-check this file for a round button
  sitting next to one of these three squares.

## android/.../CreateShowScreen.kt, ios/.../CreateShowView.swift (Start-now title placeholder, issue #700)

- Both apps now compute the Start-now title placeholder the same way the
  web does (`defaultShowTitle` in `src/lib/spaces.ts`, mirrored as a plain
  function on each platform): the host's actual default show title, from
  the already-fetched `me`/`Me` object, never a translated hint. That
  function's own output ("The X show") is deliberately not run through
  either platform's localization — it's the real title the server would
  assign, in every locale, the same way the web's `defaultTitle` isn't a
  message-catalog string either. A prior note here said only iOS's
  placeholder was "actually hardcoded" because Android's was a string
  resource; that was backwards for localization purposes — iOS's hint also
  had a `ja` entry, in `Localizable.xcstrings`, not just Android's
  `values-ja/strings.xml` — but it doesn't matter now that both are gone:
  neither still carries a translated hint to compare.
- Gotcha hit while building this: on iOS, `TextField(_:text:)` resolves to
  the untranslated `StringProtocol` overload as soon as either branch of a
  ternary given as its title is a `String` (not a string literal), even
  when the other branch is a literal that used to go through
  `LocalizedStringKey` and `Localizable.xcstrings`. `CreateShowView.swift`'s
  schedule-mode placeholder ("e.g. Weekly Builders Roundup") is still
  meant to be localized, so it's wrapped in `String(localized:)` to force
  the catalog lookup explicitly rather than relying on the TextField
  initializer's inference. Any future placeholder in this file built from
  a ternary against a computed `String` needs the same explicit
  `String(localized:)` on its still-translated sibling, or it silently
  loses its `ja` copy exactly this way.

## src/lib/hosts.ts (currentHandleFor must verify a DID document's claim forward, not just read it)

- A DID document's `alsoKnownAs` is only the DID controller's own claim —
  any Bluesky account can sign a PLC operation setting it to someone else's
  `at://<handle>`. `identityResolver.resolve` (src/lib/atproto-runtime.ts)
  already knows this and only trusts a handle once `resolveHandleToDid`
  independently resolves it back to the same DID; issue #680's first pass
  of `currentHandleFor` read `handleFromDidDocument` alone and skipped that
  forward check, so `resolveHostByIdentifier`'s `/hosts/[handle]` page would
  render and store an attacker-chosen DID's forged claim to a victim's
  handle — including writing it into the victim's handle onto the
  attacker's own `User.handle` row via `refreshCachedHandle`, which then
  also poisoned the stale-handle cache fallback at the bottom of the
  function for the real victim's own handle. Caught by a security audit
  before merge. Fixed by making `currentHandleFor` call `resolveHandleToDid`
  on the document's claimed handle and only returning it when that
  independent resolution agrees it points back to the same DID; otherwise
  it returns null the same as any other unconfirmable case ("an inability
  to check is never treated as confirmation" — the rule already on this
  function's own doc comment, and the one `resolveDidMigrationTarget`
  follows a few sections above). Any future code that reads a claim out of
  a DID document (or any other identity-adjacent cache) and treats it as
  more than a hint needs this same forward-resolution check before it
  reaches a redirect, a render, or a write — not just a doc comment saying
  the cache alone isn't trusted.
- A second, independent forgery vector in the same fix, caught by a
  re-audit: `resolveHandleToDid(trimmed)` (the URL's own handle resolving
  forward to a DID) proves only that `trimmed`'s own DNS/well-known record
  points at that DID — anyone who controls a domain can point its
  `_atproto` record at someone else's DID with no say from that DID at
  all, the mirror image of the `alsoKnownAs` forgery above. The
  handle-path branch's `(await currentHandleFor(liveDid)) ?? trimmed`
  treated `trimmed` itself as the current handle whenever the DID-document
  check couldn't confirm anything (a target host whose own handle happens
  to be `handle.invalid`, or any `plc.directory`/`bsky.social` error or
  rate limit — made easy to hit repeatedly since this route is uncached,
  the gap issue #711 tracks), writing the attacker's domain into the real
  host's `User.handle` and redirecting every card and link on their shows
  to it. Fixed by never falling back to `trimmed`: an unconfirmed
  `currentHandleFor` result now renders (and, if different from what was
  typed, redirects to) the previously-confirmed cached `user.handle`
  instead, storing nothing new. A handle resolving forward to a DID is a
  lookup key only, never evidence of anything on its own, in either
  direction — any future code on this path needs both checks (claim
  resolves forward, *and* the looked-up identifier resolves back) before
  trusting either one alone.
- `resolveHostByIdentifier`'s per-identifier resolution cache (issue #711)
  registers one `Promise<ResolvedHost | null>` per cache key and lets every
  caller that hits it — the host page's `generateMetadata` and page body,
  a later view inside the TTL, the podcast feed route — await that same
  promise. Its D1 queries (`findUnique`/`findFirst`/`update`) run on the
  *registering* request's own Prisma client: `src/lib/db.ts` keys that
  client per request `ExecutionContext` (issue #214's note, above), and if
  that request's context is torn down before its queries settle, the
  Workers runtime can leave the promise permanently unsettled rather than
  rejecting it (issue #128's "hung" query). Without its own bound, every
  other request sharing that cache entry would hang right along with the
  dead one it has nothing to do with — the same failure #214 made through
  DataLoader batching, reached here through the cache instead. Fixed by
  racing *every* read of the cache — the registering call and every
  cache-hit — against its own fresh timer (`withAwaiterTimeout`), not just
  the one that first created the promise, so a dead origin's context can
  only ever cost its own caller, never one that merely hit the cache. Any
  future per-key promise cache that spans requests here (or anywhere D1
  runs through `src/lib/db.ts`'s per-`ctx` client) needs this same
  per-awaiter bound — caching the promise is sharing someone else's
  unfinished request, not just its eventual answer.
- The per-awaiter timeout above (`withAwaiterTimeout`) bounds *one caller's*
  wait, but a first pass left the cache entry itself in place after that
  timeout fired. The underlying promise was still there, still unsettled, so
  every later call for the same identifier inside the five-minute TTL paid
  the same timeout again and got the same `null` — a single dropped
  connection standing in as a confirmed 404 for that host's page and feed
  for the rest of the window, caught by the security audit on #711's PR
  before merge. The same stickiness applies short of a true hang: a result
  produced while any step inside threw or timed out is a guess, not a
  confirmation (`currentHandleFor`'s own rule, two sections up), and caching
  a guess for the full window serves it long after the transient failure
  that produced it has passed. Fixed on both paths: `withAwaiterTimeout`
  evicts the entry on its own timeout (if the cache still points at that
  exact promise — never a newer registration that already replaced it), and
  the registering call tracks whether any inner step threw or timed out
  (`ResolutionQuality`) and evicts immediately on settling if so, instead of
  letting it sit for the normal TTL. Any future cache in front of a
  confirmation step needs both: evicting a hung entry isn't enough on its
  own if a degraded-but-settled answer can still sit there just as long.
- Issue #741 split a top-level 400 into an authoritative `HandleNotFoundError`
  (cached for the full window) and a `HandleLookupError` — a *completed* but
  non-authoritative 400, e.g. the resolver's own DNS/`.well-known` lookup of a
  custom-domain handle failing — cached only for `RESOLUTION_NEGATIVE_TTL_MS`
  (30s), so a resolver that recovers is picked up quickly. `currentHandleFor`
  calls the same `resolveHandleToDid`, on the DID document's own claimed
  handle, as its forward-confirmation check — so a `HandleLookupError` can
  land in *its* catch too, not just `resolveHostByIdentifierUncached`'s. Check
  this before assuming the 30s TTL applies everywhere a `HandleLookupError`
  can be thrown: `currentHandleFor`'s catch deliberately treats it (like every
  other failure there) as `null`, uncached — that function's job is
  confirming a claim, not resolving the identifier itself, so an unconfirmable
  claim must never be cached as if it were confirmed, whatever kind of 400
  produced it. The 30s TTL is scoped to the identifier's own top-level
  resolution only. A future reviewer who finds a `HandleLookupError` thrown
  somewhere a cache's `ttlMs` doesn't reflect it needs to ask which of these
  two roles that call site is actually playing before assuming it's a bug.

## prisma/schema.prisma (BlueskyMention.reason)

- `reason` is a trust discriminator, not just a provenance tag. A
  `'mention'`/`'reply'`/`'quote'` row came through
  `app.bsky.notification.listNotifications`, which only surfaces posts that
  interacted with the rabble.radio account; a `'link'` row (issue #671)
  came from `app.bsky.feed.searchPosts`, an open, unauthenticated-shaped
  search over any post that merely contains the domain string, including
  spam accounts never filtered by that notification pipeline. Nothing
  renders `BlueskyMention` yet, so there's no consumer to get this wrong
  today — but the first one that renders a row's `text` or `authorHandle`
  must treat a `'link'` row as at least as untrusted as the others (text,
  never HTML; validate before `href`), and should not assume `'link'` rows
  carry the same interaction signal the other three reasons do.

## src/lib/plan-limit-events.ts (recordPlanLimitEvent's dedupe key is client-influenced, but not exploitably so)

- `recordPlanLimitEvent`'s in-process dedupe (issue #735) keys on
  `kind:subjectDid:spaceId`, and for `'listen'` `subjectDid` is the caller's
  own identity, which for an anonymous listener is a client-set
  `rabble_anon_id` cookie (`anon:<uuid>`) — a value the caller can rotate at
  will. That does not let a flood of refusals bypass the dedupe: rotating the
  cookie mints a fresh identity with no listen history of its own, so the
  `'listen'` refusal (which only fires once that identity's weekly quota is
  already exhausted) never triggers for it in the first place. `'listener_cap'`
  is keyed on the host's DID, not the caller's, so it isn't reachable by
  rotating anything client-side either. Don't "fix" the dedupe key to use a
  server-derived identity instead without first checking this reasoning still
  holds for whatever new kind or call site prompted the change.

## src/components/AudiencePicker.tsx (who-can-join is a shared flow)

- Issue #675 turned "Who can join" from a single-select, 4-way radio choice
  into a multi-select: any OR'd combination of "Your followers"/"People you
  follow"/"People you invite", stored as a comma-joined, canonically
  ordered set on `Space.audience` (`src/lib/audience.ts`). Android's
  `ui/AudiencePicker.kt` and iOS's `Views/AudiencePicker.swift` still
  implement the old single-select choice — for a combo like
  `"followers,invited"` neither app shows any option selected, the invite
  editor stays hidden (both key it on `audience == "invited"` exactly), and
  picking one option would silently drop every other mode. Filed as issue
  #737 to bring both apps in line. Check both apps whenever this file's
  selection model changes again, the same way issue #698 (`RoomSidebar.tsx`
  note, above) tracks it for who-can-join's creation-time editing.

## src/lib/audience.ts (canJoinRestrictedSpace fails closed on an unrecognised mode)

- Issue #740 changed `canJoinRestrictedSpace`'s fallback from `return
  modes.length === 0` (admitted everyone when the stored `audience` matched
  no recognised mode) to always `return false`. That makes a new invariant
  load-bearing: every caller must gate the call on `isRestrictedAudience(space.audience)`
  first, never invoking it for a `"public"` show — a public show has empty
  `modes` too, so an unguarded caller would now have `canJoinRestrictedSpace`
  refuse every non-host viewer of a public show instead of admitting them.
  All five current callers (the join route, `GET`/`PATCH` on
  `spaces/[id]`, `shares`, `recordings/[id]/audio`) already guard this way.
  Check any new caller keeps the same guard — the failure mode is a
  silently-inaccessible public show, not an error.
- The same ambiguity bites any code that reads `audienceModes(audience)`
  directly: it returns `[]` for BOTH `"public"` and any value this build
  does not recognise (a newer build's mode, or a rollback reading an older
  row — issue #740). So an empty result is ambiguous — "public" *or*
  "restricted-but-unrecognised" — and must never be read as "public" on its
  own. Gate on `isRestrictedAudience(audience)` (true for anything other
  than the literal `"public"`) before treating an empty `audienceModes`
  result as public. The on-air follower push in
  `src/app/api/spaces/[id]/live/route.ts` and the speaker push in
  `acceptStageInvite` (`src/lib/stage.ts`) both used to key off the empty
  modes / no check at all and treated an unrecognised restricted audience as
  public, leaking the show's title and link to followers (issue #743); both
  now gate on `isRestrictedAudience` first.

## src/lib/anonymous.ts (the rabble_anon_id cookie holds a secret, not the identity)

- The `rabble_anon_id` cookie holds a random 128-bit *secret* (32 hex chars),
  never the identity. The LiveKit identity is `anon:` + SHA-256(secret)
  (`identityForSecret`), a one-way hash. That one-wayness is the whole point
  (issue #874): every participant in a room can read every other participant's
  identity from the participant list, so if the cookie held the identity a
  listener could copy a victim's identity out of the room and claim it. A
  copied identity cannot be turned back into the cookie that mints it.
- The join route's acceptance test (`isAnonSecret`) is a *format* check —
  32 hex chars — **not** a provenance check. The server is stateless and
  cannot tell a secret it minted from a well-formed one an attacker
  hand-crafted, and it does not need to: a well-formed secret maps only to
  its *own* derived identity, so a hand-crafted one can never land on a
  victim's identity. Do not "fix" this by adding a registry of issued secrets
  to restore provenance — the security comes from the one-way hash, not from
  provenance, and the registry would just add state for nothing.
- Do not "simplify" this by storing or returning the identity itself in the
  cookie (the pre-#874 design did exactly that, which is what let a copied
  identity be claimed). The cookie must hold only the secret; the identity is
  always derived from it. If you touch either side, keep the two apart.
- Changing the cookie's shape (secret length or encoding, or the identity
  derivation) silently invalidates every cookie already in the wild: each
  affected listener is re-minted a fresh identity on their next join and, with
  it, a fresh anonymous listening budget. Decide what happens to in-flight
  cookies *before* shipping such a change and say so in the change's header and
  PR — a "budgets reset overnight" report is the symptom of forgetting this
  (issue #874 itself was such a cutover: the old `anon:<uuid>` cookies stopped
  matching and every anonymous listener was quietly re-minted).

## src/lib/atproto.ts (blockRkeyFor: rkey charset and the 50-char cap)

- AT Protocol rkeys may only contain `[A-Za-z0-9_-]` and are capped at 50
  characters. The first cut of the block rkey (issue #748) swapped only the
  colons of the target DID, which is legal for `did:plc:` but produced an
  illegal rkey for `did:web:` DIDs (the dots) — a spec-compliant PDS rejects
  the putRecord, so the in-show block landed while the network block 502'd.
  `blockRkeyFor` now maps every character outside the rkey charset to `_`
  and falls back to a truncated sha256 of the DID when the sanitized form
  would exceed 50 characters (deep `did:web:` domains). When adding another
  record writer that derives rkeys from DIDs or other user-influenced
  strings, sanitize against the full rkey charset and length cap, not just
  the characters the current test fixtures happen to contain — the fixtures
  here are all `did:plc:`, which is exactly why the dot case slipped
  through review.

## src/lib/atproto.ts (the resync bell-list read: "no refresh" is about the restore, not the read)

- `fetchActivitySubscriptionsForResync` (issue #984) restores the OAuth
  session with `refresh=false` and skips a user whose token is already stale
  (`getTokenInfo(false).expired`), so the daily resync cron never makes an
  authenticated call for a dormant user. The bell-list read itself goes
  through a dedicated no-refresh handler (`noRefreshFetchHandler`), *not* the
  session's own `fetchHandler`: it reads the stored token set via
  `getTokenSet(false)` and signs the request with the session's DPoP wrapper,
  so it never triggers a token refresh. If the session lacks the internals
  that handler needs (`dpopFetch` / `getTokenSet`), the read fails closed
  (returns null) instead of falling back to the session's own auto-refreshing
  `fetchHandler` (issue #1000); a canary test pins that the installed
  `OAuthSession` still exposes both members, so a library upgrade that renames
  or removes them fails CI before the read silently changes behaviour. Don't
  treat "does not refresh the token" as a free-standing guarantee: the
  guarantee that matters for #984 is the *skip-stale-tokens-first* ordering
  plus this no-refresh read path, not the `refresh=false` flag alone — if you
  change either, re-check both.

## src/lib/subscriptions.ts (activePlanWhere must grant the plan across a provider's own non-Stripe active statuses)

- `ACTIVE_SUBSCRIPTION_STATUSES` and `SUBSCRIPTION_GRACE_MS` were written
  for Stripe's vocabulary and webhook-delay assumptions alone (issue #482).
  Issue #483 added the App Store provider's own statuses
  (`deriveAppStoreStatus` in `src/lib/app-store.ts`: `billing_retry`,
  `grace_period`, on top of `active`/`expired`/`revoked`) and, at first,
  wrote them to the same `Subscription` table without touching
  `activePlanWhere` at all -- so a real, still-live App Store subscriber in
  a billing retry or grace period read as having no active plan, dropped
  straight to Free. Adding a provider's own status to the `Subscription`
  table is only half the work; `activePlanWhere` (the one place every
  provider's "is this row still active" check runs through) has to grant it
  too, or the write is inert.
- The two App Store statuses needed different treatment, not just adding
  both to `ACTIVE_SUBSCRIPTION_STATUSES`: `grace_period`'s `currentPeriodEnd`
  is already the grace window's own boundary (set by `deriveAppStoreStatus`
  itself), so it fits the existing 3-day `SUBSCRIPTION_GRACE_MS` branch
  fine. `billing_retry`'s `currentPeriodEnd` is the subscription's last
  *paid* period end -- already in the past once a retry is under way -- so
  the 3-day Stripe-webhook-delay allowance cut it off far too early against
  Apple's own up-to-60-day retry window. It needed its own, longer branch
  (`APP_STORE_BILLING_RETRY_GRACE_MS`), not a shared one. When a future
  provider (Google Play, issue #482's "in their own issues") adds its own
  active-but-not-current-period statuses, check each one's `currentPeriodEnd`
  semantics against the branch it would join, rather than assuming every
  provider's grace window is Stripe's 3 days. (As of issue #767 the
  `billing_retry` branch and `APP_STORE_BILLING_RETRY_GRACE_MS` were removed:
  a `billing_retry` row no longer grants a plan at all — only `grace_period`
  does — so the "longer branch" above is historical.)

## src/lib/subscriptions.ts (syncPlaySubscription must retire the row behind linkedPurchaseToken even when it isn't the row being reused)

- A Play plan change (an upgrade/downgrade) names the token it replaces in
  `linkedPurchaseToken`. That replaced token's row must be retired (canceled)
  *unconditionally* whenever the main write succeeds — not only when the
  replaced token happens to be the row already being reused. The replaced
  token can belong to a *different* did's active row (a device-level token
  handed to the wrong account, or an adversarial client naming someone
  else's token as `oldPurchaseToken`); if we retired it only when it was the
  row we were reusing, that other did's row would keep granting its plan
  indefinitely, with nothing to ever expire it (security audit). So the write
  retires any `provider: 'play'` row at `linkedPurchaseToken` to `'canceled'`
  whenever one is named and the main write went through, independent of which
  row the write itself touched. A future write path keyed by a similar
  "replaces this other identifier" field from any provider should retire the
  replaced row the same way, not only when it happens to be the row already
  being reused.
- A did can hold *several* live Play rows at once — one per purchase token
  — and that is by design, not a bug: a Google Play account can hold several
  live subscriptions at once (a plan switch that didn't replace the old one,
  a second device, a retried purchase), each under its own token, and each
  must keep its own plan and lifecycle. An earlier design capped a did at
  one live Play row with a partial unique index, `Subscription_did_play_key`
  on `(did) WHERE provider = 'play'`
  (`prisma/d1/0035_subscription_play_did_unique.sql` — Prisma's schema
  language has no partial-index syntax, so it was never in `schema.prisma`);
  that cap forbade the very second row a second live token needs, so it was
  dropped (`prisma/d1/0038_drop_subscription_play_did_unique.sql`). What
  still keeps the rows apart is the table's own `(provider, externalId)`
  unique index: it stops two rows for the *same* token, while different
  tokens (different rows) are allowed to coexist. A write path that keys row
  identity by an application-level field rather than the database's own
  unique constraint still needs either a matching DB constraint or an
  explicit reconciliation step on the race — not just a read-then-create.
- A test that pins the terminal write's safety against a concurrent
  plan-change sync must pin the write's *shape* — the token-keyed
  conditional update, and that the terminal path performs no read — not a
  simulated interleaving between a read and a write: the guard lives in the
  database's `WHERE` clause, which the mocks never evaluate, so a faked
  read-then-write interleaving passes without exercising the guard at all.

## src/lib/app-store.ts (a verified Apple signature alone doesn't prove the transaction is ours)

- `verifyAppleSignedPayload` proves Apple signed a JWS; it does not prove
  Apple signed it *for this app*. The first version of issue #483's App
  Store routes (`verify`/`notifications`) read `productId` off the decoded
  transaction and granted a plan whenever it matched
  `APPLE_PRODUCT_PLUS`/`APPLE_PRODUCT_PRO`, with no check at all on which
  app or environment the transaction came from (security audit). Exploit:
  any other app that happens to declare a product id string equal to ours
  grants Pro/Plus here too, and a free Sandbox purchase works just as well
  as a real one. Fixed by `assertAppStoreAttribution`, called in both
  routes before anything else runs: `bundleId` must equal `APPLE_BUNDLE_ID`
  (fails closed when that secret is unset — don't relax this to "warn and
  continue"), and `environment` must be `Production` outside an allowlisted
  App Review/Sandbox-tester did on `rabble.radio`. A route that adds a new
  way to grant a plan from a client-submitted or Apple-pushed payload needs
  this same check before it trusts `productId`.
- Once `verify/route.ts`'s App Store Server API lookup was configured
  (`appStoreServerApiEnabled`), a failed lookup used to fall back to
  trusting the client's own transaction alone — the same fallback used
  when the API isn't configured *at all* yet, but silently reused for a
  configured API's transient failure too. That fallback defeats the point
  of calling the authoritative source in the first place: a failed lookup
  now rejects (503) once the API is configured, and only the "not
  configured yet" path still falls back to the bare transaction.
- `verifyAppleSignedPayload`'s chain check used to build to any certificate
  under Apple Root CA G3, which signs several Apple CAs for unrelated
  purposes (WWDR, Apple Application Integration CA), not only the one that
  issues App Store receipt-signing certificates — and never checked
  `CA:true` on the intermediate. A certificate issued by any of those,
  however it was obtained, would also verify as a Apple-signed App Store
  payload. Fixed by requiring exactly three `x5c` certificates (Apple's own
  chain always carries leaf, intermediate and root together, rather than a
  typical TLS chain's separately-fetched root), the intermediate's
  `CA:true`, and both of Apple's marker OIDs (`1.2.840.113635.100.6.2.1` on
  the intermediate, `1.2.840.113635.100.6.11.1` on the leaf) — the same
  checks Apple's own `app-store-server-library` makes. A future change to
  this function that touches the chain-building step should keep all of
  these, not just the `buildToAnchor` call: `X509ChainBuilder` itself does
  not check CA constraints, usage or OIDs (its own doc comment says so).

## src/lib/app-store.ts (syncAppStoreSubscription's guard and its doc blocks)

- The module header (top of file) and the `AppStoreSubscriptionStatus` doc
  comment both describe which statuses are terminal, so they must track the
  guard in `syncAppStoreSubscription` (the `status: { notIn: [...] }` clause
  and the `lastEventAt` ordering guard). Issue #766 made `expired` revivable
  (a resubscribe revives an `expired` row) while keeping only `revoked`
  final, and both doc blocks still said "expired/revoked are terminal" — the
  same doc-drifts-the-guard failure the `src/lib/subscriptions.ts` note above
  warns about, just in the App Store module. When the guard's set of terminal
  statuses or its ordering rule changes, update BOTH the module header and the
  `AppStoreSubscriptionStatus` doc comment in the same commit.
- Note the deliberate divergence from Stripe here: Apple reuses the same
  `originalTransactionId` across a lapse-and-resubscribe, so `expired` is
  revivable in this provider where it is terminal in `syncSubscription` (a
  Stripe resubscribe mints a *new* subscription id). Don't "fix" the App
  Store docs to match Stripe's `TERMINAL_SUBSCRIPTION_STATUSES` — the
  difference is intentional, and the two doc blocks above call it out.

## ios/RabbleTests/StoreKitPurchaseTests.swift (purchase() hangs with no Transaction.updates listener running)

- Issue #483's first version of this file hung the iOS CI job for 75+
  minutes, three times running, surviving two unrelated fixes (switching
  `SKTestSession` construction off `configurationFileNamed:`, and wrapping
  setUp/tearDown in the same timeout guard as the test bodies) because
  neither was the actual cause. Pulled from the CI run's own uploaded log
  once it finally completed (cancelled by GitHub's own 6h job timeout): the
  suite hung inside `plus.purchase(options:)` right after StoreKit's own
  runtime warning, "Making a purchase without listening for transaction
  updates risks missing successful purchases." Calling `purchase()` with
  nothing consuming `Transaction.updates` can leave its verification result
  never resolving in this simulator environment -- and can apparently wedge
  the whole process badly enough that even an independent 20s
  `Task.sleep`-based timeout guard around the same call never fires either,
  which is why that first fix's timeout wrapper never caught it. Fixed by
  starting a `Transaction.updates`-consuming `Task` in `setUp()`, mirroring
  what `PlansView.swift`'s `startTransactionListener()` already does before
  a real user can tap Subscribe. Any future StoreKit 2 test (here or in a
  fresh target) that calls `purchase()` directly needs this same listener
  running first, not just a local timeout backstop -- the backstop alone is
  not sufficient once the underlying call itself can wedge the process.
- The `Transaction.updates` fix above did not end the hangs: a fourth
  occurrence happened after it, on the same job step. Added
  `executionTimeAllowance = 90` in `setUp()` plus `-test-timeouts-enabled
  YES` on both `xcodebuild` test invocations in
  `ios/scripts/run-ui-tests.sh`, so a future hang here (whatever its cause)
  fails this one test in 90s with a real XCTest timeout failure/stack
  instead of silently costing the whole CI job up to its 6h limit. This is a
  diagnostic backstop, not a fix for whatever is still wedging the call --
  read the next timeout failure's log for the real cause before assuming
  this is resolved. `-test-timeouts-enabled YES` is not scoped to this one
  test: it gives *every* test in the scheme XCTest's own 600s (10 min)
  default allowance unless that test sets its own `executionTimeAllowance`
  (confirmed against xcodebuild's own docs, not just this file's comment).
  Checked against `ios/RabbleUITests`' existing waits before adding this --
  none stack anywhere near 600s -- but a future UI test with a long wait
  chain needs to account for this, or set its own higher allowance.
- The watchdog above worked on its first real run (CI run 47664572868):
  instead of hanging for hours, the suite failed in ~24 minutes total, with
  xcodebuild's own crash-retry re-running just the killed test and
  producing a clean, readable `XCTAssertEqual` failure instead of nothing.
  That failure was real, but unrelated to the earlier hang: right after
  upgrading Plus to Pro, `testUpgradingToProReplacesThePlusEntitlement`'s
  `Transaction.currentEntitlements` still listed Plus. First guess was an
  async-revocation race in `SKTestSession` and the fix was a poll loop
  (10 attempts, 0.5s apart) instead of one read -- wrong: a second CI run
  with the poll in place failed with the *exact same* result after
  exhausting all 10 attempts, which rules out a race (a poll would have
  caught a merely-slow revocation) and means the entitlement was never
  going to change no matter how long this waited. The actual cause was
  `Rabble.storekit`'s `groupNumber`: Plus had `1` and Pro had `2`, i.e. Plus
  ranked as the *higher* tier of the pair. StoreKit treats a move to a
  *lower* `groupNumber` as an upgrade (replaces the entitlement
  immediately) and a move to a *higher* one as a downgrade (takes effect
  only at the next renewal) -- so buying Pro while Plus was active was,
  from StoreKit's point of view, a downgrade, and correctly left Plus
  entitled until a renewal that a test session never reaches. Fixed by
  swapping the two: Pro is `groupNumber` 1, Plus is `groupNumber` 2,
  matching that Pro is the higher tier. The poll loop stays (harmless,
  and still a reasonable guard against a genuine short revocation delay)
  but was not itself the fix. Any future subscription tier added to this
  group must get a `groupNumber` ranking its actual price/feature tier,
  not just a sequential id -- the group's ranking is itself the upgrade/
  downgrade decision, not a cosmetic ordering.
- With `groupNumber` fixed, the next CI run still failed (exit 65), but
  the job log's `filtered()` output -- all the CI job log shows -- hid
  why: it only shows lines matching `Test Suite|error|==>`, not an
  individual `Test Case ... exceeded execution time allowance` line. Had
  to download the run's `ui-tests.xcresult`/`ui-tests.log` artifact
  directly (`gh api .../actions/artifacts/<id>/zip`) to read the raw,
  unfiltered xcodebuild output. That showed
  `testPurchaseYieldsAVerifiedTransactionWithTheAccountToken` -- the exact
  same test that caused this file's original 75-minute hang -- still
  hanging, now killed at the 2-minute `executionTimeAllowance` watchdog
  instead. `guarded`'s own 20s backstop never fired, same as before: this
  call wedges deeply enough to stop Swift concurrency's executor from
  running the timeout race, confirming the lesson two notes up still
  holds. xcodebuild's own crash-recovery resumed the suite in a fresh
  process afterward (running only the one test that hadn't executed yet,
  not a retry of the one that hung) and that test passed -- but the whole
  `xcodebuild` invocation still reports `TEST EXECUTE FAILED`/exit 65
  whenever any crash/restart happened, regardless of what the resumed
  tests do. A genuinely fixed suite must never hit that watchdog at all,
  not just survive it.
  The one thing distinguishing this test from the other two, which have
  never hung: it's the only one passing `options: [.appAccountToken(_:)]`
  to `purchase()`. That path apparently needs a confirmation-UI scene
  that a headless CI simulator never provides and the test session's
  `disableDialogs` doesn't suppress, and can wedge indefinitely waiting
  for it. Fixed by driving this one purchase through
  `SKTestSession.buyProduct(identifier:options:)` instead of
  `Product.purchase(options:)` -- it drives the same local `.storekit`
  purchase directly against the test session and returns a `Transaction`
  directly (no `VerificationResult` unwrap needed), skipping StoreKit's
  confirmation-UI path entirely. Any future test in this file that needs
  `Product.purchase(options:)` specifically (to exercise the production
  purchase path some caller actually uses) rather than just a transaction
  with those options present should expect this same risk and prefer
  `buyProduct` unless the production code path itself is what's under
  test.
- That `buyProduct` fix introduced a different bug, caught by the next CI
  run (clean, fast failures this time -- not hangs, so easy to read
  straight from the job log): `Transaction.currentEntitlement(for:)`
  returned nothing on its first read, 0.298s after the purchase returned
  -- too fast to be a hang, consistent with a short propagation delay
  between `buyProduct` completing and the local entitlement store
  reflecting it (the same category of delay the earlier
  `Transaction.currentEntitlements` note, four notes up, hit for a
  *revocation*; this is the same thing for a *new* entitlement).
  Fixed by polling (10 attempts, 0.5s apart), same pattern as that
  earlier fix.
  The second, more consequential bug: the test's own `guard ... else {
  return XCTFail(...) }` on that entitlement check returned before ever
  calling `transaction.finish()` on the already-successful purchase --
  and the *next* test in the file, `testUpgradingToProReplacesThePlusEntitlement`
  (never seen to hang in any run before this one), then hung for the
  full 2-minute watchdog. An unfinished transaction left in the session's
  queue by one test reaching for an early return is the likely reason
  the next test's own purchase then wedged. Fixed by moving
  `transaction.finish()` to immediately after the purchase succeeds,
  unconditionally, before any assertion that could return early --
  finishing a transaction doesn't invalidate reading its entitlement
  afterward, so this doesn't lose any coverage. Any early return between
  a successful purchase and that test's last line is now a path this
  file cannot take without finishing the transaction first; keep it that
  way in any test added here.
- That "dangling unfinished transaction" theory for why
  `testUpgradingToProReplacesThePlusEntitlement` hung was wrong, disproven
  by the very next CI run: with the finish-ordering bug fixed, the
  account-token test passed cleanly (2.223s) and `testUpgradingToProReplacesThePlusEntitlement`
  *still* hung for the full 2-minute watchdog -- immediately after a clean
  predecessor, nothing left dangling. That test has never used
  `appAccountToken`, which rules out the option entirely: `Product.purchase()`
  itself is the flaky element under this headless CI simulator, not
  anything specific to the account-token path or to a prior test's
  leftover state. Fixed the same way as the account-token test: both of
  this test's `purchase()` calls now go through
  `SKTestSession.buyProduct(identifier:options:)` instead. Every direct
  purchase call in this file now goes through `buyProduct`, not
  `Product.purchase()` -- if a future test in this file needs to exercise
  `Product.purchase()` itself (because it's testing the production
  purchase path some caller actually uses, not just a resulting
  transaction), expect it to need the same `executionTimeAllowance`/retry
  treatment this file already carries, since nothing here found a way to
  make `purchase()` itself reliable on this simulator.

## src/lib/cohosts.ts (co-host invite anti-spam invariant)

- The anti-spam guarantee in `inviteCoHost` (issue #762) only covers
  re-invites of an *existing* `ShowHost` row: a still-pending invite is left
  untouched, a declined one may only be re-offered after
  `COHOST_REINVITE_COOLDOWN_MS`, and no re-invite of an existing row ever
  re-pushes. It does **not** cover the remove-then-reinvite path:
  `removeCoHost` deletes the row outright, so the next `inviteCoHost` sees no
  row, takes the fresh-invitee path (`notify = true`), and pushes again — an
  owner can loop remove→invite to push-spam a decliner, bypassing both the
  cooldown and the no-re-notify rule. Closing that gap needs the cooldown
  evidence to survive removal (a persistent per-`(spaceId, did)`
  last-decline/last-notify timestamp, or `removeCoHost` soft-declining rather
  than deleting declined rows); today it does not. Check any change to
  `removeCoHost` or the create-path push against this gap, and re-check this
  invariant against `removeCoHost` — not just `inviteCoHost` — whenever the
  anti-spam behaviour is touched.

## src/app/api/spaces/[id]/remind/route.ts and .../follow/route.ts (read the body before resolving the space)

- A gated POST route that resolves the space *before* reading the request body
  leaks existence through the body itself: a viewer who sends the headers with
  a `Content-Length` but withholds the body can tell a restricted show exists
  from the connection stalling while the server waits to read it, whereas a
  missing show answers without consuming the body (issue #783). `remind` and
  `follow` now `readJson` **before** `resolveSpace` (mirroring
  `POST /api/reports`), so the body is consumed identically whether or not the
  show exists. When adding or editing any gated POST route under
  `src/app/api/spaces/[id]/`, keep `readJson` ahead of `resolveSpace` — and
  check the ordering there, not just in the two routes this note names.
  `POST .../cohosts` still resolves before reading the body and is tracked
  under issue #778, not yet fixed.

## ios/Rabble/Views/AboutView.swift (a `.onTapGesture` control is not VoiceOver-activatable without `.accessibilityAction`)

- A SwiftUI control built on `.onTapGesture` does not fire on VoiceOver
  activation: VoiceOver "activates" an element, which is not a tap, so a
  `.onTapGesture`-backed control that only carries
  `.accessibilityAddTraits(.isButton)` announces as a button that does
  nothing when activated. The hidden server switch (issue #570) hit this —
  the version row was tappable and labelled but inert under VoiceOver until
  an explicit `.accessibilityAction { … }` was added alongside the trait.
  Any `.onTapGesture`-backed control that also advertises `.isButton`
  (or is otherwise meant to be activatable) needs a matching
  `.accessibilityAction` that runs the same action, or VoiceOver users get a
  dead button. The Android analogue is the `clearAndSetSemantics` /
  `.clickable` pairing tracked above — same class of "the trait promises an
  activation the gesture wiring doesn't deliver" gap, on the other platform.

## src/lib/play-verify-limit.ts (ceiling comments must track the mechanism)

- The `PlayVerifyCall` / `PlayVerifyFailure` header comments in
  `prisma/schema.prisma` and `prisma/d1/0037_play_verify_failure.sql` describe
  how the deployment-wide ceiling works, and they drifted once: they were
  written for a ceiling that counted only *failed* attempts, then the mechanism
  changed to a hard bound on *every* `PlayVerifyCall` row with a buyer-reserved
  share, and the headers were left claiming the ceiling "applies only to failed
  attempts." When the ceiling, the buyer-reserved share, or the back-off
  threshold in `allowPlayVerifyCall` changes, re-check both headers against the
  actual mechanism in this file. The `PlayVerifyFailure` rows only pick which
  share (full vs. reduced) an account draws from and drive the back-off; they
  do not themselves spend the ceiling — the ceiling is enforced on the
  `PlayVerifyCall` rows in the atomic INSERT.
- The same drift reached the prune route's header:
  `src/app/api/subscriptions/play/verify/prune/route.ts` advertised a
  "PlayVerifyCall"-only sweep of "one minute of traffic," but
  `pruneOldPlayVerifyCalls` covers both tables over the back-off window. It is
  a third copy of the same mechanism description, so re-check that header too
  when the tables covered or the prune horizon change.
- The buyer-reserved share only binds accounts that already have a recorded
  refusal in the window: an account with no recent refusal draws the full
  ceiling, so a fleet of *fresh* accounts (no prior refusal) each making a
  first attempt can fill the ceiling in a minute and 429 an honest buyer. That
  is accepted, not a bug to close by reserving slots for zero-refusal accounts
  (that would just move the hole). What bounds a *looping* fleet is two things: the validation gate stops
  malformed / oversized / `.` / `..` tokens from ever spending a Google call
  (they 400 before the call is made), and the back-off caps any account that
  does get through — a recorded refusal moves it to the reduced share, and
  three put it in full back-off. A well-formed but nonexistent token passes
  the gate and spends a real Google call (recorded as a refusal), so a fleet
  of such tokens is bounded only by that back-off, not by the gate. The
  `subscriptions-play-verify-global-limit` test's "buyer still gets through"
  case covers the looping-fleet case this reservation is for.
- The route's error triage rests on "a real purchase always verifies": a
  Google 400/404/410 is treated as the buyer's fault and recorded as a
  refusal. Android Publisher can 404 a freshly minted token for a short window
  after purchase, so a genuine new buyer who hits that three times inside the
  back-off window is backed off and can't verify anything until it clears.
  RTDN still delivers the plan, so it is a delayed in-app confirmation, not a
  lost purchase — accepted. If that 404 window ever grows, revisit the back-off
  threshold rather than trusting "real purchases always verify."

## src/lib/plans.ts (PLAN_PRICE_CENTS is display-only; the price copy is hand-maintained in five more places)

- A price change is a two-part edit. `PLAN_PRICE_CENTS` feeds the plan
  cards, the `/api/subscriptions/plans` and `/status` routes and the apps'
  price line, but the same price is also spelled out in five more places:
  `messages/en.json` and `messages/ja.json` (`PlansPage.description`),
  `android/app/src/main/res/values{,-ja}/strings.xml`
  (`plans_description`), and `docs/DEPLOY.md` (the Stripe/Play/App Store
  setup section). Nothing pins the copy to the constant, so a change that
  touches only `PLAN_PRICE_CENTS` ships a plans page whose headline
  sentence still names the old price. Grep for the old price (`$3`,
  `$7`, `300`, `700`-style cents) before and after any reprice.

## Ko-fi support URL (hand-maintained in three codebases)

- The Ko-fi support URL (`https://ko-fi.com/jgarr`) is a hand-maintained
  literal in three codebases: `src/app/plans/page.tsx`,
  `android/.../ui/PlansScreen.kt` (`KO_FI_URL`) and
  `ios/Rabble/Views/PlansView.swift` (`kofiSupportURL`). Nothing pins the
  three copies to each other, so if the Ko-fi handle changes, grep for
  `ko-fi.com` and update all three.

## android/.../ui/PlansScreen.kt (no `Role.Link` in this Compose version)

- This project's Compose BOM (`2026.09.00`, `ui` 1.12.1) ships
  `androidx.compose.ui.semantics.Role` with only `Button`, `Checkbox`,
  `Switch`, `RadioButton`, `Tab`, `Image`, `DropdownList`, `ValuePicker` and
  `Carousel` — no `Link`. A tappable element that opens a URL (the Ko-fi
  support link, whose web counterpart is an `<a>`) therefore uses
  `Role.Button`, the closest available role. Do not reach for `Role.Link`:
  it does not exist in this version and will not compile. If the BOM is ever
  bumped to a Compose that adds a `Link` role, switch the Ko-fi link to it and
  update this note.

## android/.../ui/ShowScreen.kt + ios/Rabble/Views/ShowView.swift (reaction chip start position)

- Any branch that moves where a reaction chip *starts* must keep it on
  screen under reduced motion, where the chip never moves (Android
  `motion = 0`, iOS `progress` pinned at 0): a start position behind the
  bottom bar stays invisible for the chip's whole ~3.2s life. When a new
  start position can sit behind the bottom bar, fall back to the
  bottom-centre position, which is always visible.

## .github/workflows/ci.yml (iOS job's OOM-retry signature)

- Issue #1017's one-shot retry on the XCUITest suite greps
  `build/ui-tests.log` for "Lost connection to the application", "peer may
  have been unloaded" and "mach_error=10000003" before deciding a failure
  was jetsam reaping the app-under-test rather than a real test failure.
  Verified (not just assumed) against the three real OOM-killed runs the
  issue reports (50101575485, 50109591829, 50117853104): all three contain
  "Lost connection to the application"; only two of the three also contain
  the other two strings. The grep is `-E` alternation, so any one match is
  enough — the pattern as written covers all three observed runs. If a
  future Xcode/toolchain bump changes this wording, the retry degrades to
  never firing, i.e. back to today's behaviour (one red, unretried FAIL) —
  it cannot turn a real failure green, so a wording drift here is a missed
  retry, not a false pass. Re-verify this pattern against a newly
  OOM-killed run's uploaded `ui-tests.log` artifact (the job already
  uploads it) after any Xcode bump, rather than trusting it still matches.

## src/app/api/spaces/[id]/topics/[slug]/route.ts (excludedTopics read-modify-write is not atomic)

- The DELETE handler removes a topic label by reading the space's
  `excludedTopics` JSON, appending the slug if it is new, and writing the
  whole array back — a read-modify-write on a single JSON column. D1 has no
  usable transaction here, so two concurrent DELETEs for *different* slugs on
  the same show (e.g. two tabs, or a host tapping two remove buttons in
  quick succession) can interleave and last-write-win, silently dropping the
  slug the other request added. That is benign by design: the "lost" label
  simply reappears on the show and the host can re-remove it with one more
  tap — there is no data loss, no accounting, and no privilege involved. Do
  not "fix" this by reaching for a lock or a compare-and-swap without first
  confirming the write is still a single-host, self-healing exclusion list;
  the moment this column starts guarding anything with real teeth, the
  benign-race assumption stops holding and it needs a real atomic claim.

## wrangler.jsonc

- Every field in this file must be a real wrangler field: wrangler only
  *warns* on an unrecognised one (the warning itself goes to stderr), but
  while unexpected fields are present it also prints a "newer version of
  Wrangler available" hint to stdout (whenever an update is available),
  and that stdout line corrupts the deploy workflow's
  `wrangler deployments list --json | jq` pipeline, failing every deploy
  before it starts. After editing, run
  `pnpm exec wrangler deployments list --json` — and again with
  `--env production`, to cover the production environment block — and
  confirm no "Unexpected fields" warning appears.
- The Workers AI binding is the `ai` object —
  `"ai": { "binding": "WORKERS_AI" }` — not an entry in a `bindings` array,
  and it must be repeated in both the top-level and `env.production`
  configs, because wrangler does not inherit bindings into named
  environments.

## labeler/src/label.ts (signed content is the canonical DRISL label, never the internal row)

- The signed content must be the canonical DRISL (deterministic CBOR) encoding
  of the *complete* `com.atproto.label.defs#label` object —
  `{src: <labeler DID>, uri: <AT URI>, val, cts, ver}` plus `neg`/`exp`/`cid`
  when present — per https://atproto.com/specs/label. Never sign the internal
  representation (the D1 `labels` row's `{src: <AT URI>, cts, val}`): a
  spec-compliant verifier reconstructs that canonical object from the label it
  receives and re-derives the digest, so signing anything else (the internal
  row shape, or omitting `ver`) makes every signature unverifiable. Keep
  `encodeLabelPayload` building that canonical object (`src` = the labeler's
  DID, `uri` = the AT URI, `ver` defaulting to 1); `tests/labeler/signing.test.ts`
  pins the DRISL bytes and a signature for a fixed label as the drift canary.

## src/lib/transcription.ts (transcription-retry backstop, issue #1035)

- `retryFailedTranscriptions` (the cron backstop) re-enqueues any recording
  with `transcriptError IS NOT NULL AND transcripts IS NULL` while
  `transcriptAttempts < MAX_TRANSCRIPT_ATTEMPTS`, on every 5-minute tick. It
  has no in-flight awareness: `transcriptError` stays set until an attempt
  completes, so a transcription still running when the next tick fires is
  re-enqueued again — a duplicate (paid) Whisper run — and the
  `MAX_TRANSCRIPT_ATTEMPTS` budget is consumed per tick, not per completed
  attempt (a permanently broken recording whose attempts each take ~10 min
  gets ~6 real attempts, not 12). This is deliberate and accepted: the failure
  is bounded and idempotent (worst case a redundant paid run, no data risk),
  and a naive in-flight flag would need its own stuck-marker recovery to avoid
  leaking a permanently-"in-flight" row. If a recording's transcription
  reliably outlasts the 5-minute tick, the fix is a last-enqueued timestamp
  with a cooldown longer than the worst-case run — not a boolean in-flight
  flag.

## src/lib/recording.ts + src/lib/show-labels.ts (retractions must not read rows the delete removed)

- A retraction that runs *after* a delete may not read any row the delete
  removed, or that a concurrent delete may remove in the same window: capture
  everything it needs (topics, sidecar URI, the space row's
  `calendarEventUri`) *at or before* the delete and pass it in. This mistake
  was made twice on this path — #1057 (the "still carries" checks had to run
  after the delete, not before) and #1068 (the retraction read the space row
  for the calendar event after a concurrent show delete could have cascaded
  it away, stranding the calendar-event label).
- `deleteRecording` deletes with a raw `DELETE ... RETURNING *`, not a
  Prisma `delete` or `deleteMany`: `Space` cascades to `Recording`, so a
  concurrent show delete can remove the row first, and a vanished row must be
  a successful no-op (the retraction still runs on the data captured at the
  top of the function) rather than a P2025 that the route would answer with
  a 500 for a delete that effectively succeeded. The RETURNING row is also
  the retraction's data source: it is the row exactly as it was at delete
  time, so topics stored after any earlier read are still retracted.

## src/lib/show-labels.ts (400 classification mirrors the labeler's validation *logic*, not just its constants)

- `isLabelerValidSubjectAndValue` decides whether a 400 from the labeler is
  the labeler's *own* validation refusal (safe to drop the retraction row) or
  something else (a proxy, a misconfigured LABELER_URL, a tightened labeler —
  keep the row pending). It must mirror not just the *constants* of the
  labeler's `validateCreateLabelBody` (the AT-URI/DID regexes and length cap,
  which `tests/labeler/labeler-drift.test.ts` pins) but its *logic shape*:
  which checks run, how their results combine, and which value set is
  accepted. The drift test pins only the constants, not the logic. If the
  labeler's `validateCreateLabelBody` changes shape (a new rule, a changed
  combination, a different accepted value set), the app will silently
  misclassify 400s — in the fail-safe direction (a row that should be dropped
  stays pending and retries forever) — with no test to catch it. When the
  labeler's validation logic changes, re-check `isLabelerValidSubjectAndValue`
  against it and extend the drift test if a new constant appears.

## src/lib/show-labels.ts (guarded retraction writes pin the row by id, not (subject, value))

- Guarded writes in this file must pin the row by `id` (plus `markGen`),
  never by `(subject, value)` alone: a deleted-and-recreated row restarts at
  `markGen` 0, so a subject/value-keyed guard can land on a *different* row
  than the one the retraction read, marking a fresh positive's row pending
  and having the sweep negate a live label. `markRetractionPending` is the
  current instance; if you add another guarded write here, or "simplify" its
  where-clause back to subject/value, the delete-and-recreate race returns.

## src/lib/cost-estimate.ts (month-end projection scales only the variable part)

- When projecting a month-to-date cost to month end, divide only the
  *variable* part (overages, usage) by the elapsed fraction and add the
  fixed base fee back in whole: `base + (mtd - base) / elapsed`. Dividing
  the whole total — base fee included — by the elapsed fraction inflates
  the projection the earlier in the month you look (on day 1 of a 31-day
  month a $50 base reads as ~$1,550). Any new fixed-fee line in this file
  must be projected the same way: base never divided, only its overage.
