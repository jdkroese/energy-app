# docs/54 — Tuya: Sync sets up new + re-paired devices, and finds moved ones

## Context (diagnosed live 2026-12-13)

The owner reported two car-charger breakers: one missing from the app, one always offline.
Proven on the mini (registry, `/api/integrations/tuya/local`, a read-only LAN key probe, events.jsonl):

1. **The fleet is the LAN registry only** (docs/51 manual fleet). `localFleetSnapshot()` lists only
   `tuya-local.json` entries that have a key + LAN ip + dp-map. Six devices paired since the
   2026-08-20 harvest are **not in the registry at all**, so they are invisible: Differencial car
   charger, Mushroom, Gate motors, Jacuzzi, Alumbrado arriba (+ CB car charger, below). The
   "Sync from Tuya cloud" button only *reports* `newIds`; it never adds a device.
2. **Re-pairing a device rotates its local_key.** CB car charger (`bfea2f905b9b54ea5aa01y`,
   re-paired 2026-09-13) still answers on 192.168.1.183:6668, but the stored key is rejected at
   every candidate ip → 8,737 consecutive failures, never once OK since the Nov 11 restart.
3. **A v3.5 device that DHCP moves is never found again.** UDP discovery can't decrypt v3.5 frames,
   so nothing updates `lanIp`. Naya Ceiling Fan moved .117 → .121; its stored key works at .121.
   The process already records the unclaimed v3.5 source ips (`v35SightingsUncorrelated`:
   .41 .82 .102 .104 .121 .184 at the time).
4. **The Tuya cloud is dead right now:** `IoT Core service subscription has expired`
   (code **28841002**) since ~2026-10-05. Sync returns HTTP 502, which Cloudflare replaces with
   its own HTML error page, so the Settings card shows a useless error.

The cloud is the only source of a local_key, so new/re-paired devices need it *once*. The owner
will extend the IoT Core trial; everything else must work with zero cloud.

## Goal

One press of **Sync devices** (Settings → Tuya) does the whole job, in-process, no restart, no ops
workflow: refresh keys + add new devices from the cloud, find every unlocated/lost device on the
LAN, save control maps, and report exactly what happened and what still needs the owner. A
zero-cloud background self-heal re-finds devices that only changed address.

## Change 1 — Cloud step: merge keys + new devices into the registry (best-effort)

- Split the raw paged listing out of `listDevices()` (tuya.ts) into `listRawDevices()` returning
  the raw records (`id, name, category, ip, local_key, sub, product_id, online`). `listDevices()`
  keeps its exact current behaviour on top of it.
- New in tuya-local.ts: a **pure** `mergeCloudRecord(entry: LocalDeviceEntry | undefined, rec)`
  → `{ entry, change: 'added' | 'key-rotated' | 'updated' | 'unchanged' }` (exported for tests), and
  `upsertFromCloud(recs)` that applies it to the registry and returns a report.
  Rules:
  - Unknown id → new entry: `lanIp: ''`, `version: ''`, no dpMap, `wanIp` from cloud `ip`.
  - Known id → refresh `name`, `category`, `wanIp`, `productId`, `sub`, `online`.
    **Keep** `lanIp`, `version`, `dpMap`.
  - `local_key` differs and the new one is a valid 16-char key → replace it, change =
    `key-rotated`, and **evict the pooled connection + clear that device's health** so the next
    read uses the new key. An empty/invalid cloud key never overwrites a stored key.
  - `productId` changed (both non-empty) → drop the stored dpMap (different hardware).
  - Never delete a registry entry the cloud didn't return (report it as `missingFromCloud` only).
  - Sub-devices are stored with `sub: true` as today (they stay excluded everywhere).
  - `schedulePersist()` after any change (the running process owns tuya-local.json — no file race).
- Cloud errors: map **28841002** → "Tuya cloud subscription expired — extend the IoT Core trial
  (Tuya IoT console → Cloud → Cloud Services → IoT Core)" and **28841004** → the quota text.
  Treat 28841002 like 28841004 in `request()` (same 60s cool-off, one high-severity connectivity
  event per outage, cleared on recovery) so a dead cloud is not hammered.

