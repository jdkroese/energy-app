# LOQED smart locks — Phase 1 (local bridge connector + Doors UI)

**Context:** The owner has **two LOQED Touch smart locks**, each with its own LOQED bridge on
the house Wi-Fi, the same LAN as the mini. Phase 1 adds them to the app as a new **Doors**
category, following the LAN-local pattern of Airzone, Rain Bird and Sonos:
- the connector and protocol port, with tests;
- read state over the bridge's local HTTP API;
- manual Lock / Unlock / Open;
- instant state updates through signed bridge webhooks;
- Event Viewer, Status board and alerts;
- a Settings connection card.

It ships for web (≥768px, `ctx.desktop`) **and** mobile (<768px) in the "Power" design system.

> ⚠️ This integration actuates the **house doors**. The app is reachable from the internet
> (home.hirobo.nl), so the permission model below is part of the spec, not polish. The PR is
> **owner-reviewed, not auto-merged**.

## Owner decisions (2026-12-17)

1. **Remote unlock:** **admin only**, with **hold-to-confirm** in the UI and every command logged.
   **Lock** is one tap for any signed-in user, including the wall-tablet kiosk. The kiosk can
   **never** unlock or open.
2. **Automations:** **none in Phase 1.** **Nothing ever unlocks automatically**, in any phase.
   Locks are kept out of rules, schedules, scenes, rooms and "all off" by construction: they
   are **not** added to `/api/devices`, `rooms.ts`, or the API's `DeviceType` union.
3. **API choice:** use the **local bridge API** only. No LOQED cloud. LOQED went bankrupt in
   May 2024 and Shelly bought the assets, so the cloud's future is uncertain. The cloud
   Integrations API token also expires every 180 days.
4. **Arm gate:** manual lock commands are **not** gated on the Devices arm. The arm governs
   autonomous control, and a disarmed control layer must never stop you locking your door.

## The real hardware (LAN scan, 2026-12-17)

Both bridges answer `GET http://<ip>/status` without authentication:

| Bridge IP | `bridge_mac_wifi` | State at scan | Battery | Wi-Fi | BLE (bridge↔lock) |
| --- | --- | --- | --- | --- | --- |
| `192.168.1.122` | `70b8f61a9a4c` | `night_lock` | 72 % | 91 | 88 |
| `192.168.1.196` | `e831cd1a1bd0` | `open` | 100 % | 51 | **20 (weak)** |

Real `/status` bodies, to use **verbatim as test fixtures**:

```json
{"battery_percentage":72,"battery_type":"NICKEL_METAL_HYDRIDE","battery_type_numeric":1,"battery_voltage":10.243,"bolt_state":"night_lock","bolt_state_numeric":3,"bridge_mac_wifi":"70b8f61a9a4c","bridge_mac_ble":"70b8f61a9a4e","lock_online":1,"webhooks_number":0,"ip_address":"192.168.1.122","up_timestamp":1797518366,"wifi_strength":91,"ble_strength":88}
{"battery_percentage":100,"battery_type":"NICKEL_METAL_HYDRIDE","battery_type_numeric":1,"battery_voltage":10.835,"bolt_state":"open","bolt_state_numeric":1,"bridge_mac_wifi":"e831cd1a1bd0","bridge_mac_ble":"e831cd1a1bd2","lock_online":1,"webhooks_number":0,"ip_address":"192.168.1.196","up_timestamp":1797518464,"wifi_strength":51,"ble_strength":20}
```

These look like original LOQED bridges, not the Shelly BLU Gateway; the field set matches Home
Assistant's `StatusMessage`. Neither bridge has webhooks yet (`webhooks_number: 0`). `up_timestamp`
is current epoch time, so the bridge clocks are NTP-synced, which matters for the 15-second
command validity. The bridges don't report a name, so the owner names each lock in Settings.

---

## Protocol

LOQED documents the endpoints but **not** the command signature (their reference page
app.loqed.com/Bridge-API-example returns 404). The byte layout below is ported from Home
Assistant's open-source **loqedAPI** (github.com/mikewoudenberg/loqedAPI,
`src/loqedAPI/loqed.py`, BSD-2-Clause), which is what HA's `loqed` integration uses. Bridge
endpoints are **plain HTTP on port 80**.

