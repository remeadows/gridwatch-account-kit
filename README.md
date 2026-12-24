# @gridwatch/account-kit

Shared account bar, single Supabase session, and sign-in flow for GridWatch games. This kit provides essential utilities for managing player authentication and session handling across GridWatch game clients.

## Installation

Add to your `package.json`:

```json
{
  "dependencies": {
    "@gridwatch/account-kit": "github:remeadows/gridwatch-account-kit#v0.3.2"
  }
}
```

Then run `npm install`.

## Usage

```ts
import { createAccountKit, mountAccountHeader } from "@gridwatch/account-kit";
import "@gridwatch/account-kit/header.css";

const kit = createAccountKit({ returnPath: "/play/match/" });
mountAccountHeader(kit);
```

`kit.signOut()` signs the player out of **this browser only** — their sessions on other devices stay signed in.

`kit.saveHandle(raw: string, expectedUserId?: string)` sets the signed-in player's handle and resolves an error string or `null`. Pass the id of the user your handle form was rendered for as `expectedUserId`: if a different account is signed in by the time it is submitted (another tab, a sign-out and sign-in), nothing is written and it resolves `"You're signed in as a different account now. Reload and try again."` (since v0.2.6). `useAccount(kit).saveHandle(raw)` does this for you with the session it rendered with, and resolves `"Not signed in."` from a signed-out render.

### Cloud saves

The registry also defines Breach's isolated `expansion-1-r4` slot (alias `breach`,
game slug `gridwatch-signal-breach`, schema version 1). `BREACH_EXPANSION_V1` is
exported from `./saves-schema`. This additive registration alone does not enable
any client's cloud saves: deploy a compatible Nexus server before configuring
Breach's `game` option. Match's schema and slots are unchanged.

Breach payloads contain `contentRevision`, `clearedLevels`, `settings.lowEffects`,
and an optional compact checkpoint (omit it when absent). The schema checks
structure only; the game must decode and deterministically replay the checkpoint
before adoption. It contains no trusted scores or auth fields. Command integers
encode `tick * 1024 + opcode * 64 + y * 8 + x`: opcode 0 is launch (cell zero),
1 sells, and 2–8 place relay/firewall/turret/scrubber/overclock/latencyTrap/arcIce.
The game rejects reserved opcodes 9–15, invalid history and hashes. Only r4 is
registered; original campaign and historical expansion slots stay outside it.

The registry also defines GRID DRIFT's `progress` slot (alias `drift`, game slug `grid-drift`,
schema version 1; `DRIFT_PROGRESS_V1` in `./saves-schema`): `{ best?, career }`, where `best` is
`{ score, dist, rows, date }` and `career` is `{ welds, rows, gates, dist, runs }`, all counts
non-negative safe integers. `best` is omitted until the first run ends. Achievements are not in it
(Drift syncs those through its own route, which merges devices). As with Breach, deploy a Nexus
built on this kit version before any Drift client configures `game`.

The registry also defines Bitestorm's `progress` and `stats` slots (alias `bitestorm`, game slug
`bitestorm`, schema version 1; `BITESTORM_PROGRESS_V1` and `BITESTORM_STATS_V1` in
`./saves-schema`). `progress` holds `{ stars, best, career }`, where `stars` and `best` are keyed by
stage (`1-1`..`8-10`) with star values in `1..7` and best entries `{ b, c }` (`b` in
`0..1000000000`, `c` in `0..100000`), and `career` is an integer in `0..1000000000000` (the running
career total). `stats` holds `{ build, first, last, played, runs, eaten, lost, stages, boss, style }`
with `YYYY-MM-DD` (or empty) date strings, stage-keyed `stages` (`{ n, c, d, t?, f? }`, `f` in
`0..1`) and `boss` (`{ hits }`), entity-keyed `eaten`/`lost` counts, and `style` counters plus `big`
(max length 32), with all counts integers in `0..1000000000`. As with Breach and Drift, deploy a
Nexus built on this kit version before any Bitestorm client configures `game`.

