# Miscrits core API

This read-only integration at `/custom/miscrits` serves the configured owner's
cached account data and the public species catalog. Requests can trigger a
configurable background refresh (five minutes by default).
It does not automate gameplay. Core refresh calls `get_player` once in the normal
case and joins owned species IDs to independently cached
https://worldofmiscrits.com/miscrits.json.
The shared refresh also checks the public version manifest, reads
`get_player_collections`, and reads `get_collections` when needed.

## Endpoints

All data endpoints require `X-API-Key` from a trusted backend.
Do not put read keys or game credentials in browser code.
Responses use `Cache-Control: private, no-store`.

| GET path under /custom/miscrits | data |
| --- | --- |
| /player | Safe account fields such as level, gold, platinum, gems, virtue, traits, tickets, location and progression; plus teamOrder |
| /player/snapshot | Allowlisted get_player fields and owned v2 records using original field names |
| /player/miscrits | All normalized PlayerMiscrits, without pagination |
| /player/miscrits/families | Catalog families with owned, ownedCount and playerMiscritIds; unresolved owned species are retained |
| /player/miscrits/:playerMiscritId | One owned individual |
| /player/team | Normalized individuals in active team order |
| /miscrits | Full cached species catalog with ordered abilities and evolution artwork |
| /miscrits/:miscritId | One catalog family |
| /collections | Collector mission definitions with requirement quantities and rewards |
| /player/collections | Authoritative completed/claimed IDs, per-definition completion and unresolved completion IDs |
| /player/arena-rewards | Current Daily Arena and Weekly Battle Arena reward tiers, progress, and reset times |
| /health | Public integration status and package version, no account data |
| /docs | Public human documentation |
| /llms.txt | Public machine-readable documentation |

GET requests accept no query parameters or body. Unknown records return 404;
malformed IDs or unsupported query/body parameters return 400. Missing/invalid
read keys return 401. Disabled, unconfigured or pending snapshots return 503.
Ready and stale snapshots return 200. An empty owned array from a valid response
is legitimate, and is distinct from missing data.

## Arena rewards (3.13.0)

`GET /custom/miscrits/player/arena-rewards` returns both tracks in one authenticated
response. Each track has independent freshness and resets. These are read-only
reward observations from the configured owner account. They contain no arena teams,
opponents, lifetime results, gameplay actions, or claim status.

Complete response example with illustrative tiers and progress:

```json
{
  "schemaVersion": 1,
  "interpretationVersion": 1,
  "provider": "miscrits",
  "accountRef": "owner",
  "canonicalGameId": "steam-3628960",
  "status": "ready",
  "refreshMode": "on-request",
  "requestRefreshIntervalSeconds": 300,
  "nextRefreshAt": "2026-12-15T12:05:00.000Z",
  "refreshDue": false,
  "catalog": {
    "hash": "sha256-of-species-catalog",
    "version": 206,
    "fetchedAt": "2026-12-15T11:55:00.000Z"
  },
  "data": {
    "daily": {
      "status": "ready",
      "fetchedAt": "2026-12-15T12:00:00.000Z",
      "refreshId": "example-daily",
      "lastAttemptAt": "2026-12-15T12:00:00.000Z",
      "lastAttemptSucceeded": true,
      "nextRefreshAt": "2026-12-15T12:05:00.000Z",
      "periodId": 20803,
      "wins": 1,
      "resetsAt": "2026-12-16T00:00:00.000Z",
      "nextRequiredWins": 3,
      "milestones": [
        {"requiredWins": 1, "reached": true, "winsRemaining": 0, "reward": {"type": "gems", "amount": 3}},
        {"requiredWins": 3, "reached": false, "winsRemaining": 2, "reward": {"type": "platinum", "amount": 5}},
        {"requiredWins": 5, "reached": false, "winsRemaining": 4, "reward": {"type": "miscrit", "miscritId": 201, "name": null, "rarity": "Epic", "element": "WaterWind", "elementIconUrl": "https://worldofmiscrits.com/waterwind.png", "artwork": null}}
      ]
    },
    "weekly": {
      "status": "ready",
      "fetchedAt": "2026-12-15T12:00:01.000Z",
      "refreshId": "example-weekly",
      "lastAttemptAt": "2026-12-15T12:00:01.000Z",
      "lastAttemptSucceeded": true,
      "nextRefreshAt": "2026-12-15T12:05:01.000Z",
      "periodId": 2971,
      "wins": 0,
      "resetsAt": "2026-12-21T00:00:00.000Z",
      "nextRequiredWins": 5,
      "milestones": [
        {"requiredWins": 5, "reached": false, "winsRemaining": 5, "reward": {"type": "platinum", "amount": 10}}
      ]
    }
  }
}
```