### Credentials, per lock (entered by the owner in Settings; never committed)

- **Lock key secret**: base64 text. HMAC key = `base64decode(secret)`.
- **Lock key local id**: integer 0–254. This is the local id of the API key the owner creates
  at app.loqed.com, under the lock's Keys → Add API key.
- **Bridge key**: base64 text from the lock's "Integration information" at app.loqed.com.
  LOQED's docs say it is shown **double**-base64-encoded, while HA decodes it once. Normalise:
  1. Decode once.
  2. If that gives 32 bytes, use them.
  3. Otherwise, if the decoded bytes are ASCII base64 text, decode again and require 32 bytes.
  4. Otherwise reject the key as invalid.

### Read state: `GET /status` (no auth)

Fields: `bolt_state` (`open` | `day_lock` | `night_lock`, and `unknown` is possible),
`bolt_state_numeric` (1 | 2 | 3, 0 for unknown), `lock_online` (0 | 1), `battery_percentage`
(−1 while offline, which means `null`), `battery_type`, `battery_voltage`, `bridge_mac_wifi`,
`bridge_mac_ble`, `wifi_strength`, `ble_strength`, `webhooks_number`, `ip_address`,
`up_timestamp`. Check `lock_online` before trusting the bolt state. Parse defensively, because
unknown extra fields may appear.

### Lock command: `GET /to_lock?command_signed_base64=<urlencoded b64>`

The signed command is **valid for about 15 seconds**. Build it fresh for every send and
**never log it**: it is replayable within that window.

```
HMAC input (13 B) = protocol 0x02 | command_type 0x07 | now_sec u64 BE (8) | key_local_id u8 | device_id 0x01 | action u8
digest            = HMAC-SHA256(key = base64decode(secret), HMAC input)   (32 B)
command (53 B)    = messageId 8×0x00 | 0x02 | 0x07 | now_sec u64 BE (8) | digest (32) | key_local_id u8 | 0x01 | action u8
query value       = encodeURIComponent-equivalent of base64(command)  (HA uses Python quote(): '+'→%2B, '='→%3D, '/' kept)
actions           = 1 OPEN (unlock + pull latch) · 2 DAY_LOCK (unlocked, latch only) · 3 NIGHT_LOCK (locked)
```

- **HTTP 200** means the bridge **accepted** the command. It does not prove the bolt moved:
  confirm by state (see Pending commands below).
- **HTTP 401** means the signature was rejected: wrong key secret or key id, or clock skew.
  Surface it as "Lock key rejected: check the API key in Settings".
- **Encoding:** `encodeURIComponent` also encodes `/` as `%2F`. Both forms decode to the same
  value. Prefer an exact match to HA by encoding only `+` and `=`.

### Webhook management (signed with the bridge key)

Signing uses headers `TIMESTAMP: <now_sec decimal>` and `HASH: <lowercase hex SHA-256>`. This
is plain SHA-256, not HMAC. Integers are unsigned big-endian.

| Call | Hash input |
| --- | --- |
| `GET /webhooks` (list → JSON array of `{id, url, trigger_*}`) | `now_sec u64 BE` ‖ bridgeKey(32) |
| `POST /webhooks` JSON `{url, trigger_state_changed_open, …}` | `utf8(url)` ‖ `flags u32 BE` ‖ `now_sec u64 BE` ‖ bridgeKey |
| `DELETE /webhooks/<id>` | `id u64 BE` ‖ `now_sec u64 BE` ‖ bridgeKey |

Trigger flag bits, each sent as its own `0|1` body key:

| Bit | Body key |
| --- | --- |
| 0 | `trigger_state_changed_open` |
| 1 | `trigger_state_changed_latch` |
| 2 | `trigger_state_changed_night_lock` |
| 3 | `trigger_state_changed_unknown` |
| 4 | `trigger_state_goto_open` |
| 5 | `trigger_state_goto_latch` |
| 6 | `trigger_state_goto_night_lock` |
| 7 | `trigger_battery` |
| 8 | `trigger_online_status` |

Register with **flags = 511**, meaning all nine triggers.