```ts
const kit = createAccountKit({
  returnPath: "/play/match/",
  game: { gameSlug: "gridwatch-match", routeAlias: "match", slots: ["campaign", "settings"], schemaVersion: 1 },
});
const result = await kit.saves!.reconcile("campaign", localCampaign);   // on load, once the session is known
if (result.status === "use_cloud") applyLocally(result.save.payload);
if (result.status === "fresh") applyLocally(defaults());
await kit.saves!.store("campaign", localCampaign);                      // on every local commit (coalesced 750 ms)
```

`kit.saves` is `undefined` without `game`. `store` may resolve `use_cloud` when the player answers the conflict prompt with "Use cloud" — apply it. `reconcile` may resolve `uploaded` or `stored`; both mean the local save you passed in is now the cloud row (only the field name differs, by which path got there). `reconcile` may resolve `fresh` when the player picks "Start fresh" on a slot owned by another account — apply defaults. "Start fresh" abandons *all* of this user's unsynced work for that slot, not just the local save passed to that call: the record is marked clean, and any payload the client had remembered for a later flush is forgotten too. Signed-out calls resolve `signed_out`; nothing is sent. `load`, `store` and `reconcile` never reject and never throw asynchronously — the one exception is a *synchronous* `RangeError` from all three when called with a slot that isn't in `game.slots`, so that mistake surfaces immediately instead of failing an `await` later. The kit keeps `{ revision, dirty }` per user and slot, an ownership record per slot, and one device id, all in `localStorage` under `gw-account-kit.*`.

`store` coalesces calls made within its debounce window (750 ms) into a single flush, and that flush uses one idempotency key across its own retries. A *later*, separate flush (the next debounce window, or a background re-flush) always gets its own key — so if a write actually committed on the server after your retries were exhausted locally (a dropped response, not a dropped request), the next flush can still surface a 409 and prompt once; it is not retried silently forever with a stale key. A `store()` call is bound to the user this `SavesClient` last observed signed in for itself (via `load`, `reconcile`, or an earlier flush) — not necessarily whoever is signed in globally at that instant, since a `kit.getSession()` call made directly by the account bar or `useAccount` never reaches the saves client. If a *different* user is signed in by the time the debounce window elapses (or by the time a background re-flush picks it up later), the flush is dropped and resolves `signed_out` rather than uploading one account's edits under another account's session — unless the player's choice had already invalidated that commit, which takes precedence and reports `discarded` instead (see the next paragraph). Two `store()` calls for the same slot only coalesce into one flush when this client observed the same user for both; if it observed a *different* user in between (again, only through its own `load`/`reconcile`/flush calls — not a bare `kit.getSession()`), the earlier call is dropped immediately instead of being coalesced — `signed_out`, or `discarded` if the player's choice had already invalidated it — and a fresh debounce window starts for the new call. One consequence: right after a sign-in the saves client hasn't yet observed for itself, its first `store()` call can resolve `signed_out` this way — nothing is lost, it self-heals on the very next `store()`, and calling `reconcile` right after sign-in (as the usage example above already does) avoids it entirely. The one other exception is the very first `store()` call this `SavesClient` instance ever makes before any session has resolved at all; with no prior user to compare against, it proceeds under whoever is signed in once the debounce window elapses, same as today.

Whenever a call resolves `use_cloud` or `fresh` for a slot, any `store` or background re-flush of that slot that user had already queued is dropped rather than sent — including a `store` made so early that the client had not yet observed any session at all, which is the common startup race: the game kicks off its first `reconcile` and the player commits while that call's session lookup or cloud request is still in flight. (Such an unattributed `store` is dropped by *any* discard on that slot, since there is no account to compare it against; the separate *owner* rule described above still does not apply to it.) This is not conditional on the player having been asked anything, let alone on their having rejected a local copy: it applies to a conflict or ownership prompt they answered "Use cloud"/"Start fresh", *and* to a `reconcile` that resolved `use_cloud` on its own — including the very first `reconcile("campaign", null)` on a brand-new device, where there was nothing local and no prompt at all. In every one of those cases the kit's sync record now sits at the cloud revision, so a commit queued before that point would be accepted with no conflict and would overwrite the cloud copy. Instead, a `store` still inside its debounce window, and one whose flush was already waiting its turn behind that call, both resolve `{ status: "error", error: { code: "http", message: "discarded" } }`. That result outranks every other outcome, and for a reason worth stating plainly: the others are the ones you may reasonably retry, and this one must never be retried. So a commit the choice invalidated reports `discarded` whether, in the meantime, the player signed out (which would otherwise be `signed_out`), a *different* user signed in (likewise), or your own `getSession` failed (which would otherwise surface as that error). The only exception is `dispose()`, which outranks it, since a disposed client reports nothing else. The call that resolved `use_cloud`/`fresh` still reports its own result normally, and any `store` made *after* it proceeds as usual — a later commit is never folded into an earlier one that the choice has already invalidated, so it gets its own debounce window and its own flush even if the earlier one had not elapsed yet.