## Change 2 — LAN step: find unlocated and lost devices (always runs, zero cloud)

New in tuya-local.ts: `locateOnLan(opts)` returning a report. Built so the network parts are
**injectable** (a `probe(entry, ip, version)` and a `sweep()` function) for unit tests.

- **Targets:** registry entries that are not `sub`, not a gateway category, have a valid key, and
  are (a) missing `lanIp`, or (b) *lost* — `consecutiveFailures >= FAILURE_THRESHOLD` with no
  success since (`lastOkAt` null or older than `lastFailAt`), or (c) just `key-rotated`.
- **Candidate ips, in order:**
  1. the target's own current `lanIp` (covers "same address, new key");
  2. *unclaimed* ips: every source in `v35SightingsByIp`, plus (when `opts.sweep`) every host on
     the LAN /24 with TCP 6668 open — minus any ip held by a **healthy** registry entry (healthy =
     has succeeded and is below the failure threshold). Derive the /24 from
     `os.networkInterfaces()` (private IPv4, non-internal); sweep with ~800ms connect timeout,
     bounded concurrency (~32). Never sweep anything but that one /24.
- **Probe = read-only DP query on an EPHEMERAL connection** (never the pool, never a write):
  connect → (v3.5: session negotiation) → status query → close. Success only if it returns a
  non-empty dps object. Version order: the entry's known version if any; else `3.5` for an ip seen
  in `v35SightingsByIp`; else try `3.5`, `3.4`, `3.3`.
