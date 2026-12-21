# 56 — iPhone widget + Home connector

Status: **P1 (connector) built, awaiting review/deploy** · owner decisions locked 2026-12-21

## What the owner asked

A Home Screen widget on the iPhone with the key functions:

- switch **a group of lights** on/off (decided: one of the saved **lighting scenes**);
- **open / lock the front door** (LOQED);
- see **solar, consumption, battery and car charging** at a glance;
- **links** into the Home app: Lights, Cooling, Heating;
- switching with a **long-press / hold animation**.

## Decisions (locked)

1. **Build path: a Claude iPhone widget + a Home connector.** The widget runs inside the Claude
   iPhone app (iOS 26.4+). It cannot use our cookie session and may hold no token, so the Home
   API gets a small **remote MCP server with its own OAuth sign-in** ("Home connector"). The owner
   adds it once under Claude → Settings → Connectors; the widget then calls its tools. No App
   Store, no Xcode, no second codebase. (Rejected: a native Swift/WidgetKit app — needs Xcode on
   the mini + an Apple Developer account and a second codebase.)
2. **Hold → tap, then tap again.** iOS widgets receive taps only; a long press always opens the
   system's Edit Widget menu, in *any* widget (native too). Every switch therefore arms on the
   first tap (a bar drains over ~4 s, "Tap again to …") and acts on the second; no second tap →
   it disarms. The Claude host gives us exactly this for any tool that is **not** marked
   read-only or plain-write: the first call is held and the widget shows "Tap again". So
   `front_door` and `gate` are marked `destructiveHint: true` on purpose.
   **Lights = one tap** (owner decision 2026-12-21): `lights_scene` is marked an explicit plain
   write (`readOnlyHint: false, destructiveHint: false`), so the host runs it on the first tap.
   The entrances keep the second tap so a stray tap can't open the house.
3. **Lights = a saved scene**, chosen server-side in Settings (default: the first favourite
   scene, else the first scene). The widget never needs changing to switch to another scene.

## Design

Canvas (private to the owner): https://claude.ai/artifact/H4zv3TCdG8HoDfdSvL9Wg3 — Power design
system, dark control-room. Sizes:

- **Small** — Solar hero (kW) + "Exporting x kW", then Home use, Battery %, Car kW.
- **Medium** — header "Home · <verdict>" + 3 link buttons (Lights, Cooling, Heating); 2×2
  readouts (Solar, Home, Battery, Car) + 2 compact switches (Lights, Door).
- **Large** — header + verdict; 2×2 readouts with sub-facts (export, battery kW + bar, car
  "Solar only"); a "Today" strip (solar area so far + forecast dashed, home-use line); 2 switch
  tiles (scene, front door); 3 links.
- **Lock Screen** — inline "Self-powered · Battery 78%", circular battery ring, rectangular
  verdict/solar/battery bar. **Controls** (Control Centre / Lock Screen buttons) for the door
  and the scene — they only act on an unlocked iPhone.

Colour = meaning (fixed hues): solar `#2EE6A0`, battery `#38D9F5`, home `#C4A6FF` (also
lighting), EV `#8B8CFF`, grid/attention `#F5A524`. Door locked = green lock, unlocked = amber
open lock. Links open `https://home.hirobo.nl/devices?type=lighting|cooling|heating`.

## P1 — the Home connector (this PR)

### Endpoint + transport

- MCP endpoint: **`https://home.hirobo.nl/api/mcp`**, Streamable HTTP, stateless (no session
  affinity needed). Use `@modelcontextprotocol/sdk` (server + its Express auth helpers where
  they fit Express 5; otherwise hand-roll the few endpoints).
- No token → **401** with `WWW-Authenticate: Bearer resource_metadata="https://home.hirobo.nl/.well-known/oauth-protected-resource/api/mcp"`.

### OAuth 2.1 authorization server (inside the Home API)

- Issuer `https://home.hirobo.nl`. Metadata at `/.well-known/oauth-authorization-server` and
  protected-resource metadata at `/.well-known/oauth-protected-resource[/api/mcp]`; also answer
  the same documents under `/api/.well-known/...` as a fallback. Endpoints under `/api/oauth/`
  (`authorize`, `token`, `register`, `revoke`).
- **Dynamic client registration** allowed **only** for redirect URIs on an allowlist:
  `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`.
  Anything else → `invalid_redirect_uri`. Cap registered clients (e.g. 20) and prune unused.