Treat a `discarded` store as **dropped, not failed**: never retry it, and never re-send its payload. The cloud copy won for that slot, and by then the game's local state should already have been replaced by what that call handed back — the `use_cloud` payload, which as noted above must always be applied, or defaults on `fresh` — so retrying would only resurrect the save that was just discarded.

A background re-flush — triggered by the `online` event or the tab becoming visible again, for any slot the kit already knows is dirty — never prompts the player. If it hits a 409, the record is simply left dirty for the next foreground `store()` or `reconcile()` call to resolve normally with a prompt; a background flush is not the moment to interrupt play with a "use cloud or keep this one" decision. For the same reason it never settles an *ownership* question: while the slot's ownership record names a different account, a background re-flush sends nothing and the record simply stays dirty until a foreground `reconcile` asks the player who the local save belongs to (nothing is lost; it waits). A `store` or a background re-flush claims the slot only while its ownership record is unset or already names that account; taking a slot over from another account is always a `reconcile` decision. So a send that finishes after another account claimed the slot still records its own user's new revision, which is truthful for that account's cloud row, but leaves the newer claim in place. A payload the client itself *remembered* — debounced by `store()`, coalesced across `store()` calls, or held for a background re-flush — is never sent under a different user's session than the one that supplied it, on the foreground debounce path above or on a background re-flush, even though this `SavesClient` instance outlives a sign-out/sign-in. `reconcile` is different: the `local` payload is supplied fresh by the caller on every call, not remembered by the client, and `reconcile` resolves its session as late as possible — once that call reaches the front of the slot's queue — so it is sent under whoever is signed in *at that point*, which is why the usage example above calls `reconcile` once the session is already known; the per-slot ownership record and its take-over prompt (`fresh` above) exist precisely for the case where that turns out to be a different account.

A background re-flush has no caller to resolve, so if your game keeps its own "unsynced" marker, pass `onBackgroundStored` to learn when one landed:

```ts
const kit = createAccountKit({
  returnPath: "/play/match/",
  game: { /* … */ },
  onBackgroundStored: (slot, payload, revision, userId) => {
    // The send may have outlasted an account switch, and the player may have moved on since it
    // was queued: only clear the marker for whoever is signed in now, and only if what landed is
    // still what the slot holds.
    if (userId === currentUserId() && sameSave(payload, project(currentSave(), slot))) clearUnsyncedMarker(slot);
  },
});
```

The notification says that *this payload* reached *this account's* row — not that the slot is up to date: a newer `store()` for the same slot may be queued right behind it and can still fail, so match the payload (and the user) before clearing anything. It fires once per successful background re-flush, with the payload the kit sent, the new revision and the id of the account whose cloud row it landed in, right after the kit has recorded that revision itself. It does *not* fire for a foreground `store`/`reconcile` (those resolve to you already), nor for a re-flush that conflicted, errored, was dropped because the player's choice discarded it, stopped at another account's claim on the slot, or raced `dispose()`. A callback that throws is contained with one warning and changes nothing the kit recorded; so is an `async` callback that rejects, though the kit never waits on it — a background re-flush does not block on the game's bookkeeping, so do the work synchronously if you need it done before the kit moves on.