Limits and errors:
- The original bridge holds **at most 10 webhooks**; POST returns 500 when full or for a
  duplicate.
- POST returns 200 with no id; list again to find the new id.
- 401 means a bad hash or clock skew. The bridge allows about 15 seconds of skew.

### Incoming webhook (bridge → us, JSON POST with `TIMESTAMP` + `HASH` headers)

- Verify `HASH == sha256(rawBodyBytes ‖ timestamp u64 BE ‖ bridgeKey)`, hex, compared with
  `crypto.timingSafeEqual`.
- Reject when `|now − timestamp| > 30 s`. HA uses 10 s; we allow 30 s and log the skew.
- Missing headers → 400. Bad hash or stale timestamp → 401.
- If the body carries `mac_wifi`, it must equal the lock's MAC.

Body fields:

| Field | Values / notes |
| --- | --- |
| `requested_state` | `OPEN`, `DAY_LOCK`, `NIGHT_LOCK`, `UNKNOWN` |
| `requested_state_numeric` | |
| `event_type` | Normalise case-insensitively: `state_changed_*` = state **reached**; `go_to_state_*` / `goto_*` = **transition starting**; also battery and online-status events |
| `key_local_id` | `255` = unknown |
| `battery_percentage` | `-1` while offline |
| `battery_type` | |
| `wifi_strength` | |
| `ble_strength` | `-1` = bridge has lost the lock over BLE |
| `mac_wifi`, `mac_ble` | |

Treat a battery event or an online-status event as a partial status update.

---

## Golden test vectors (computed with the HA reference code; fake keys)

Generated by running loqedAPI's exact Python byte-building with these fake inputs. The TypeScript
port **must reproduce every value**.

```
secretB64          = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="      (bytes 0x01..0x20)
bridgeKeyB64       = "ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A="      (bytes 0x21..0x40)
bridgeKeyB64Double = "SVNJakpDVW1KeWdwS2lzc0xTNHZNREV5TXpRMU5qYzRPVG83UEQwK1AwQT0="  (must normalise to the same 32 bytes)
nowSec = 1797518366, keyLocalId = 3

command(OPEN=1)       base64 = "AAAAAAAAAAACBwAAAABrI/QeYtwq35VgG7IYJh8ROu2x5D0jc4+fMr2RQ6k4IgXJ5UIDAQE="
                      quoted = "AAAAAAAAAAACBwAAAABrI/QeYtwq35VgG7IYJh8ROu2x5D0jc4%2BfMr2RQ6k4IgXJ5UIDAQE%3D"
command(DAY_LOCK=2)   base64 = "AAAAAAAAAAACBwAAAABrI/QeoTe4NI4ZWhjXNPi08P64RSdDWcVfXH+lGPuMIeDuCLwDAQI="
command(NIGHT_LOCK=3) base64 = "AAAAAAAAAAACBwAAAABrI/QekKjCpUK4NJAcbtk4v3waE9/Cy7er2n00LaVey2lwFnsDAQM="
(all commands decode to 53 bytes)

webhook list hash     = "d7ea80272e30134d729de24572d2cff290977198d5036de9b1d2a6c2cd3b9f42"
webhook create        url = "http://192.168.1.138:3019/lan/loqed/loqed-70b8f61a9a4c", flags = 511
                      hash = "2e9c65e35d600a9cf8c1316ad8bef52890ca91f7efc601dfc1c6000a5be20f06"
webhook delete id=7   hash = "a60bfa5e04418bd7aee89acc4c2e15a09f061e36a04382f8b68e5d2ce6d0e361"
callback              body = {"mac_wifi":"70b8f61a9a4c","requested_state":"NIGHT_LOCK","event_type":"STATE_CHANGED_NIGHT_LOCK","key_local_id":3}
                      timestamp = 1797518366
                      hash = "785c9b783d91ae85b7eb3823553517223aaa67110b76baf74bad26be03e93567"
```

The callback body is the exact byte string shown, with no spaces.

---

## Backend (apps/api)

### Store: `store.ts`, additive, with a defensive hydrate