- **Safety/budget:** never two probes to the same ip at once (Tuya devices allow few
  connections); bounded parallelism across ips (~4); stop a target once found and remove that ip
  from the candidates; a hard cap on attempts and on wall time (**≤ 45s** for the whole step —
  the request goes through Cloudflare's ~100s limit). Only one `locateOnLan` in flight at a time
  (a second caller awaits the same promise).
- **On success:** set `lanIp` + `version`, evict the old pooled connection, mark health OK, persist.
  Report `located: [{ id, name, lanIp, version, previousIp, how: 'new' | 'moved' | 'new-key' }]`.
- **Unresolved:** report `unresolved: [{ id, name, reason }]` with `reason` one of
  `'not-found'` (no candidate answered to its key — off, or re-paired and the cloud is down) and
  `'no-key'`.

## Change 3 — Sync orchestration + control maps

`POST /api/integrations/tuya/sync` (keep the route; admin-gated) runs, in order:
1. cloud step (Change 1) — failure is captured in the report, **never thrown**;
2. LAN step (Change 2) with `sweep: true` — runs even when the cloud failed;
3. dp-maps: for every non-sub entry with a key and no dpMap → `dpMapsFor(id)` (only if the cloud
   step succeeded; bounded concurrency);
4. `invalidateFleet()` so the Devices list shows the newly working devices immediately.

It **always returns 200** with a report (no more 502 → Cloudflare HTML):

```ts
interface TuyaSyncReport {
  ts: string;
  cloud: { ok: true; devices: number; added: Named[]; keyRotated: Named[]; renamed: number;
           missingFromCloud: Named[] }
       | { ok: false; error: string };          // friendly text, e.g. subscription expired
  lan: { located: LocatedDevice[]; unresolved: UnresolvedDevice[]; scanned: number; ms: number };
  dpMaps: { captured: Named[]; failed: Named[] } | null;   // null when cloud was unavailable
}
type Named = { id: string; name: string };
```
Log ONE summary event per sync (class `observation`, category `connectivity`, severity `low`, or
`medium` when anything is unresolved), e.g. "Tuya sync: 5 added, 1 key refreshed, 2 found on LAN,
1 not found". Never include a local_key in any response, event or log line.

## Change 4 — Zero-cloud self-heal (background)

A light timer in tuya.ts (or tuya-local.ts — no cloud involved): every **30 min**, plus once ~2 min
after boot, run `locateOnLan({ sweep: false, lostOnly: true })` **only when** local control is on,
at least one target is lost, and at least one unclaimed candidate ip exists. Log one event per
device re-found ("Naya Ceiling Fan found on LAN at .121 (was .117)"). `unref()` the timer and do
not start it under `node --test` (gate it like the discovery listener — tests must exit).

## Change 5 — Settings → Tuya (one responsive component, web AND mobile)

- Rename the button **"Sync from Tuya cloud" → "Sync devices"**, with a one-line hint under it:
  "Adds new devices, refreshes keys after re-pairing, and finds devices that moved on your network."
  Busy state while running (it can take up to ~50s).
- Show the report as a compact result block (Power design system — dark control-room, mono
  numerals, existing tokens only): a cloud line (green "Cloud: 49 devices · 5 added · 1 key
  refreshed" or danger-coloured friendly error + "LAN search still ran"), a "Found on your network"
  list (name · ip, "moved from .117" / "new key"), "Control maps saved for N devices", and a
  "Still not reachable" list with the plain reason ("No answer to its key — check power, or
  re-pair it in Smart Life and Sync again").
- Add a persistent **"Needs attention"** list fed by `GET /api/integrations/tuya/local` (extend the
  web `TuyaLocalStatus` type with `devices` + a per-device `state`): devices that are not working
  locally, each with a plain reason — `No network address yet`, `Not answering (key changed or
  powered off)`, `No control map yet`. Hide sub-devices and gateways. Nothing shown when empty.
- Mobile (<768px): rows wrap, no horizontal overflow, the button is a ≥40px touch target, long
  device names truncate with ellipsis. Desktop: same component, same order.
- Backend: extend `getDiagnostics()` devices with `state: 'ok' | 'no-key' | 'no-lan-ip' |
  'not-answering' | 'no-dp-map' | 'sub' | 'unsupported-version'` (derived, never the key).

## Non-goals

- No change to the manual-fleet semantics (docs/51) or the per-write cloud fallback (docs/44).
- No MAC/ARP-based location, no v3.5 discovery decryption, no writes to any device while probing.
- No Prettier; match the hand formatting (single quotes, semicolons, ~120 cols).

## Tests (`cd apps/api && TUYA_LOCAL_ENABLED=0 node --import tsx --test <files>` — NOT vitest)

`TUYA_LOCAL_ENABLED=0` is required: importing tuya-local otherwise binds UDP sockets and the test
process never exits. Cover:
- `mergeCloudRecord`: added; key-rotated (keeps lanIp/version/dpMap); empty cloud key never
  overwrites; rename; productId change drops dpMap; sub flag.
- Candidate selection: own ip first; unclaimed = sightings + sweep minus healthy-claimed ips.
- `locateOnLan` with injected probe/sweep: finds a moved device; finds a new-key device at the same
  ip; marks not-found; never probes one ip concurrently; respects the attempt/time cap; a second
  concurrent call shares the first run.
- Sync orchestration: cloud failure (28841002) → 200 report with friendly error, LAN step still
  ran, `dpMaps: null`; success path adds + rotates + captures.
- Self-heal gate: no run when nothing is lost or no unclaimed candidate exists.
- Both `pnpm --filter @energy/api typecheck` and `pnpm --filter @energy/web typecheck` clean;
  `pnpm --filter @energy/web build` succeeds.

## Acceptance (verified on the mini after deploy)

1. With the cloud still expired: Sync returns a 200 report whose cloud line says the subscription
   expired; the LAN step re-finds **Naya Ceiling Fan at .121** and it reads OK.
2. After the owner extends the IoT Core trial: one Sync adds Differencial car charger, Mushroom,
   Gate motors, Jacuzzi and Alumbrado arriba, refreshes the CB car charger's key, locates all of
   them on the LAN, saves their control maps — and they appear in the app (new ones under
   "needs setup"), online, with no restart.
3. Settings → Tuya shows the report and the "Needs attention" list correctly on desktop and mobile.
