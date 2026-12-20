import dotenv from 'dotenv';
import { resolve } from 'node:path';

// In production the env is provided by systemd (EnvironmentFile=/opt/energy/.env).
// In dev, load the repo-root .env (cwd is apps/api when started via `pnpm --filter`).
if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: resolve(process.cwd(), '../../.env') });
  dotenv.config(); // also a local .env if present (does not override)
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.API_PORT ?? 3002),
  host: process.env.API_HOST ?? '127.0.0.1',
  // Public origin the app is reachable at from the internet — used to build the Spotify
  // OAuth redirect URI (${publicBaseUrl}/api/spotify/callback). Owner-configurable; defaults
  // to the production host. (Mirrors the LAN_BASE_URL knob the Sonos media path uses.)
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? 'https://energy.hirobo.nl').trim().replace(/\/+$/, ''),
  oauth: {
    // Issuer / public origin of the Home connector's OAuth server + MCP endpoint (docs/56).
    issuer: (process.env.OAUTH_ISSUER ?? 'https://home.hirobo.nl').trim().replace(/\/+$/, ''),
  },
  auth: {
    // Break-glass only. When AUTH_DEBUG_SECRETS=1 the server logs raw login OTP
    // codes + password-reset links to the journal. OFF by default so secrets
    // never hit production logs; enable temporarily for manual recovery, then
    // unset. (Reset links also go out by email via Resend, so this is rarely needed.)
    debugSecrets: process.env.AUTH_DEBUG_SECRETS === '1',
  },
  sonnen: {
    host: process.env.SONNEN_HOST ?? '192.168.1.197',
    token: process.env.SONNEN_API_TOKEN ?? '',
  },
  tesla: {
    audience: process.env.TESLA_AUDIENCE ?? 'https://fleet-api.prd.eu.vn.cloud.tesla.com',
    tokenUrl:
      process.env.TESLA_TOKEN_URL ?? 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token',
    clientId: process.env.TESLA_CLIENT_ID ?? '',
    clientSecret: process.env.TESLA_CLIENT_SECRET ?? '',
    refreshToken: process.env.TESLA_REFRESH_TOKEN ?? '',
    siteId: process.env.TESLA_ENERGY_SITE_ID ?? '',
  },
  intesis: {
    // "AC Cloud Control" (Intesis) — Panasonic Etherea WiFi modules. Creds are
    // normally set in-app (Settings → Connect AC Cloud); env is a fallback.
    apiBase: process.env.INTESIS_API_BASE ?? '',
    username: process.env.INTESIS_USERNAME ?? '',
    password: process.env.INTESIS_PASSWORD ?? '',
  },
  panasonic: {
    // Panasonic Comfort Cloud — native WiFi modules (CS-Z / CS-XZ series).
    // Creds are the same login used in the Comfort Cloud mobile app.
    // Normally set in-app (Settings → Connect Panasonic CC); env is a fallback.
    username: process.env.PANASONIC_CC_USER ?? '',
    password: process.env.PANASONIC_CC_PASS ?? '',
  },
  tuya: {
    // Tuya Cloud project — normally set in-app (Settings → Connect Tuya); env is
    // a fallback. Region is the datacenter (eu for Spain).
    region: process.env.TUYA_REGION ?? 'eu',
    accessId: process.env.TUYA_ACCESS_ID ?? '',
    accessSecret: process.env.TUYA_ACCESS_SECRET ?? '',
  },
  site: {
    // Jávea (Xàbia), Costa Blanca.
    lat: Number(process.env.SITE_LAT ?? 38.79),
    lon: Number(process.env.SITE_LON ?? 0.17),
    solarKwp: Number(process.env.SITE_SOLAR_KWP ?? 18.2),
  },
  assets: {
    // Real nameplate facts (see docs/00-project-brief, capability matrix).
    sonnenUsableKwh: 9.2,
    sonnenNominalKwh: 11,
    sonnenMaxKw: 4.6,
    teslaUsableKwh: 27, // 2× PW3
    teslaMaxKw: 10, // nameplate_power
    criticalLoadKw: 0.6, // critical-load estimate for backup autonomy
  },
} as const;