```ts
/** LOQED smart locks (docs/55) — one entry per lock/bridge. A lock with only a host is
 *  READ-ONLY (status + poll); keySecret+keyLocalId enable commands; bridgeKey enables webhooks. */
loqed?: { locks: LoqedLockConfig[] } | null;   // in IntegrationsState

interface LoqedLockConfig {
  id: string;            // `loqed-<bridge_mac_wifi>` — stable across DHCP moves
  name: string;          // owner-given, e.g. "Front door"
  host: string;          // bridge IP
  mac: string;           // bridge_mac_wifi (lowercase hex, no separators)
  keySecret?: string;    // base64 — SECRET
  keyLocalId?: number;   // 0..254
  bridgeKey?: string;    // base64 (single or double) — SECRET
  keyNames?: Record<string, string>; // key_local_id → label for event attribution ("Joris phone")
}
```

- Do **not** add `'locks'` to the API's `DeviceType` union, so rules can never target a lock.
- Hydrate drops malformed entries. Secrets never leave the server.

### Protocol module: `connectors/loqed/protocol.ts` (pure, no I/O)

Exports:
- `buildCommand(action, keyLocalId, secretB64, nowSec)` returns `{ b64, quoted }`.
- `listHash`, `createHash`, `deleteHash`.
- `verifyCallback(rawBody: Buffer, tsHeader, hashHeader, bridgeKey, nowSec, toleranceSec)`
  returns `ok | reason`.
- `normaliseBridgeKey(text)` returns a 32-byte `Buffer` or throws.
- `parseStatus(json)` returns `LoqedStatus`.
- `parseWebhook(json)` returns a normalised event: `kind: 'reached' | 'transition' | 'battery' |
  'online'`, target state, keyLocalId, battery, signal.
- `boltFromAny(stringOrNumber)` returns `'open' | 'day_lock' | 'night_lock' | 'unknown'`.

Use only Node `crypto`.

### Connector: `connectors/loqed/index.ts`, modelled on `rainbird.ts` and `airzone.ts`

- `isConfigured()` is true when at least one lock has a `host`.
- **Per-bridge request mutex:** one in-flight request per bridge, a promise chain like Rain
  Bird's.
- **Timeouts** via `fetch` + `AbortController`: 3 s for reads, 5 s for commands and webhook
  management.
- **Cache:** an in-memory cache per lock holds `LockView`:
  - `{ id, name, host, mac, online (bridge reachable && lock_online), bridgeReachable, bolt,
    transition?: target, battery|null, batteryType, wifi, ble, lastChangeAt, lastChangeBy?,
    pending?, canCommand (has keySecret+keyLocalId), webhook: { registered: boolean, url,
    lastReceivedAt? }, lastError? }`.
  - `getLocks()` returns the cache. It refreshes when older than about 5 s, and on cold start.
- **Poll loop:** `startLoqedCoordinator()` registers in `index.ts` next to the other
  coordinators.
  - Poll each bridge's `/status` every **30 s**, and every **1 s while a command is pending**.
  - Diff against the cache. A changed bolt state, if no webhook already reported it, logs a
    state-change event.
  - The whole tick is wrapped: it never throws into boot.
- **Webhooks:** `ensureWebhooks(lock)` runs on boot (about 10 s after start), after an
  integration save, and every 30 min.
  - List the bridge's webhooks. If none has **our** URL, POST it with flags 511.
  - DELETE any webhook whose URL contains `/lan/loqed/` but isn't ours (a stale IP or port).
  - **Never touch foreign webhooks**, such as Home Assistant's.
  - When the bridge is full (10), set `lastError` and keep polling.
  - Requires `bridgeKey`. Without it, polling only.
- **Commands:** `command(id, action: 'lock' | 'unlock' | 'open', by: {userId, name, role})`
  maps to 3 / 2 / 1.
  - Requires `canCommand`.
  - **Rate limit: 6 commands per minute per lock**; beyond that, reject with 429 and a
    message.
  - Builds a fresh command and sends it. On 200, set `pending = { target, by, at, until: now+20s }`.
  - Pending clears when the target state is reached (by webhook or poll). That logs an action
    event with `ok: true`.
  - If 20 s pass without the target, log `ok: false` with "Lock did not confirm" and set
    `lastError`.