- Milestones are ordered by required wins. Counts and reward types come from
  the game and may change. `reached` means the player met the win requirement.
  `nextRequiredWins` is null once all milestones are reached.
- For a Miscrit reward, use `miscritId` as the species-family ID. If present,
  `name` and `artwork.backUrl` / `artwork.avatarUrl` describe its base evolution.
  If the catalog join is missing, `name` and `artwork` are null and the reward
  retains its ID, rarity, and element. Other rewards carry a type and any safe
  amount or ID supplied by the game. Prior-period prizes are omitted.
- `periodId` is opaque and is only comparable within its track. `wins` is the
  matching period's total. Zero is valid. A missing track has null period,
  wins, timestamps for the observation, and no milestones.
- HTTP 200 means at least one track has a current-period observation.
  Inspect each track's `status`. If track statuses differ and at least one has
  current data, the envelope is `partial`. A `stale` track still belongs to its
  current period but is due for refresh or its last attempt failed. HTTP 503
  means neither track has a current observation. Inspect its JSON for
  `pending` or `unavailable` and retry eligibility. HTTP 401 means bad or missing
  authentication.
- `resetsAt` is an estimated UTC instant from the game's countdown. Cache reads
  retain the original instant. Hide a track's rewards and progress when its
  reset passes and refetch. A prior period is never served as current after
  reset, including during upstream failure.
- Only arena requests initiate an arena refresh when due. A request returns the
  saved observation immediately while one background refresh runs. Eligibility
  is the earlier of the configured interval (`MISCRITS_REFRESH_MINUTES`,
  default 5) and that track's reset. With a zero interval, still fetch the
  first arena observation and later periods at reset; skip interval refreshes.
  The next eligible time is reported as `nextRefreshAt`. It is not a polling
  schedule. Failures have up to one minute of retry cooldown, with a bounded
  recheck for an inconsistent period or expired countdown.

## Default owned-Miscrit ordering (3.12.1)

`/player/miscrits` returns owned individuals in the captured game client's
`Player.sort_miscrits()` order:

1. Level descending.
2. Innate `qualityScore` descending: the sum of the six stat-quality values,
   equivalent to rating order S+, S, A+, A, B+, B, C+, C, D+, D, F+, F, F-.
3. Species/family `miscritId` descending, not the individual's ID.
4. `playerMiscritId` ascending for otherwise identical copies. This last
   tie-breaker is an API choice, not a verified game rule.

Training bonuses, equipment, calculated battle stats, rarity, favourites and
tracker goals do not affect this order. Missing/invalid levels or qualities sort
after valid values at their comparison step; a valid higher level still takes
precedence over quality. Legacy normalized rows with no valid numeric quality
score can use a recognized rating label for comparison. Unknown ratings stay
unknown; sorting never fills in missing fields or relaxes upstream validation.

`/player/miscrits/families` uses each family's highest-level owned copy, breaking
level ties by quality. Families sort by that same copy's level and quality, then
family ID descending. Unowned families come last, ordered by family ID descending.
Each family's `playerMiscritIds` follows the owned-copy order above. This is only
an ordering rule: no representative or subjective "best copy" field is added.

Party slots and `/player/team` retain team order. `/player/snapshot` retains
upstream record order as sanitized evidence. The static `/miscrits` catalog
retains upstream catalog order; evolution stages and ability order are unchanged.

There are no server-side filters, pagination or sorting overrides; query
parameters still return 400. Clients may filter the ordered result and then
paginate locally, or explicitly select their own presentation order.

Sorting is applied to new and previously saved snapshots on read, including stale
ones. There is no cache purge, forced refresh or account reconnection. Snapshot
`fetchedAt`, `refreshId`, `interpretationVersion` and freshness metadata retain
their existing meaning; sorting is presentation only. Clients caching by refresh
ID should invalidate their local presentation cache once when adopting 3.12.1.

## Response envelope

Existing inventory data responses retain this shape (timestamps are illustrative).
Version 3.12.0 also adds refreshId, lastAttemptSucceeded and sync, described below.
Collector endpoints use definitionCatalog in place of the species catalog field.

```json
{
  "schemaVersion": 1,
  "provider": "miscrits",
  "accountRef": "owner",
  "canonicalGameId": "steam-3628960",
  "status": "ready",
  "fetchedAt": "2026-11-07T12:43:15.938Z",
  "lastAttemptAt": "2026-11-07T12:43:15.938Z",
  "nextRefreshAt": "2026-11-07T12:48:15.938Z",
  "refreshMode": "startup-request-and-manual",
  "requestRefreshIntervalSeconds": 300,
  "refreshDue": false,
  "interpretationVersion": 1,
  "catalog": {
    "hash": "sha256-of-actual-public-catalog-bytes",
    "version": 206,
    "fetchedAt": "2026-11-07T12:40:00.000Z"
  },
  "data": {}
}
```