Pass `{ localChanged: true }` as a third argument to `reconcile` when the game knows this slot's
local payload has changes that were never confirmed in the cloud — e.g. the player made edits
while signed out, or `store` calls were held while offline and never flushed. Without it, a sync
record that isn't marked dirty is trusted at face value: if another device has since moved the
cloud forward, `reconcile` silently returns `use_cloud` and replaces the unsynced local progress.
With the hint, a cloud row that's newer than the local record makes `reconcile` ask the player
instead, resolving `use_cloud` (their answer was "Use cloud") or `stored` (their answer was "Keep
this one", and the local payload was uploaded on top of the cloud revision); at equal revisions,
the local copy is uploaded without asking and `reconcile` resolves `stored`. The hint is ignored
when there's no local payload to protect (`local === null`) or no prior record to compare against.

A hinted call also remembers the `local` payload you pass, so that a background re-flush of a slot
that was *already* dirty sends what the player actually has rather than an earlier failed attempt —
but only when the slot is this account's or unclaimed. On a shared device the local save may belong
to another account (the slot's ownership record names someone else), and whose save it is, is a
question for the take-over prompt, not for a cache: with another owner on record, a hinted call
remembers nothing and anything already remembered for this account is left untouched. So a hinted
`reconcile` that fails before it can prompt — a cloud load that exhausts its retries, say — can
never leave another account's progress queued for upload.

Pass `current` when the game's save for a slot can change while `reconcile` is still running. The
cloud GET in the middle of the call can take seconds, and `reconcile` otherwise decides on the
snapshot you handed it: if the player (or the game) changes that slot inside that window and the
decision is an automatic `use_cloud`, the cloud payload is applied over the change and the loss is
unrecoverable, because by then the kit has confirmed the cloud revision. `current` is a re-read at
decision time — called once, after the cloud row is known and immediately before the decision:

```ts
const saveRef = useRef(localCampaign);                  // whatever the game writes its save into
const result = await kit.saves!.reconcile("campaign", project(saveRef.current), {
  current: () => project(saveRef.current),              // re-read, synchronous, must not throw
});
```

It must be synchronous and must not throw. Treat payloads as immutable: hand `store()`, `reconcile()` and `current()` a fresh object for each state rather than one object you mutate in place — the kit compares against a snapshot taken at the call and tolerates in-place mutation on the paths it can see, but a payload that changes under a request in flight is not something it can fully defend. If what it returns differs from the payload you passed
(compared by the kit's canonical JSON, so a rebuilt object with the same contents is *not* a
change), the fresh value is what the kit decides on, sends, and remembers for a later background
re-flush, and the call behaves exactly as if you had also passed `localChanged: true`. In practice
that means every decision that would have silently applied the cloud row becomes a question or an
upload instead: a moved local payload plus a cloud row that moved too resolves to the conflict
prompt, and with the cloud row unmoved the *fresh* payload is what goes up. Returning `null` says
this slot has no local save any more (the game reset it to pristine, say), and the cloud row is
applied as usual — but it also means there is nothing left for this account to protect on that
slot, so the kit forgets any payload it was holding for a background re-flush, clears the slot's
dirty flag (keeping its revision), and drops any `store` of that slot this account had already
queued — those resolve `discarded`, exactly as they do after a "Use cloud"/"Start fresh" choice
(see above). The slot's *ownership* record is left alone; that stays a foreground question. A fresh payload that
fails validation resolves `{ status: "error", error: { code: "invalid_payload", ... } }` without
sending anything, exactly as an invalid `local` does; a `current` that throws is contained with one
warning and the call decides on the payload you passed. Omit it and nothing changes. Out of scope
by design: a change made while a *prompt* is open — the player's explicit answer wins.

**Several tabs, one account.** Every tab of the origin shares the per-user `{ revision, dirty }` record, so a cloud `GET` can come back *older* than a revision another tab has confirmed since it was sent. Since v0.2.6 the kit never lets that roll anything back: a record's revision never decreases (an older confirmation is ignored; an older "dirty" still marks the record dirty at its current revision), and `reconcile` — and the "Use cloud" answer at either conflict prompt — never decides on a row older than the record, or on "no row" while the record says a row was confirmed. It re-loads once. In a genuine cross-tab race the re-load sees the newer row and the call proceeds normally. If the re-load is behind the record *as it was when the re-load was sent*, the server itself went backwards (a row reset or deleted by an operator): the kit logs one warning, discards this account's sync record for the slot (treating it as never synced — the slot's ownership record is kept; a record with unsynced changes keeps its dirty flag, as `{ revision: 0, dirty: true }`) and decides on the re-loaded answer. With a `current` re-read, the discard waits until the kit has re-checked who is signed in, so a call that ends `signed_out` there changes nothing. With no local payload that is `use_cloud`; with a local payload and a cloud row it is the conflict prompt (never a silent adopt over local progress); with a local payload and no row it is `uploaded` (there is nothing on the server to lose). A local payload that moved during the call (`localChanged: true`, or a `current` re-read that differs) is decided against the revision it was built on, not a newer one another tab confirmed meanwhile: that is the conflict prompt, never a silent overwrite of the other tab's save. Likewise a background re-flush (`online` / `visibilitychange`) sends only a remembered payload that has not reached the cloud yet (never one that already landed, even when another tab's failed save has left the slot dirty), on the revision it was built on: if another tab has stored since, the server answers with a conflict, the slot stays dirty (no prompt from the background), and this tab's next `reconcile` asks the player. In the rare case another tab confirms a newer revision while the re-load is in flight, or during the final session check just before the decision, the call resolves `{ status: "error", error: { code: "network", ... } }` without changing anything — retry it. Known limitation (until v0.2.7 persists it in the sync record): the revision a tab's unsynced payload was built on is kept in that tab's memory only, so a reload, or another tab of the same account clearing the shared dirty flag, drops it — and the next send from that tab can then land on a newer revision without the conflict prompt.

**When the session is rejected.** The saves API validates every token with Supabase, so a session that was revoked server-side — signing out elsewhere, an admin action — answers `401` even though this device's cached JWT has not expired yet. On a `401` (a `GET` or a `PUT`) the kit asks Supabase to refresh the session *once* for that operation and, if the refresh returns a session for the same player, retries the request with the new token; you get the retry's result, and nothing else happens. If the refresh cannot help — no session, an error, or a different account — or the retry answers `401` again, the call resolves exactly the `401` error it would have before (the slot stays dirty, so a later re-flush or `store` can still send it), and the kit then ends the session **for this browser only**, so the account bar and `useAccount` fall back to "Sign in" instead of showing a name the server no longer accepts. That local sign-out happens only while the rejected account is still the signed-in one: a rejection that arrives after the player has switched accounts is ignored, not applied to the new one. There is never more than one refresh per operation and never a retry loop. Nothing the kit holds for the slot is cleared by a rejection — not the sync record, not a payload remembered for a background re-flush, not the ownership record — so unsynced progress is still there when the player signs back in.

Call `kit.saves?.dispose()` when tearing the game down (e.g. on unmount in an SPA): it removes the `online`/`visibilitychange` listeners, closes any prompt dialog that's on screen, settles calls still waiting on the debounce timer or on a prompt immediately, and marks the client disposed so a call that is mid-request settles with `{ status: "error", error: { code: "http", message: "disposed" } }` as soon as its current transport attempt returns (the deadline below bounds that wait); no state is written after `dispose()`. Since v0.3.0 `createAccountKit` shares that prompt host with `kit.carry`, so `dispose()` also closes an open carry replace prompt, and its `askReplace()` answers `false`.

Pass `prompt` in `createAccountKit` to supply a custom `PromptHost` for the kit's questions (saves conflict/ownership and carry-over replace) when a game must choose when a question may appear instead of interrupting live play. The host must resolve every `ask` or reject it after `dispose()`, and defaults to `createDomPromptHost()`:

```ts
const dom = createDomPromptHost();
const kit = createAccountKit({
  returnPath: "/play/bitestorm/", game,
  prompt: { ask: (copy) => whenMenuShows().then(() => dom.ask(copy)), dispose: () => dom.dispose() },
});
```

### Carry-over from an old hostname (since v0.3.0)

Spec §6.2: an old game hostname hands its local save to Nexus through a three-message
`ready` → `offer` → `result` protocol carried over `postMessage` between the old tab and a Nexus
tab it opens.

`kit.carry` is `undefined` without `game`, the same as `kit.saves`. Set `game.carryFrom` to the
exact old-hostname origins allowed to hand off to this game; `createAccountKit` validates it and
throws synchronously if any entry is not an exact `https://` origin (the one exception is a
loopback `http://localhost:<port>` or `http://127.0.0.1:<port>` origin, for local two-origin e2e
only) — a typo'd or wildcard entry fails fast at construction rather than silently rejecting every
hand-off at runtime.

```ts
// Old hostname, in a click handler:
const result = await kit.carry!.send({ campaign: localCampaign });
// "accepted" | "declined" | "rejected" | "blocked" | "closed" | "timeout"

// Nexus, on mount — once, and before the cloud gate's first reconcile (spec §6.4):
const result = await kit.carry!.receive(async (offer) => {
  // isPristine / applyAndPersist stand in for the game's own code: apply each slot the same way
  // as a cloud answer, persist, and mark the replaced slots unsynced.
  const pristine = Object.keys(offer.slots).every((slot) => isPristine(slot));
  if (!pristine && !(await kit.carry!.askReplace())) return "declined"; // "Keep this site's"
  applyAndPersist(offer.slots);
  return "accepted";
});
// "none" | "accepted" | "declined" | "rejected"
```

`carry.send(slots)` must be called **synchronously** inside the click handler, before any `await`
— it calls `window.open` to open the Nexus tab, and a popup blocker refuses a tab opened from
inside a promise callback. It resolves `"blocked"` when that happens. Otherwise it resolves once
the far side settles: `"accepted"`/`"declined"` is the player's answer at the replace prompt on
Nexus, `"rejected"` is a failed validation (wrong game, wrong schema, bad payload) or a handler
that failed on Nexus, `"closed"` is
the Nexus tab going away before answering, and `"timeout"` is no `ready` within the 20 s ceiling.
It throws synchronously, and opens no tab, when called on the Nexus origin, with no slots, with a
slot the game does not have or with a payload that fails validation, and when `nexusOrigin` is not
a valid origin (that last check happens on the first `send`, not in `createAccountKit`). Once the
Nexus tab has sent `ready`, the sender waits without a time limit; if that tab is reloaded, the new
page does not replay the hand-off and the sender waits until the tab is closed (`"closed"`). Keep
**Move my progress** usable while a hand-off is pending, so the player can retry.

`carry.receive(handler)` resolves `"none"` at once unless this tab was opened by a hand-off (the
`#gw-carry` URL fragment, which the receiver strips with `history.replaceState` before anything
else) — call it unconditionally on every Nexus load. It also resolves `"none"` if no valid offer
arrives within the 20 s offer ceiling; there is no time limit on `handler` itself, since the player
may be sitting at the replace prompt. `handler` receives the validated offer and must resolve
exactly `"accepted"` or `"declined"`, and must never throw or hang: any other answer (including
`undefined` from a handler that forgot to `return`) resolves `"rejected"` on both sides, a throw
does the same (detail `"handler failed"`), and a handler that never settles leaves both `receive`
and the old tab waiting. Call `receive` once, before the first `reconcile`; a later call (React
StrictMode, HMR) returns the first call's promise and ignores its handler. `kit.carry.askReplace()`
shows the spec §6.2 replace prompt ("Replace the progress on this site with your progress from the
old site?") through the same prompt queue as the saves conflict/ownership dialogs, so only one
dialog is ever on screen. That prompt host is shared with `kit.saves`, so `kit.saves.dispose()`
also closes an open replace prompt; `askReplace()` then answers `false` and the handler declines.
The old origin's save is never modified or deleted by a hand-off, whatever the player answers.

**COOP.** Only the old hostname opens a tab: it `window.open`s Nexus, and both sides rely on that
opener relationship (`window.opener` on Nexus, `event.source` on the old hostname) to authenticate
each message. A `Cross-Origin-Opener-Policy` header that severs it makes the hand-off end in
`"closed"` or `"timeout"` (a severed tab usually reads as closed to the opener). On the old
hostname, the opener, `same-origin` severs it (`same-origin-allow-popups` does not). On the Nexus
pages that receive the hand-off, the opened tab, any COOP value other than `unsafe-none` severs it,
so serve them with no COOP header.

**iOS Home Screen.** A game launched from an iOS Home Screen icon (standalone display mode) opens
`window.open` in a way that does not preserve the opener relationship Safari itself uses, so a
hand-off started from a Home Screen launch ends in `"closed"` or `"timeout"` (a severed opener
usually reads as a closed tab). Tell the player to open the page in Safari (not the Home Screen
icon) and try again.

### Runtime requirements

`kit.saves` needs `crypto.getRandomValues`, `fetch`, `AbortController`, `localStorage` (falls back to an in-memory store when unavailable, e.g. private mode), and `<dialog>` (falls back to a plain `open` attribute when `HTMLDialogElement.showModal` isn't supported). Each transport *attempt* is bounded by a 15 s deadline (a store that retries three times against a dead network can take about 47 s to resolve), and each request body is capped at 64 KB — a `store`/`reconcile` payload that would exceed it locally resolves `{ status: "error", error: { code: "invalid_payload", ... } }` without ever reaching the network.

## Exports

- **`.`** — Core utilities: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `PLAY_ALIASES`, `NEXUS_ORIGIN`, `HANDLE_RE`, `validateHandle`, `validateReturnPath`, `signInUrl`, `createAccountKit`, `mountAccountHeader`, plus the full saves client surface: `createSavesClient`, `CONFLICT_COPY`, `OWNERSHIP_COPY`, `REPLACE_COPY`, `createDomPromptHost`, `createSaveStateStore`, `createTransport`, `withRetry`, `decideReconcile`, and their types (`SaveGameConfig`, `SavesClient`, `LoadResult`, `StoreResult`, `ReconcileResult`, `ReconcileOptions`, `CloudSave`, `SaveError`, `PromptHost`, `PromptCopy`, `PromptAnswer`, `SaveStateStore`, `SyncRecord`, `Transport`, `TransportResult`, `ReconcileDecision`, `ReconcileInputs`) — enough to assemble a `SavesClient` yourself with a custom transport or prompt host, not just through `createAccountKit`. Since v0.3.0, also the carry-over surface (spec §6.2): `createCarryClient`, `CARRY_HASH`, and their types `CarryClient`, `SendResult`, `ReceiveResult`, `CarryOffer`, `CarryHandler` — `kit.carry` assembles this for you from `game`, same as `kit.saves`.
- **`./react`** — the `useAccount(kit)` React hook (same shape as the apps' former `useAuth`).
- **`./saves-schema`** — the `/api/saves` wire contract shared by the Nexus worker and the kit client: `SAVE_GAMES`, `resolveSaveGame`, `payloadSchemas`, `validatePayload`, `validateAgainst`, `findDeniedKey`, `DENYLIST`, `canonicalJson`, `hasLoneSurrogate`, `requestHash`, `sha256Hex`, `MAX_BODY_BYTES`, `UUID_RE`, `SLOT_RE`, `ALIAS_RE`, and the wire types. DOM-free, dependency-free.

  Contract note (restated in v0.2.6, enforced since the validator's first release): an `integer` schema value must be a *safe* integer (`Number.isSafeInteger`, i.e. within ±(2^53 − 1)), and since v0.2.6 a `number` schema value must not exceed that magnitude either, whether or not the schema declares a `min`/`max` (its effective bounds are the declared ones clamped to ±(2^53 − 1), and a value outside them is reported as `out of range`) — so a value like `1e308`, which is tiny on the wire but ~309 characters once stored as Postgres `jsonb` text, is rejected by the client and the worker alike instead of overrunning the database's byte backstop. `requestHash` hashes every payload `validatePayload` accepts, up to the full depth limit (fixed in v0.2.6: a payload at exactly depth 32 used to validate and then fail to hash).
- **`./header.css`** — Shared styles for the account header.

`mountAccountHeader` mounts one account bar per document: a second call returns the existing
mount rather than creating another bar (and warns if it was called with a different `kit`).

### Return-path validation

`validateReturnPath` checks the *entire raw value* passed in — including anything that would
end up in the query string or fragment — for encoded traversal or separator tricks, before
checking the parsed URL's origin and applying stricter alias checks to its URL pathname. A value
that fails either check falls back to `/`.