- **Webhook handler:** `handleWebhook(lockId, rawBody, headers)` verifies the signature (above),
  parses, updates the cache, and logs events.
  - Attribution order:
    1. A matching `pending` means "via app (user name)".
    2. Otherwise `keyNames[key_local_id]` if set.
    3. Otherwise `key_local_id === our keyLocalId` means "Home app".
    4. Otherwise `255` or absent means "at the door".
    5. Otherwise "key #N".
- **Discovery:** `discover()` scans the mini's own /24 with `GET /status`, using
  `lanIpv4()` from `routes/media.ts` (export it).
  - 1.5 s timeout, concurrency 32.
  - Returns `[{ host, mac, bolt, lockOnline, battery, configured }]`, where `configured` means
    the MAC is already in the store.
- **Logging hygiene:** never log a secret, a bridge key, a signed command or a `HASH`.

### LAN webhook listener: `routes/media.ts`

The main API binds `127.0.0.1` behind the proxy, so the bridges can't reach it. **Reuse the
existing LAN listener** (`startMediaLanListener`, `0.0.0.0:MEDIA_PORT`, default 3019, already
reachable from the LAN because the Sonos speakers use it). Add **exactly one** more route:
`POST /lan/loqed/<lockId>`.
- Body cap 16 KB. Read the raw bytes yourself, since this is a raw `http.createServer`.
- POST only. The dispatch must not need Express.
- Respond 200 `ok` as soon as verification passes. Return 400 or 401 as above, and 404 for an
  unknown lock.

Update the listener's header comment: it now serves the siren clip **and** signed LOQED
callbacks, nothing else. Add `lanBaseUrl()` (`LAN_BASE_URL`, otherwise
`http://<lanIpv4>:<mediaPort>`) and use it for both `alarmMediaUrl()` (no behaviour change)
and the webhook URL `${lanBaseUrl()}/lan/loqed/${lock.id}`.

### Routes: `routes/locks.ts`, registered in `index.ts`

| Route | Auth | Notes |
| --- | --- | --- |
| `GET /api/locks` | any signed-in | `{ connected, context: { deviceCount }, locks: LockView[] }` with no secrets; `connected:false` with empty `locks` when unconfigured |
| `GET /api/locks/:id` | any signed-in | one `LockView` |
| `POST /api/locks/:id/command` `{ action, confirm? }` | `lock`: any signed-in incl. kiosk; `unlock`/`open`: **admin only** and body must carry `confirm: true` | returns `{ accepted, pending }`; errors as `{ error }` with 400/401/403/429/502 |
| `GET /api/integrations/loqed` | any signed-in | per lock: `{ id, name, host, mac, hasKeySecret, hasBridgeKey, keyLocalId, keyNames, webhook }`; **never** secrets |
| `POST /api/integrations/loqed/discover` | admin | LAN scan |
| `POST /api/integrations/loqed/test` | admin | `{ host, bridgeKey? }` → reachability + MAC via `/status`; with a bridge key, a signed `GET /webhooks` (401 = "bridge key rejected") |
| `PUT /api/integrations/loqed/locks/:id` | admin | upsert `{ name, host, keySecret?, keyLocalId?, bridgeKey?, keyNames? }` |
| `DELETE /api/integrations/loqed/locks/:id` | admin | best effort: delete our webhook from the bridge, then remove from the store |

Upsert rules:
- **Probe `/status` before persisting.** The id comes from the probed MAC.
- An empty secret field keeps the stored one.
- After saving, `ensureWebhooks`.
- The lock key **cannot be validated without moving the lock**, so don't try. Report
  `keyStatus: 'untested'` until the first command succeeds (`'ok'`) or gets a 401
  (`'rejected'`).

Use `requireAuth`, `requireKioskOrAdmin` and `requireAdmin` from `auth/middleware.ts`. The
lock/unlock split happens inside the handler, by role and action.

### Events: `events.ts`, existing `'security'` category

- **Action** events for every command: requested, confirmed, failed, rate-limited, or denied
  (403). The trigger is source `'user'` with who sent it.
- **Observation** events for every state change, with attribution text, e.g.
  "Front door locked: at the door", "Back door unlocked: via app (Joris)".