- **PKCE S256 required.** Auth codes single-use, 60 s. Access tokens 1 h, refresh tokens 60 days,
  **rotated** on use (reuse of an old refresh token revokes the family).
- Store **only sha256 hashes** of codes and tokens (same rule as `auth/tokens.ts`). Persist like
  sessions (survive restarts).
- **Authorize = the existing login.** `GET /api/oauth/authorize` with no valid `sid` →
  `/login?next=<consent url>` (add `next` support to the login flow if missing, same-origin
  paths only). With a session: only **admin** may grant. Show a consent screen (SPA route,
  web + mobile, Power design): client name, the scopes in plain words, Allow / Deny.
- Scopes: `home:read` (status), `lights:write` (the widget scene), `door:write` (front door, gates and garage).
  Consent lists all three; the door one can be unticked.

### Tools (keep the surface minimal — this is the house)

| Tool | Annotations | Does |
| --- | --- | --- |
| `home_status` | `readOnlyHint: true` | One call, everything the widget draws (below). Scope `home:read`. |
| `lights_scene` | `destructiveHint: false` (plain write → one tap), `idempotentHint: true` | Input `{ on: boolean }`. `true` → apply the widget scene; `false` → turn its lights off (`applyScene(id, false)`). Returns the new `lights` block. Scope `lights:write`. |
| `front_door` | `destructiveHint: true` | Input `{ action: "open" \| "lock" }` → the LOQED front door (`open` = pull the latch, `lock` = night lock). Scope `door:write` **and** the Settings switch below **and** an admin token. Passes `confirm: true` to the existing guard (the host's second tap is the confirmation). Returns the new `door` block. |
| `gate` | `destructiveHint: true`, `idempotentHint: false` | Input `{ gate: string }` (id or case-insensitive name from `home_status.entrances`) → one 1Control impulse via `soloRequest('activate', { id, confirm: true }, actor, 'claude-connector')`. Same gating as `front_door` (scope `door:write` → Settings switch → admin → gate found). The impulse opens, or closes if open; these entrances report no state. soloRequest keeps its own 15 s per-gate cooldown and logs its Event Viewer entry (trigger `claude-connector`). Not read-only, so the host asks for the second tap. |

`home_status` result (small, flat; null when a source is offline — never invent):

```json
{
  "at": "2026-12-21T14:32:05Z",
  "verdict": "Self-powered",
  "solarKw": 8.4, "homeKw": 1.6, "gridKw": -1.2,
  "battery": { "pct": 78, "kw": 1.9 },
  "car": { "kw": 3.7, "state": "charging", "solarOnly": true },
  "door": { "name": "Front Door", "state": "locked" },
  "lights": { "scene": "Garden", "on": false },
  "entrances": [{ "id": "…", "name": "Bottom gate", "last": "2026-12-21T08:00:00Z", "outcome": "Command accepted" }],
  "today": { "solar": [0, 0, ...24 hourly kW], "home": [...24], "solarForecast": [...24] }
}
```

- `gridKw` negative = export. `battery.pct` = Tesla + Sonnen combined by capacity when both are
  present; `battery.kw` positive = charging. `car` from the car-charger circuit (EV solar/P3
  mode → `solarOnly`). `verdict` reuses the Live screen's verdict logic if it lives server-side,
  else a small server-side equivalent (Self-powered / Exporting / Importing / Battery-powered).
- `door.state`: `locked | unlocked | open | unknown`. `lights.on`: true if any light of the
  scene is on, null if no scene is set.
- `entrances`: the 1Control gates and garage in their saved order; `last` = last impulse (null if
  never), `outcome` = its result (null if none). No open/closed state exists. `[]` when 1Control
  is not connected.
- `today` arrays: hourly averages from the existing 5-min history; forecast from the smart
  forecast. Keep the whole result well under 16 KB.

### Settings → "iPhone widget" card (web + mobile)

- **Widget lights scene** — picker of saved scenes (default first favourite).
- **Allow doors and gates from Claude** — switch, default **on** after the owner grants
  `door:write`; off = `front_door` and `gate` refuse with a clear message. The hint lists the
  front door and each gate it covers.
- **Connected apps** — each OAuth client: name, connected, last used, scopes; **Revoke**.

### Safety

- Every connector write → Event Viewer (`class: action`, trigger source `claude-connector` + client
  name; door under `security`). Failed/denied attempts logged too.
- Rate limit writes per token (e.g. 10/min) and the token endpoint.
- No other tools. No arm/disarm, no battery control, no settings writes via the connector.
- Deploy only disarms if asked: this change does not touch control logic.

### As built — where P1 differs from the plan above

- **OAuth endpoints are hand-rolled** (`apps/api/src/oauth/`); `@modelcontextprotocol/sdk` is used
  only for the MCP server + Streamable-HTTP transport (stateless, `enableJsonResponse`, so plain
  JSON replies, no SSE). `GET`/`DELETE /api/mcp` with a valid token → 405. Reason: the SDK's
  Express auth helpers target Express 4 and would hide the hashing/rotation rules we need to own.
- **Issuer is configurable**: `OAUTH_ISSUER` (default `https://home.hirobo.nl`). The existing
  `publicBaseUrl` defaults to `energy.hirobo.nl`, which is the wrong origin for the connector.
- **Consent plumbing**: `/api/oauth/authorize` validates, then redirects to the SPA route
  `/oauth/consent` (or `/login?next=…` when signed out). The SPA reads/decides through
  `GET`/`POST /api/oauth/consent` (admin session) and navigates to the returned redirect.
  `home:read` and `lights:write` are always granted; only `door:write` can be unticked.
- **Settings card** sits in Settings → Connections (admin only); API is
  `GET`/`PUT /api/settings/iphone-widget` + `DELETE …/apps/:id`.
- **Front door** = the LOQED lock whose name matches /front/i. No such lock → the tool refuses
  (it never falls back to "the first lock"). The lock guard was extracted from the HTTP route into
  one shared `guardedLockCommand()` (routes/locks.ts); both callers use it. `CommandBy` gained an
  optional `source` so Event Viewer rows say `claude-connector`.
- **Tool results**: write tools return `{ ok, message, lights|door }` as text + structuredContent;
  refusals set `isError: true`. Writes are rate-limited at 10/min per grant.
- **`home_status`** calls `getLive()` (the Live screen's own aggregate) rather than duplicating it,
  so each call also records one day-chart sample, same as a `/api/live` poll. Verdict: Importing
  (grid > 0.15 kW) → Battery-powered (battery < −0.15 kW) → Exporting (grid < −0.15 kW) →
  Self-powered. `car.state` is `charging | idle | off`; the car block only exists when a breaker is
  opted into "Solar / P3 charging only". A battery pack that is offline is left out of `battery.pct`.
- **Not verified**: the Caddy block (no `caddy` binary on this machine) and any real device write.

### Infra (manual, owner go-ahead needed)

Caddy only forwards `/api/*` to the API; `/.well-known/*` is served from the web bundle (the
Tesla key lives there). Add to the `:8080` block, before the catch-all `handle`, and mirror it in
`scripts/mini/Caddyfile.snippet`:

```
handle /.well-known/oauth-* {
	reverse_proxy 127.0.0.1:3002
}
```

Applying it means `launchctl kickstart` of Caddy, which **briefly drops every site on the mini**.

## P2 — owner connects it (one time)

Claude → Settings → Connectors → Add custom connector → `https://home.hirobo.nl/api/mcp` → sign in
→ Allow. Set the three tools to **Always allow** (a tool that asks each time blocks the widget).

## P3 — the widget

Built with the Claude iPhone widget builder against the real `home_status` shape (read once with
the owner's yes), published as a private widget artifact: `refreshMinutes` 15, a refresh button
from medium up, the switches calling `lights_scene` (one tap) / `front_door` / `gate` (the host's
"Tap again"). The widget handles both: it shows "Tap again" only after the host holds a call.

## Test plan (P1)

- `node --import tsx --test`: redirect allowlist, PKCE, code single-use/expiry, refresh rotation
  + reuse detection, revoke, hashing at rest, scope checks per tool, door switch off → refused,
  non-admin → refused, 401 + `WWW-Authenticate` shape, `home_status` shape with sources missing.
- Local end-to-end: boot the API, log in with the setup link, run the full OAuth flow with curl
  (register → authorize → consent → token → `tools/list` → `home_status`).
- UI: consent screen + Settings card at desktop and mobile widths.

## Note 2026-12-21 — gates and garage

The owner asked for the bottom gate, top gate and garage (1Control) in the connector too: tool
`gate`, `entrances` in `home_status`, and the door switch/scope now cover doors and gates.