`data` is an array for list/team endpoints and an object for player, snapshot
and individual detail. The catalog hash identifies the actual downloaded
catalog bytes. The catalog version is the manifest version associated with
the validated catalog, or null if a version could not be established.
Catalog and account fetch times differ.
Every successful refresh recalculates derived data. Failed refreshes keep the
previous snapshot with its original fetchedAt and status stale. Stale data also
remains readable after MISCRITS_STALE_HOURS. Requests never wait for upstream
data: they return the saved snapshot and may start a background refresh.

## Species catalog refresh (3.13.1)

Every player refresh (connection, startup, manual, or request-triggered) checks
the official [version manifest](https://cdn.worldofmiscrits.com/cache.json) once,
sharing the request with Collector Mission definitions. A changed
`miscrits.json` marker triggers an unconditional catalog fetch from
https://worldofmiscrits.com/miscrits.json, even within the 24-hour revalidation
interval. The request asks upstream caches to revalidate the response.

The manifest contains version numbers but the catalog itself has no embedded
version. When a marker advances and the decoded species data is unchanged,
the previous version, hash, and fetch time are retained. The next normal
refresh retries the catalog fetch. A network or validation failure also
preserves the previous catalog. Fresh inventory can still be published against
that last good catalog. If there is no usable catalog, core refresh fails.
Catalog updates, including the associated version and derived player and family
data, are published in the same local transaction. An unchanged legacy catalog
can retain its null version until a content update is observed.

The existing `MISCRITS_CATALOG_HOURS` interval and unknown owned-species
check remain independent fallbacks when the manifest is unavailable or
unchanged. Arena rewards use the same saved species catalog for enrichment and
now include its `catalog` metadata (null when unavailable). Collector
Mission routes retain their separate `definitionCatalog` metadata.

## Refresh on request

MISCRITS_REFRESH_MINUTES defaults to 5. It accepts whole minutes from 0 to 1440;
0 disables request-triggered refresh while retaining connection, startup and
manual refresh. Missing or empty configuration uses the default. Restart the
service after changing the variable.

An authenticated, valid data request returns the current cached response
immediately. If the last successful refresh or failed attempt is at least the
configured interval old, one background refresh is queued. All ten data routes
share one refresh cycle and cooldown, so fetching inventory and missions
together does not duplicate upstream reads. A shared worker lock and an
eligibility check inside that lock prevent duplicate work across processes using
the same storage. A queued job is skipped if another worker already refreshed.

A failed component retains its last good snapshot and original fetchedAt,
marks it stale, and waits the same configured interval before another request
can retry. Attempt timestamps are persisted, so the request cooldown survives a
process restart. Explicit startup and manual refreshes bypass this cooldown.
Failures are caught and logged as sanitized provider errors, without delaying
or failing the HTTP response that triggered them.

Health checks, docs, unauthenticated/invalid requests, unknown detail IDs and
unsupported routes never trigger refresh. Aggregate routes also do not trigger
Miscrits refresh: callers must request a custom Miscrits data route. When a
connected account has no snapshot yet, a valid data request can initiate recovery
but still returns 503 until data is available. An unconnected/disconnected account
never logs in automatically from a request.

There is no periodic scheduler. After startup, no further game calls happen merely
because five minutes passed. The next eligible data request starts the work.
The response that triggers it still contains the older snapshot; a later request
can see the completed update. Running background requests may renew the saved
session, using the same bounded authentication behavior as manual refresh.

Envelope fields:
- refreshMode: startup-request-and-manual when request refresh is enabled;
  startup-and-manual when disabled.
- requestRefreshIntervalSeconds: configured minutes times 60; 0 when disabled.
- nextRefreshAt: earliest eligibility time for a subsequent request, not a promised
  scheduled fetch. Null when disabled or unconnected.
- refreshDue: true if request refresh is currently eligible. A refresh may already
  be running; this does not promise completion or indicate a separate job per request.
- fetchedAt: time of the last successful snapshot. Never advanced on failure.
- lastAttemptAt: time of the most recently completed refresh attempt.

The existing MISCRITS_STALE_HOURS threshold (default 24) controls the age-based
stale label, independently of request refresh. A response can be ready and
refreshDue=true between five minutes and that threshold. Any failed refresh
marks the affected saved component stale immediately. Always show fetchedAt when freshness
matters; a due or stale snapshot is still usable data.

## Collector missions (3.12.0)

These routes describe the collector's one-time missions, not the separate
`get_collector_quest` daily system. They expose game facts only. Completion is
never inferred from current ownership, level, party, favourites or readiness.

`GET /custom/miscrits/collections` returns a data array. Example definition
(illustrative response fragment, not live account state):

```json
{
  "definitionCatalog": {
    "hash": "sha256-of-validated-source-definition-array",
    "version": 14,
    "fetchedAt": "2026-12-06T10:00:00.000Z",
    "checkedAt": "2026-12-06T10:05:00.000Z"
  },
  "data": [{
    "collectionId": 1,
    "name": "The Original Three",
    "requirements": [
      {"miscritId": 1, "quantity": 1},
      {"miscritId": 2, "quantity": 1},
      {"miscritId": 3, "quantity": 1}
    ],
    "reward": {"type": "currency", "id": "platinum", "quantity": 10}
  }]
}
```

Source mapping: i -> collectionId, n -> name, m -> required species/family IDs,
rt -> reward.type, ri -> reward.id, q -> reward.quantity. Each repeated m entry
counts as another required individual: [1, 1, 2] becomes quantities 2 and 1.
This preserves future definitions; the inspected client currently expects unique
species in exchanges, so repetition is not a claim about current submission rules.
Required miscritIds are catalog-family IDs, never owned playerMiscritIds. Preserve
unresolved species IDs. Do not merge variants by name. Unknown reward type/id
strings pass through without interpreting them as a known currency or item.

`GET /custom/miscrits/player/collections` returns this data object:

```json
{
  "definitionCatalog": {"hash": "same-hash-as-used-for-the-join", "version": 14,
    "fetchedAt": "2026-12-06T10:00:00.000Z", "checkedAt": "2026-12-06T10:05:00.000Z"},
  "data": {
    "completedCollectionIds": [1, 999],
    "collections": [{"collectionId": 1, "completed": true}, {"collectionId": 2, "completed": false}],
    "unresolvedCompletedCollectionIds": [999]
  }
}
```

The game supplies completed/claimed IDs only. The client marks those entries as
claimed and removes their exchange action. We expose one completed boolean,
without inventing claimable/completed distinctions or partial submission counts.
`completed: false` means absent from the saved validated completion list, not
unowned or unready. Unknown completion IDs remain in both completedCollectionIds
and unresolvedCompletedCollectionIds. If definitions are unavailable,
definitionCatalog and collections are null, but a valid completion list is still
returned, with all its IDs unresolved and overall status stale.

### Consistency and component freshness

All data envelopes add these fields. The existing schemaVersion and
interpretationVersion remain 1; existing route data shapes are preserved.

- `refreshId`: ID of the cycle that successfully fetched this component, or null
  for legacy snapshots that predate cycle IDs. Never advanced on a failed read.
- `lastAttemptSucceeded`: true for a successful validated read/cache check, false
  on failure, null before the first attempt. Age can still make successful data stale.
- `sync`: latest finished cycle with refreshId, startedAt, finishedAt, atomic:false
  and components.inventory, components.collectionDefinitions, components.collectionProgress.
- Each component includes status, fetchedAt, refreshId, lastAttemptAt and
  lastAttemptSucceeded. Status is ready, stale, pending or unavailable. Pending
  means never observed; unavailable means an attempt failed without usable data.

RPCs observe different moments. Matching inventory and completion refreshIds mean
the same refresh cycle, not an atomic game transaction. Different IDs expose a
partial update or requests that straddled two refresh cycles. Component fetchedAt
records actual successful observation times. The local database commits the cycle
and all component outcomes in one transaction. Existing components with failures
retain their old payloads, fetchedAt and refreshId while successful peers update.

For existing inventory routes, top-level status describes inventory. On
/collections it describes definitions. On /player/collections, status is stale if
either completion or its definitions are stale/unavailable. Consult the component
metadata to distinguish those cases. No successful completion observation means
HTTP 503 without data, never completedCollectionIds: []. A successful [] is valid
and means no completed/claimed missions were reported. Duplicate IDs, invalid IDs,
malformed definitions, nested RPC failures and invalid transport responses fail
validation rather than looking like empty data.

Illustrative partial-failure fragment: inventory updated, completion failed:

```json
{
  "status": "stale",
  "refreshId": "previous-cycle",
  "fetchedAt": "2026-12-06T10:00:00.000Z",
  "lastAttemptSucceeded": false,
  "sync": {
    "refreshId": "latest-cycle",
    "startedAt": "2026-12-06T10:05:00.000Z",
    "finishedAt": "2026-12-06T10:05:02.000Z",
    "atomic": false,
    "components": {
      "inventory": {"status": "ready", "refreshId": "latest-cycle", "fetchedAt": "2026-12-06T10:05:00.200Z",
        "lastAttemptAt": "2026-12-06T10:05:02.000Z", "lastAttemptSucceeded": true},
      "collectionDefinitions": {"status": "ready", "refreshId": "previous-cycle", "fetchedAt": "2026-12-06T10:00:00.000Z",
        "lastAttemptAt": "2026-12-06T10:05:02.000Z", "lastAttemptSucceeded": true},
      "collectionProgress": {"status": "stale", "refreshId": "previous-cycle", "fetchedAt": "2026-12-06T10:00:00.000Z",
        "lastAttemptAt": "2026-12-06T10:05:02.000Z", "lastAttemptSucceeded": false}
    }
  },
  "data": {"completedCollectionIds": [1], "collections": [{"collectionId": 1, "completed": true}],
    "unresolvedCompletedCollectionIds": []}
}
```

### Definition caching and upgrades

Every shared refresh checks collections.json in the public
https://cdn.worldofmiscrits.com/cache.json marker document. Definitions are fetched
on first use, marker change, maximum age, or once per cycle for completed IDs
missing from cached definitions. MISCRITS_COLLECTIONS_HOURS defaults to 24 and
accepts 1..720 hours. It is separate from MISCRITS_CATALOG_HOURS for species.
Unchanged marker checks retain the definitions' fetchedAt and refreshId, updating
checkedAt and freshness. A different definition refreshId alone is normal.

If the marker is missing or unavailable, directly fetch and validate definitions
and use version:null. The SHA-256 hash covers JSON serialization of the complete
validated source array and is the authoritative join identity; version is the
public marker observed before retrieval, not a transactional guarantee. A failed
definition fetch retains the previous hash/version and data, marked stale.

Both new routes use the existing authentication, lock, persisted five-minute
cooldown and request-driven background work. No scheduler, frontend RPC proxy,
submission/retraining/party/currency writes, or tracker policy is added. Upgrades
reuse stored credentials and account snapshots without reconnecting. Existing
inventory remains readable while missing collection components return pending/503
until a successful startup, manual or request-triggered refresh fills them.

### Tracker reconciliation

Render cached responses immediately. Only replace the tracker's saved game
completion list after a successful, validated observation: require
sync.components.collectionProgress.status == ready, lastAttemptSucceeded == true,
and a non-null refreshId newer to the consumer (UUIDs are opaque, not sortable).
Store the associated fetchedAt and refreshId with the exact completedCollectionIds,
including unknown IDs. A validated empty array replaces the old list with empty.
Use observation timestamps to reject older/out-of-order responses and serialize
sync writes. Equal timestamps with different IDs should be re-fetched, not ordered
by UUID. Repeated responses with the same ID require no completion-list rewrite.

Never clear saved progress on errors, 503, malformed responses, stale progress or
missing data. Valid completion remains usable if only definitions failed; do not
discard unknown IDs while awaiting definitions. Match definitionCatalog.hash when
joining definitions fetched separately. Keep manual overrides as a distinct
tracker layer with provenance, never merged into the saved game-authoritative list.
Readiness comparisons should wait for ready inventory and completion components
with matching non-null refreshIds. Matching IDs still cannot eliminate game changes
between upstream calls. Keeper, retraining, favourite/party and shared-copy
allocation rules belong in the tracker, not in authoritative completion.

## Nomenclature and fields

A catalog Miscrit family has `miscritId` (and its original `id`).
An owned PlayerMiscrit has `playerMiscritId` and `miscritId`.
Evolution names and nicknames are never keys. Different catalog IDs remain
different families, including Dark, Light, Foil and Blighted variants.

Owned fields:
- Identity: playerMiscritId, miscritId, nickname, baseName, evolutionIndex,
  evolutionName, displayName, catalogStatus.
- State: level, xp, xpNeeded, maxLevel, readyToTrain, favorite, teamSlot,
  rarity, element, enchantedAbilityIds.
- Qualities and stats: qualities, qualityScore, rating, baseStats, bonusStats,
  activeRelicStatBonuses, totalStats, currentHp.
- Equipment/bonuses: activeRelics, altRelics, unlockedRelicSlots, bonusLevel,
  pendingRebonus, pendingBonus, missingBonusPoints.
- Presentation and evidence: artwork, anomalies, raw.

The six stat keys remain hp, spd, ea, ed, pa, pd. Qualities are 1..3; catalog
categories map Weak..Elite to 1..5. HP base is
floor((24 + 4*S + 3*Q)*level/10)+10. Other base stats use
floor((6 + 4*S + 3*Q)*level/12)+5. Total adds saved bonuses and only active relic
effects. Alternate and pending bonuses are retained but not applied twice.
currentHp contains raw, maximum and displayed; displayed caps raw HP at maximum,
including the client's full-health sentinel 969. These are persistent card
stats, not a battle simulation.

Rating derives from the six qualities. It is not a recommendation or ranking.
Evolution changes at levels 10, 20 and 30. At 35, maxLevel is true and
readyToTrain is false. Negative missingBonusPoints are preserved as anomalies.

An unknown species ID triggers one forced catalog fetch during refresh.
If unresolved, the individual remains with catalogStatus unresolved, null names,
artwork and derived species-dependent stats. Owned state and its raw record
remain available. Duplicate instance IDs, unsupported serialization versions,
invalid qualities/levels and invalid active team references reject the refresh,
preserving the previous snapshot. Only owned serialization v2 is supported.

Player fields preserve the original game field names except teamOrder.
The snapshot and raw individual objects use an allowlist; identity/account-link
fields (email, username, user_id, steam, google, avatar, active battle ID) are
not exposed. Nested player_id/user_id identity fields are also removed from
allowed account objects such as tickets and boss_achievements. Game-specific IDs
and progress are retained. Unknown new top-level fields require review before publication.
Raw snapshots are sanitized evidence, not unrestricted server-response dumps.

There are no target rules, qualifying IDs/counts, best-copy selections, or
recommendations. Family grouping is factual. Core refresh does not poll items,
saved teams, feats, seen progress, quests, arenas, or battle logs.

## Artwork

Each catalog evolution has name, evolutionIndex and artwork with backUrl and
avatarUrl. Owned individuals and active team members use their current evolution.
Names are lowercased, spaces become underscores and hyphens remain:
Flue -> flue, Tide Gong -> tide_gong, Hop-Chi -> hop-chi.
Nicknames never determine asset filenames.

- https://cdn.worldofmiscrits.com/miscrits/flue_back.png
- https://cdn.worldofmiscrits.com/avatars/flue_avatar.png
- https://cdn.worldofmiscrits.com/avatars/tide_gong_avatar.png
- https://cdn.worldofmiscrits.com/avatars/hop-chi_avatar.png

These public URLs are derived from canonical names, not checked for existence
per request. Use image-error placeholders. Back art is explicitly back-facing
art; it is not a front sprite or a game cover.

### Element and ability icons (3.11.0)

- Catalog families, owned individuals, active team members and ownership-family
  rows include `elementIconUrl: string | null` alongside `element`. All six
  elements and nine catalog dual-element combinations have dedicated icons.
- Catalog `abilities[]` include `iconUrl: string | null`, in existing
  `ability_order` order. Join an individual's `miscritId` to the catalog to render
  its abilities. The owned raw snapshot remains unchanged.
- URLs use public `https://worldofmiscrits.com/<icon>.png` assets, requiring no
  game credentials or API key. They are links, not proxied or bundled game files.
  Creature artwork continues to use the separate `cdn.worldofmiscrits.com` host.

Selection follows the captured game client's `Ability.get_icon` and
`get_elemental_icon` rules, not the ability name or description. Positive/negative
Buff AP for Misc abilities selects buff/debuff; `keys` containing `acc` selects accuracy variants.
The `accuracy` field is hit chance and does not make an ability an accuracy buff.
Healing and healing over time share heal; ForceSwitch shares confuse. Damage over
time and delayed bombs use elemental variants. True damage uses truedamage after
the game's Dot/TimeBomb/Hot/ForceSwitch precedence. Other recognized status types
have dedicated icons. Buffs over time use bot_buff/bot_debuff.
Non-Misc Buff abilities such as the Physical-tagged Sprint use the game's generic
buff fallback.

Elemental-primary attacks can use combined elemental or elemental/physical icons
from their first non-Misc additional element. Physical-primary attacks retain the
physical icon, matching the game. Additional healing, buffs and enchantment effects
remain in the original fields; one primary icon is not a summary of every effect
and does not change with an individual's enchantment state.

| Example | Selected icon |
| --- | --- |
| Burn (Fire attack) | https://worldofmiscrits.com/fire.png |
| Bash (Physical attack) | https://worldofmiscrits.com/physical.png |
| Laser Focus (`keys: ["acc"]`) | https://worldofmiscrits.com/accuracy_buff.png |
| Sprint (speed buff with hit accuracy) | https://worldofmiscrits.com/buff.png |
| Debilitate (negative Buff AP) | https://worldofmiscrits.com/debuff.png |
| Fire + Earth attack | https://worldofmiscrits.com/fireearth.png |

The allowlist was verified against 60 public PNG assets and the current
[species catalog](https://worldofmiscrits.com/miscrits.json) on 2026-11-08.
Unknown mappings or unverified assets return null, never a guessed URL. For
example, bomb_earth is not in the verified set. File availability may change;
clients must handle nulls and image-load errors. There are no image probes during
API requests and no extra configuration is required.

Existing saved snapshots gain these presentation fields on read, even when stale
or an upstream refresh fails. Their fetchedAt, refresh schedule, schemaVersion and
interpretationVersion are unchanged. No account reconnection is needed.

## Guided account setup

Use version 3.9.1 or later for guided setup. Version 3.9.0 could exit with
internal-error before displaying prompts when --log-file was omitted. No extra
environment flag fixes that failure; upgrade and reconnect to the new deployment.

Keep the existing GAMING_ENCRYPTION_KEY / GAMING_ENCRYPTION_KEY_FILE and persistent
GAMING_DATA_DIR configuration. Do not regenerate the encryption key on redeployment.
On Railway the data directory must be inside the mounted volume, for example
/app/cache/gaming. Fresh installations should first configure shared storage and
encryption using the repository setup instructions.

Then run this in a real interactive terminal:

```sh
npm run miscrits:connect
```

On a computer with an existing Miscrits login log, the command imports the game
application credential automatically, then prompts for username and password.
Username input is visible; password input is hidden. Enter one value per prompt;
Ctrl-C cancels. The command never writes login details to .env or shell history.

After login it verifies the returned username, discovers and binds the internal
account ID, saves the credentials encrypted, and fetches the first snapshot.
The identity-verification get_player response is reused, so a successful setup
normally needs only one account-data read. MISCRITS_ACCOUNT_ID is optional: use
it only to restrict the expected backend account ID, not a Steam ID.

Enable the cached API routes with:

```env
ENABLE_MISCRITS=true
```

Restart the server after changing that setting. Future starts reuse the saved
connection and refresh once. Starting an unconnected installation does not log in
or create an account; it reports that miscrits:connect must be run first.
Do not set MISCRITS_USERNAME or MISCRITS_PASSWORD. Login credentials are collected
by the connection command and stored encrypted. Nonempty login environment values
produce a setup error; remove them before running the command.

### Application credential and Railway

The application credential identifies the game client, while username/password
identify your account. They are both needed for login. This is the game's Nakama
client/server key encoded as an HTTP Basic value, without the "Basic " prefix.
It is not Base64(username:password) or a player session token. See
[Nakama authentication](https://heroiclabs.com/docs/nakama/concepts/authentication/).
The helper extracts an existing value; it does not generate one.

No publisher-documented public configuration endpoint was found. The project does
not bundle the value recovered from private logs. The guided command tries the
local game log first. If the log is missing or has no unambiguous value, it prompts
for the application credential with input hidden, before prompting for your login.
An explicit MISCRITS_APPLICATION_CREDENTIAL or private
MISCRITS_APPLICATION_CREDENTIAL_FILE can optionally supply this value instead.
Neither is required after guided connection has saved it encrypted.

For Railway, first obtain the application value on your gaming computer:

```sh
npm run miscrits:import-application-credential
```

This optional export writes .private/miscrits-application.key, ignored by git,
and never prints its contents. Open that file privately in an editor. Then open
Railway's full interactive shell:

```sh
railway ssh
```

Wait for the remote shell prompt, then run inside it:

```sh
npm run miscrits:connect:production
```

Paste only the application value at its hidden prompt, then enter your username
and password. The command stores all three encrypted on the persistent volume
and fetches the first snapshot. No Miscrits login variables need to be added to
Railway. Enable ENABLE_MISCRITS=true and restart if it is not enabled already.

Do not use Railway command-mode SSH to collect credentials. In this project it
previously echoed secret input locally and failed to forward it correctly. The
production command requires the protected interactive-shell path. Its marker
is a guard, not a guarantee about an incorrectly opened terminal. Stop if input
is visible at a hidden prompt. Piped/non-TTY input is rejected.

### Application import behavior

Only POST login/session-refresh requests to the exact HTTPS game origin are
accepted. The helper extracts one unambiguous Basic authorization value and
never exports passwords or Bearer session tokens. It sends no requests and does
not modify the game. The macOS log format has been verified; Windows/Linux
paths follow [Godot data paths](https://docs.godotengine.org/en/stable/tutorials/io/data_paths.html),
but those game builds and their logging behavior have not been tested here.

Default logs:
- macOS: ~/Library/Application Support/Godot/app_userdata/Miscrits/logs/godot.log
- Windows: %APPDATA%\Godot\app_userdata\Miscrits\logs\godot.log
- Linux: ~/.local/share/godot/app_userdata/Miscrits/logs/godot.log (honors XDG_DATA_HOME)

A nonstandard or rotated log can be selected explicitly:

```sh
npm run miscrits:connect -- --log-file "/path/to/godot.log"
npm run miscrits:import-application-credential -- --log-file "/path/to/godot.log" --output "/private/path/application.key"
```

The export refuses to overwrite an existing file. Unix output permissions are
0600; Windows protection depends on the containing directory's ACL. Keep it
restricted to your OS user. Do not upload full game logs or paste credentials into
chat. Missing/ambiguous input never causes key guessing or scanning other accounts.
Use a recent login log or a verified value supplied by the game developer. Do not
enable verbose secret-bearing logs just to satisfy this importer.

### Storage, refresh and recovery

The miscrits subdirectory holds encrypted credentials and cached account snapshots.
Snapshots are not encrypted, but are restricted by private directory/file permissions.
The username, password, application credential and session token pair are encrypted
together using AES-256-GCM. The password is retained for bounded reauthentication
after refresh-token expiry. Keep private backups encrypted.

Refresh runs after connection, once at server startup, manually, and in the
background when an authenticated data request finds the snapshot due. There is
no periodic scheduler. Background work follows the same identity verification,
session management, and failure retention as manual refresh.

```sh
npm run miscrits:refresh
npm run miscrits:status
```

The first snapshot may fail after a successful account connection. In that case
the command explicitly reports that credentials were saved, exits with failure,
and tells you to run miscrits:refresh. Do not disconnect or log in again just to
retry a failed catalog/snapshot read. Failed login or identity verification does
not save a new connection.

A normal refresh performs one get_player and one get_player_collections read,
plus a cached definition check. Each authenticated RPC permits at most one token
rotation and one retry. Expired refresh tokens cause one login attempt; a genuine
401 may trigger a bounded retry. HTTP 403, non-JSON responses and application
failures do not cause login loops. Token expiry is read locally but is not proof
of server acceptance. Every fetched player must match the persisted account ID
and login username. Concurrent workers serialize connection, refresh and disconnect.
Failed refreshes keep the previous snapshot and original fetchedAt, marked stale.

### Changing credentials, switching accounts or disconnecting

For a changed password/application credential or a deliberate account switch:

```sh
npm run miscrits:disconnect
npm run miscrits:connect
```

Use miscrits:connect:production inside the Railway interactive shell. Update or
remove an optional MISCRITS_ACCOUNT_ID pin when switching accounts. Disconnect
deletes local credentials, snapshots and catalog. It does not revoke remote
sessions. Restarting after disconnect cannot silently reconnect; another explicit
connect is required. Set ENABLE_MISCRITS=false to disable the routes as well.

For noninteractive operators, connect also accepts --input-file with a private
mode-0600 JSON file containing username, password and applicationCredential. It is
removed after the connection is durably saved, even if the first snapshot fails.
Authentication failures retain the file. Never put secrets in command arguments.

Configuration:
- ENABLE_MISCRITS: false by default; exposes cached routes and refreshes a saved connection at startup.
- GAMING_DATA_DIR and GAMING_ENCRYPTION_KEY / GAMING_ENCRYPTION_KEY_FILE: existing shared settings.
- MISCRITS_ACCOUNT_ID: optional expected-account restriction; otherwise learned on connection.
- MISCRITS_APPLICATION_CREDENTIAL: optional application Basic value for setup.
- MISCRITS_APPLICATION_CREDENTIAL_FILE: optional private-file alternative; inline value takes precedence.
- MISCRITS_REFRESH_MINUTES: request refresh and failure cooldown in whole minutes, default 5; 0 disables request refresh.
- MISCRITS_CATALOG_HOURS: catalog revalidation interval, default 24.
- MISCRITS_STALE_HOURS: snapshot stale threshold, default 24.

## Aggregate integration and verification

The canonical game remains steam-3628960. Steam remains responsible for its
playtime, achievements and live activity. When the Miscrits provider is enabled,
that aggregate game's specializedResources advertises /custom/miscrits. Owned
creatures are not embedded in aggregate library/game responses.

Interpretation version 1 is grounded in the inspected Godot client and dated
research fixtures, not a published stable game API. Formula/field changes require
revalidation. No historical inventory counts or target policies are configuration.

Local validation covered a real account connection and first snapshot, all eight
cached data routes, authentication, secret/identity filtering, and sample Flue,
Tide Gong and Hop-Chi avatar/back assets. Hidden input was also checked in a real
macOS pseudo-terminal. Railway login and its initial snapshot were subsequently
verified. Natural session expiry and concurrent game sessions are separate
operational checks. No private inventory fixtures are committed.

Request-refresh regression tests cover the five-minute boundary, immediate cached
HTTP responses, concurrent requests/workers, failure cooldown and recovery, missing
snapshots, disabling request refresh, and routes that must not trigger it.

Run `npm run test:miscrits` for synthetic normalization, protocol, encrypted
storage, retry and route tests without game access.
See [frontend handoff](frontend-miscrits-handoff.md).