- `device` = the lock id. Add locks to `device-index.ts` (type `'locks'`) so names render and
  rows link to `/devices?type=locks`.

### Alerts: `routes/alerts.ts` + `alert-loop.ts`, following the existing rule pattern

- `rule-lock-offline`: the bridge is unreachable, **or** `lock_online === 0`, **or** BLE is −1.
  Add it to `DEBOUNCE_RULES` so it needs about 3 consecutive ticks.
- `rule-lock-battery`: ≤ 20 % is a warning, ≤ 10 % is danger.

Both are enabled by default and use the existing notify fan-out.

---

## Frontend (apps/web): web **and** mobile, "Power" design system

### Device-type registry and nav

- Add a built-in type `{ type: 'locks', label: 'Doors', icon: 'lock', hue: <pick to match the
  registry>, built: true }` to `lib/deviceTypes.ts`, and add `'locks'` to the **web** device-type
  union in `lib/types.ts`.
- In `screens/Devices.tsx`, the count comes from `/api/locks` `context.deviceCount`, like
  speakers. The panel is a bespoke `LocksPanel`, like `SpeakersPanel` at `t === 'speakers'`.
- Add `{ to: '/devices?type=locks', label: 'Doors', icon: 'lock' }` to `NAV_DEVICES` in
  `components/shell/nav.ts`, after Heating. The mobile More sheet picks it up automatically.
- `lib/api.ts` gets `api.locks.list()`, `get(id)`, `command(id, action, confirm?)` and
  `api.integrations.loqed*`. Add the types to `lib/types.ts`. If `lib/mock.ts` mocks endpoints
  for demo mode, add two mock locks.

### `LocksPanel` (new file `screens/Locks.tsx`, exported panel)

**One card per lock.** Desktop shows the cards side by side (2 columns); mobile stacks them
full-width. Each card has:

- **Name**, plus a big **state block** with an icon and a word:

  | State | Icon | Word | Tone |
  | --- | --- | --- | --- |
  | Locked (`night_lock`) | `lock` | Locked | calm green/ok |
  | Unlocked (`day_lock`) | `lock-open` | Unlocked | amber |
  | Open (`open`) | `door-open` | Open | amber |
  | Unknown | | Unknown | grey |
  | Offline | | Offline | dim, with a "bridge unreachable" or "lock out of Bluetooth range" sub-line |

  A transition shows "Locking…", "Unlocking…" or "Opening…" with a subtle pulse.
- A **last-change** line, e.g. "Locked 12 min ago · at the door". Use mono numerals for times.
- A **meta row**: battery % (amber ≤ 20, danger ≤ 10) and signal bars for **Wi-Fi** and
  **Bluetooth** (amber below 30). The back-door bridge is at BLE 20 today, so amber is expected.
- **Actions:**
  - **Lock** is one tap, for every role, and is disabled when already locked or offline.
  - **Unlock** and **Open** are **hold-to-confirm**, admin only. For non-admins they are hidden
    and replaced by the small note "Unlocking is admin-only". They are disabled when offline
    or when the lock key is missing.
  - Touch targets are **≥ 44 px** on mobile.
- After a command is accepted, poll `GET /api/locks/:id` every 1 s until it reaches the target
  or the pending state expires. Show the result inline (an ok tick, or the error text).
- A compact **Recent activity** list: the last 8 `security` events for this lock from the
  events API, if the API makes filtering by device easy. Otherwise link to the Event Viewer
  filtered to `security`.

**Hold-to-confirm:** add a new reusable `components/ui/HoldButton.tsx`.
- Hold for 1.2 s with a progress fill; releasing early cancels.
- Works with pointer **and** keyboard: hold Space or Enter.
- It carries `aria-label` text like "Hold to unlock Front door".
- It respects `usePrefersReducedMotion`: with reduced motion, the fill is static and the hold
  is still required.

**Empty state:** when no lock is configured, explain the integration and link to Settings →
Connections → LOQED.

### TopBar `DoorsPill` (`components/shell/DoorsPill.tsx`, mounted after `WaterPill`)

It renders nothing when unconfigured. Polling is gentle (20 s).

