# Frontend handoff: Miscrits core integration

Use /custom/miscrits for the collection experience under canonical game
steam-3628960. Continue using aggregate playtime, activity and Steam achievements.
A PlayerMiscrit is one owned individual; a Miscrit is its species family.
Inventory in game terminology means items, which are outside this core release.

## Arena rewards (3.13.0)

Proxy `GET https://api.aniketraj.me/custom/miscrits/player/arena-rewards` through
the tracker backend with its existing `X-API-Key`. Preserve the API's status
and response body, including HTTP 503 responses. Use `private, no-store`.

Render `data.daily` and `data.weekly` independently. For each current track:

- Feature all milestones whose `reward.type` is `miscrit`. Show the reward's
  `name`, `rarity`, `element`, and `artwork.backUrl` or `artwork.avatarUrl`.
  If a name or artwork is missing, use a placeholder and retain the species ID.
- List every milestone in the returned order. Use `requiredWins`,
  `winsRemaining`, and `reached`. Use `wins` for period progress and
  `nextRequiredWins` for the next tier. A reached tier indicates win progress;
  the payload makes no claim about collection.
- Use the estimated `resetsAt` ISO timestamp for the countdown. At zero,
  remove that track's old lineup and fetch again. Do not roll past rewards
  forward from local storage. Treat `periodId` as opaque and keep cache keys
  separate for Daily and Weekly.
- A `stale` track can be displayed until its reset with its `fetchedAt`
  and an update notice. On HTTP 503 or `partial`, show each `pending` or
  `unavailable` track independently. A null `wins` is unknown. When the
  response is due and data is pending, retry after a short delay while the
  view is open. If a refresh failed, honor the track's `nextRefreshAt`.

See the [complete response example](miscrits.md#arena-rewards-3130) and the
[live machine-readable contract](https://api.aniketraj.me/custom/miscrits/llms.txt).

## Default inventory order (3.12.1)

Use the returned order from `/custom/miscrits/player/miscrits` for the game-style
default: level descending, innate quality/rating descending, family `miscritId`
descending, then individual `playerMiscritId` ascending. The final tie-breaker
is an API choice. Ratings run S+, S, A+, A, B+, B, C+, C, D+, D, F+, F, F-.
Equipment, training bonuses and calculated battle stats are not rating inputs.

Family summaries use the highest-level owned copy, breaking level ties by quality,
then sort by that copy's level, quality and family ID descending. Unowned families
come last in descending family ID order. Nested `playerMiscritIds` follow the same
individual ordering. No "best copy" or recommendation field is introduced.
Missing values follow valid ones at their comparison step and are never invented.

Do not apply this default to party slots, raw snapshots, static catalog entries,
evolution stages or ability lists. Those retain their existing semantic/source order.
The API still rejects query parameters: filter the full returned list first, then
paginate locally. Explicit user-selected frontend sorting can override the default.
Rarity grouping, training goals and collector advice remain tracker presentation.

Existing server snapshots receive the order immediately, even when stale, without
a refresh or changes to `fetchedAt`, `refreshId` or `interpretationVersion`.
Invalidate any frontend inventory/family presentation cache once for 3.12.1,
even if its refresh ID has not changed. Keep completion records and manual
overrides intact. Response schemas, authentication and refresh rules are unchanged.

See the [complete ordering contract](miscrits.md#default-owned-miscrit-ordering-3121)
and [live machine-readable guide](https://api.aniketraj.me/custom/miscrits/llms.txt).

## Fetching

All data calls go through your trusted backend with X-API-Key. Never expose
the read key or game credentials in browser code.

| Route | data shape and use |
| --- | --- |
| /custom/miscrits/player | Object: account level, balances, traits and teamOrder |
| /custom/miscrits/player/miscrits | Array: complete owned individuals |
| /custom/miscrits/player/miscrits/:playerMiscritId | Object: owned detail |
| /custom/miscrits/player/miscrits/families | Array: each family, ownedCount and playerMiscritIds |
| /custom/miscrits/player/team | Array: ordered active members, already included in the owned list |
| /custom/miscrits/miscrits | Array: catalog definitions with evolutions and ordered abilities |
| /custom/miscrits/miscrits/:miscritId | Object: one catalog family |
| /custom/miscrits/collections | Array: collector mission definitions, required family quantities and rewards |
| /custom/miscrits/player/collections | Object: completedCollectionIds, per-definition collections flags and unresolvedCompletedCollectionIds |
| /custom/miscrits/player/arena-rewards | Object: daily and weekly tracks with separate freshness and progress |
| /custom/miscrits/player/snapshot | Object: sanitized source data for diagnostics, not required for normal rendering |

Inventory and Collector Mission responses use schemaVersion, provider, accountRef, canonicalGameId, status,
fetchedAt, lastAttemptAt, interpretationVersion, refreshMode,
requestRefreshIntervalSeconds, nextRefreshAt, refreshDue and data.
Inventory routes include the species catalog metadata; collector routes include
definitionCatalog instead. Version 3.12.0 adds refreshId, lastAttemptSucceeded and
sync component metadata without changing existing inventory data shapes.
From 3.13.1 the API checks the species version manifest during every normal
player refresh. Use `catalog.hash` as the species-cache identity, and
`catalog.version` for the corresponding upstream manifest version. Version is
nullable. A manifest update can precede the catalog content, so the API retains
the previous catalog metadata until the new catalog is validated. Invalidate
species and joined family caches whenever the returned hash changes, and
re-read after a due refresh. The Arena rewards response also includes the
species catalog metadata used to enrich rewards. Collector Mission responses
continue to use their independent definition catalog.
Read status before treating an empty list as zero ownership. HTTP 503 means
unavailable/pending/disabled, 401 means invalid authentication, 404 unknown ID,
400 invalid ID or unsupported parameters. Stale responses retain the last
successful data and its original fetchedAt. Label them as stale.
Account connection is an operator-only terminal flow using miscrits:connect.
Do not build a frontend login form or request game credentials.
The first snapshot is fetched during connection. Startup and manual refresh remain
available. From v3.10.0, valid authenticated Miscrits data requests also trigger a
background refresh when the cached snapshot is at least five minutes old by default.

## Refresh behavior for the frontend

Render the returned data immediately. The triggering response contains the saved
snapshot; it does not wait for the game API. Inventory and Collector Mission
endpoints share one refresh, including concurrent page requests. Arena requests
have a separate on-demand refresh. There is no force-refresh query
parameter and no frontend need to perform credential/session management.

- refreshMode is startup-request-and-manual by default.
- requestRefreshIntervalSeconds is 300 by default, configurable by the operator
  with MISCRITS_REFRESH_MINUTES. Do not hardcode five minutes in client logic.
- refreshDue=true means the snapshot is eligible for an update, possibly already
  in progress. Keep showing the returned data and fetchedAt. A subsequent request
  can get the completed snapshot; compare fetchedAt to detect the update.
- nextRefreshAt is the earliest time a later request can trigger work, not an
  automatic schedule. There are no refreshes just because the page stays closed.
- If you want to update an open page, optionally re-fetch once after a short delay
  when refreshDue is true. Do not enter a tight polling loop awaiting a new timestamp.
- On failure, the old snapshot remains available with status stale and unchanged
  fetchedAt. Further request-triggered attempts wait the configured interval.
- status ready can coexist with refreshDue=true: the separate age-based stale
  threshold remains MISCRITS_STALE_HOURS (24 hours by default).
- With MISCRITS_REFRESH_MINUTES=0, refreshMode is startup-and-manual,
  requestRefreshIntervalSeconds is 0, nextRefreshAt is null and refreshDue is false.

A connected account without its first snapshot returns 503 while a request may
start background recovery. Keep the unavailable state and retry later. An
unconnected account needs operator setup; requests do not connect it.
Health/docs and aggregate endpoints never trigger Miscrits refresh. Fetch at least
one /custom/miscrits data route when rendering the collection page. The backend
continues to fetch get_player as a whole, not once per individual creature, and
reads get_player_collections within the same shared cycle.

## Collector mission sync (3.12.0)

These are one-time collector missions, separate from the daily collector quest.
Use the two new endpoints through your backend with the existing X-API-Key.
Definitions and completion come from the game, never from owned-species guesses.

Definition data example:

```json
[{
  "collectionId": 1,
  "name": "The Original Three",
  "requirements": [{"miscritId": 1, "quantity": 1}, {"miscritId": 2, "quantity": 1}, {"miscritId": 3, "quantity": 1}],
  "reward": {"type": "currency", "id": "platinum", "quantity": 10}
}]
```

Completion data example (illustrative):

```json
{
  "completedCollectionIds": [1, 999],
  "collections": [{"collectionId": 1, "completed": true}, {"collectionId": 2, "completed": false}],
  "unresolvedCompletedCollectionIds": [999]
}
```

Both responses include `definitionCatalog: {hash, version, fetchedAt, checkedAt}`
in the envelope. Compare hash before joining separately fetched responses.
Preserve quantities for repeated requirements and all unknown IDs/reward types.
Join requirements.miscritId to the species catalog, not playerMiscritId.
The game exposes claimed/completed IDs only: no partial submission progress or
separate claimable state is provided. A false completed flag means absent from
the saved game's completion list, not unready or missing owned copies.

For syncing your saved tracker state:

1. Read `sync.components.collectionProgress`. Replace saved game completion only
   when its status is ready, lastAttemptSucceeded is true, and its non-null
   refreshId identifies a successful observation not already applied.
2. Store the exact completedCollectionIds, including unresolved IDs. A validated
   empty list clears the game-derived list. HTTP 503/missing data, malformed data
   and stale/failed progress must never clear it.
3. Persist fetchedAt and refreshId, reject older responses and serialize sync
   writes. UUIDs are opaque. Equal timestamps with different IDs require a
   re-fetch, not lexical UUID ordering. Repeated IDs need no list rewrite.
4. Keep manual overrides separately with their own provenance. Do not overwrite
   manual choices or blend them into the authoritative game list on every sync.
5. If only definitions failed, fresh completion IDs are still usable. The response
   is overall stale, but collectionProgress can be ready. If definitions have never
   loaded, definitionCatalog and data.collections are null and every completed ID
   is unresolved. Keep those IDs for a later successful definitions fetch.

The shared `sync` object contains the latest finished refreshId, startedAt,
finishedAt, atomic:false and components.inventory, collectionDefinitions and
collectionProgress. Each component has status, fetchedAt, refreshId,
lastAttemptAt and lastAttemptSucceeded. A failed component retains its last good
data and successful ID/time; peers can update. Missing completion produces 503
without data, whereas successful empty completion produces 200 with [].

To recompute readiness, require ready inventory and completion with matching
non-null refreshIds. If your separate responses straddled a refresh, re-fetch the
older one with bounded retries. Matching IDs mean one cycle, not an atomic game
snapshot. Definitions may have an older ID while still current after a successful
version check. Definition TTL defaults to 24 hours, but version changes and unknown
completed IDs trigger earlier fetches. No caller refresh scheduler is required.

Keeper and submission advice remain tracker policy: retain the highest-level
copy (rating breaks ties), retain a level-20-or-higher keeper, protect party and
favourites, and reserve distinct extra individuals across missions. Treat eligible
level-1 extras as candidates; higher-level extras need retraining consideration
before recommending another catch. Do not mark multiple missions simultaneously
ready using the same individual. None of this changes game completion flags.

No website changes or game writes are included in the API release. Existing API
credentials and stored account connection remain valid; no reconnect is needed.
See the [API guide](miscrits.md#collector-missions-3120) for full metadata and
partial-failure examples. Public docs and llms.txt carry the same contract.

## Owned individual example

Illustrative, not a live account record:

```json
{
  "playerMiscritId": 101,
  "miscritId": 1,
  "nickname": "My Flue",
  "baseName": "Flue",
  "evolutionIndex": 0,
  "evolutionName": "Flue",
  "displayName": "My Flue",
  "catalogStatus": "resolved",
  "level": 1,
  "rating": "S+",
  "qualityScore": 18,
  "teamSlot": 1,
  "element": "Fire",
  "elementIconUrl": "https://worldofmiscrits.com/fire.png",
  "artwork": {
    "backUrl": "https://cdn.worldofmiscrits.com/miscrits/flue_back.png",
    "avatarUrl": "https://cdn.worldofmiscrits.com/avatars/flue_avatar.png"
  }
}
```

Use playerMiscritId as the owned-record key, miscritId to join catalog data.
Use displayName for the nickname-aware label and evolutionName for canonical
evolution identity. Variants with different miscritId values remain distinct.
Use totalStats for displayed persistent card stats. Each stat can be explained
through baseStats + bonusStats + activeRelicStatBonuses. The six keys are
hp, spd, ea, ed, pa, pd. Qualities are a separate 1..3 value for each stat.
currentHp.displayed and currentHp.maximum are display-ready. Do not render the
raw full-health sentinel as 969 HP. maxLevel means level 35; readyToTrain is
informational and there is no training action in this API.

Artwork uses canonical evolution names, never nicknames. Catalog evolutions
each have artwork; individual/team artwork selects the current form. Avatar art
is suitable for compact portraits. backUrl is a back-facing creature asset,
not a front-facing sprite. Both are public absolute CDN URLs needing no API key.
Provide error placeholders since derived filenames are not availability guarantees.

## Element badges and ability icons (3.11.0)

Use the API's URLs directly; do not infer icons from ability names or the
`accuracy` field. No additional endpoint or authentication setup is needed.

- `elementIconUrl` appears on catalog species, owned individuals, active team
  members and ownership-family rows. It includes combined icons for dual elements.
- `abilities[].iconUrl` appears in catalog responses, including
  `/custom/miscrits/miscrits/:miscritId`. Join using an individual's `miscritId`.
- Keep using `artwork.avatarUrl` / `artwork.backUrl` for creature images.
- Both new fields are nullable. Use a neutral placeholder for null or a failed
  image load. Allow `worldofmiscrits.com` in your image host/CSP configuration,
  alongside the existing `cdn.worldofmiscrits.com`.
- One ability icon represents its primary action. Continue rendering descriptions,
  additional effects and enchantments from their original fields. For example,
  a physical attack with additional healing keeps its physical icon.

Catalog ability fragment:

```json
{
  "id": 238,
  "name": "Laser Focus",
  "type": "Buff",
  "element": "Misc",
  "ap": 20,
  "keys": ["acc"],
  "iconUrl": "https://worldofmiscrits.com/accuracy_buff.png"
}
```

The API follows game-client icon rules, including accuracy buff/debuff distinctions,
damage over time, healing, dual-element attacks and status effects. These are
public website PNGs; game files do not need to be installed or extracted.
Existing cached responses receive icons immediately, without waiting for a game
refresh. Snapshot timestamps and freshness behavior retain their existing meaning.

catalogStatus unresolved means new/unknown species metadata could not be resolved.
Keep the individual visible by its IDs, preserve owned state, and show placeholders
for null names, artwork and calculated stats. Do not fuzzy-match it to another species.

Families contain owned, ownedCount and playerMiscritIds, never a "best" copy.
Apply caller-defined filters, comparisons and goals locally. This API has no
targets, qualifying counts, readiness classifications for families, or rankings.

## Resources

- [API and operator guide](miscrits.md)
- Production docs after deployment: https://api.aniketraj.me/custom/miscrits/docs
- Machine-readable docs after deployment: https://api.aniketraj.me/custom/miscrits/llms.txt
- [Aggregate handoff](frontend-aggregate-handoff.md)

No special game page or separate ownership record is created for the custom
source. Enabled aggregate responses advertise specializedResources with provider
miscrits and basePath /custom/miscrits on steam-3628960.