| Situation | Pill shows |
| --- | --- |
| All locked | `lock` icon + "2 locked" (calm) |
| Any unlocked or open | amber, e.g. "1 unlocked" or "Back door open" |
| Any offline | grey |

Clicking goes to `/devices?type=locks`. On mobile (<768) mirror `WaterPill`'s narrow behaviour:
icon + count only.

### System Status (`screens/SystemStatus.tsx`)

- **Connectivity tile:** a `'locks'` "Doors" tile with the `lock` icon and an online/total
  detail, using the existing `subTile` pattern.
- **Subsystem health row:** per-lock chips for state, battery and signal.
- In `components/status/resolve.ts`, the "Doors" tile opens `/devices?type=locks`.

### Settings → Connections: "LOQED locks" card (`screens/Settings.tsx`, same accordion as Rain Bird)

**Find bridges** (admin) lists discovered bridges with IP, MAC and current state. Each has an
**Add**, which prefills the host.

Per configured lock:
- **Fields:** name, bridge IP, lock key secret (password field; shows "stored" when
  `hasKeySecret`), key local id, bridge key (password field), and optional key names (id →
  label rows).
- **Buttons:** Test, Save, Remove.
- **Status:** a pill for reachable/unreachable, plus:
  - "Commands: enabled / read-only (no lock key)";
  - "Webhook: registered at <url> · last event 3 min ago" / "polling only (no bridge key)";
  - `keyStatus` untested, ok or rejected.
- **Help text:** how to get the keys at app.loqed.com, plus a warning that the bridge's local
  API is unencrypted HTTP on the home network, so never port-forward it.

Non-admins see it read-only.

### Wall tablet (kiosk)

Add a **Doors** tile to the tablet launcher (`screens/tablet/TabletHome.tsx`). It opens a
`TabletDoors` screen in the tablet shell's existing routing:
- Big state per lock.
- A **Lock** button only. No Unlock or Open on the wall, ever. The server enforces this too.

---

## Out of scope (Phase 1)

- Automations of any kind:
  - nightly auto-night-lock;
  - lock on alarm or away;
  - a "left unlocked" reminder.
- LOQED cloud APIs, including user-name attribution through cloud webhooks.
- Lock settings (twist assist, touch-to-lock, etc.).
- Automatically relocating a bridge that moved IP. The owner sets DHCP reservations instead.
- Shelly BLU Gateway specifics.
- Adding locks to rooms, scenes, rules or `/api/devices`.

## Phase 2 candidates (owner to decide later)

- A "Door left unlocked after 23:00" push reminder.
- An optional shadow-first auto-night-lock.
- "Lock all doors" when the house alarm triggers. This is a safety trade-off, because people
  need to be able to get out, so it is the owner's call.
- A cloud fallback.
- Re-locating a moved bridge by MAC.

## Done / verification

- `connectors/loqed/protocol.test.ts` (`node --import tsx --test`, the repo's API test runner)
  covers:
  - **every golden vector** above, including the double-base64 bridge key;
  - callback verification: ok, bad hash, stale timestamp, MAC mismatch;
  - `parseStatus` on both real fixtures;
  - `parseWebhook` for reached, transition, battery and online events.
- `pnpm -C apps/api typecheck` and `pnpm -C apps/web typecheck` are clean, and
  `pnpm -C apps/web build` succeeds.
- Do **not** run Prettier `--write` (see CLAUDE.md). Hand-match the surrounding style.
- Inert when unconfigured: no LAN calls, no listener route side effects, and nothing changes in
  the UI.
- **No command is ever sent to the real locks during development.** Read-only `GET /status`
  against `192.168.1.122` / `192.168.1.196` is fine for local verification.

### Owner must verify on the real locks (after deploy, with keys entered)

1. **Lock** from the app on a lock that is unlocked, and confirm the bolt moves and the UI
   confirms within a few seconds. Night-lock is the safe direction, so test it first.
2. Webhook registration succeeds (`webhooks_number` becomes 1 on each bridge) and manual
   operation at the door shows up within about 1 s.
3. **Unlock** and **Open** from the app, with hold-to-confirm, as admin.
4. The back-door bridge's BLE signal is 20 %. If commands are flaky there, move the bridge
   closer to the lock.
