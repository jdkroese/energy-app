// `home_status` — everything the iPhone widget draws, in one small flat object (docs/56).
// Every source is read independently and fail-soft: an offline source yields null, never a
// guess and never a throw.

import { config } from '../config';
import * as store from '../store';
import * as loqed from '../connectors/loqed';
import * as tuya from '../connectors/tuya';
import { breakerPowerW } from '../connectors/tuya-generic';
import * as weather from '../connectors/weather';
import * as history5m from '../history5m';
import { forecastSolarKw } from '../solar-model';
import { getLive } from '../routes/live';
import { getLightFleet } from '../routes/lights';
import { soloStatus } from '../onecontrol';
import { frontDoorConfig, widgetScene } from './widget';

/** The slice of /api/live this module reads. */
export interface LiveSlice {
  solar: { kw: number };
  home: { kw: number };
  grid: { kw: number; dir: 'importing' | 'exporting' | 'idle' };
  sonnen: { soc: number; kw: number; dir: string; offline?: boolean };
  tesla: { soc: number; kw: number; dir: string; offline?: boolean };
}

export type DoorState = 'locked' | 'unlocked' | 'open' | 'unknown';

export interface HomeStatus {
  at: string;
  verdict: string | null;
  solarKw: number | null;
  homeKw: number | null;
  gridKw: number | null;
  battery: { pct: number | null; kw: number | null };
  car: { kw: number; state: 'charging' | 'idle' | 'off'; solarOnly: boolean } | null;
  door: { name: string; state: DoorState } | null;
  lights: { scene: string | null; on: boolean | null };
  /** 1Control gates and garage: no open/closed state, only the last impulse. */
  entrances: { id: string; name: string; last: string | null; outcome: string | null }[];
  today: { solar: number[] | null; home: number[] | null; solarForecast: number[] | null };
}

/** Each source resolves to its block, or throws / returns null when unavailable. */
export interface StatusSources {
  live(): Promise<LiveSlice>;
  car(): Promise<HomeStatus['car']>;
  door(): Promise<HomeStatus['door']>;
  lights(): Promise<HomeStatus['lights']>;
  entrances(): Promise<HomeStatus['entrances']>;
  todayActual(): Promise<{ solar: number[]; home: number[] } | null>;
  solarForecast(): Promise<number[] | null>;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

async function soft<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return (await fn()) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Server-side verdict (port of the Live screen's tone, reduced to the widget's four words). */
export function deriveVerdict(batteryKw: number, gridKw: number): string {
  if (gridKw > 0.15) return 'Importing';
  if (batteryKw < -0.15) return 'Battery-powered';
  if (gridKw < -0.15) return 'Exporting';
  return 'Self-powered';
}

export function batteryBlock(live: LiveSlice): HomeStatus['battery'] {
  const packs = [
    { p: live.sonnen, kwh: config.assets.sonnenUsableKwh },
    { p: live.tesla, kwh: config.assets.teslaUsableKwh },
  ].filter((x) => !x.p.offline);
  if (!packs.length) return { pct: null, kw: null };
  const cap = packs.reduce((a, x) => a + x.kwh, 0);
  const pct = Math.round(packs.reduce((a, x) => a + x.p.soc * x.kwh, 0) / cap);
  const kw = packs.reduce(
    (a, x) => a + (x.p.dir === 'charging' ? Math.abs(x.p.kw) : x.p.dir === 'discharging' ? -Math.abs(x.p.kw) : 0),
    0,
  );
  return { pct, kw: r1(kw) };
}

export async function buildHomeStatus(src: StatusSources, now = new Date()): Promise<HomeStatus> {
  const [live, car, door, lights, entrances, actual, forecast] = await Promise.all([
    soft<LiveSlice | null>(() => src.live(), null),
    soft(() => src.car(), null),
    soft(() => src.door(), null),
    soft(() => src.lights(), { scene: null, on: null } as HomeStatus['lights']),
    soft(() => src.entrances(), [] as HomeStatus['entrances']),
    soft(() => src.todayActual(), null),
    soft(() => src.solarForecast(), null),
  ]);
  const bothOffline = !live || (live.sonnen.offline === true && live.tesla.offline === true);
  const battery = live && !bothOffline ? batteryBlock(live) : { pct: null, kw: null };
  const gridKw =
    live && !bothOffline
      ? r1(live.grid.dir === 'importing' ? Math.abs(live.grid.kw) : live.grid.dir === 'exporting' ? -Math.abs(live.grid.kw) : 0)
      : null;
  return {
    at: now.toISOString(),
    verdict: gridKw === null ? null : deriveVerdict(battery.kw ?? 0, gridKw),
    solarKw: live && !bothOffline ? r1(live.solar.kw) : null,
    homeKw: live && !bothOffline ? r1(live.home.kw) : null,
    gridKw,
    battery,
    car,
    door,
    lights,
    entrances,
    today: { solar: actual?.solar ?? null, home: actual?.home ?? null, solarForecast: forecast },
  };
}

// ---- Real sources -----------------------------------------------------------------------------

const POWER_DPS = ['switch', 'switch_1', 'switch_2', 'switch_3', 'switch_4', 'switch_5', 'switch_6'];

export async function carFromTuya(): Promise<HomeStatus['car']> {
  const settings = store.get().deviceSettings;
  const ids = Object.keys(store.get().deviceOnboarding.configured).filter((id) => settings[id]?.solarP3Only === true);
  if (!ids.length || !tuya.isConfigured()) return null;
  const all = await tuya.getDevices();
  let w = 0;
  let on = false;
  let seen = false;
  for (const id of ids) {
    const d = all.find((x) => x.id === id);
    if (!d) continue;
    seen = true;
    const sw = d.status.find((s) => POWER_DPS.includes(s.code));
    if (sw && sw.value) on = true;
    let spec = null;
    try {
      spec = await tuya.getSpecifications(id);
    } catch {
      /* spec is optional for the power read */
    }
    w += breakerPowerW(d, spec) ?? 0;
  }
  if (!seen) return null;
  const kw = r1(Math.max(0, w) / 1000);
  return { kw, state: on ? (kw > 0.2 ? 'charging' : 'idle') : 'off', solarOnly: true };
}

export async function doorFromLoqed(): Promise<HomeStatus['door']> {
  const cfg = frontDoorConfig();
  if (!cfg) return null;
  const v = (await loqed.getLocks()).find((l) => l.id === cfg.id);
  if (!v) return { name: cfg.name, state: 'unknown' };
  const state: DoorState = !v.bridgeReachable
    ? 'unknown'
    : v.bolt === 'night_lock'
      ? 'locked'
      : v.bolt === 'day_lock'
        ? 'unlocked'
        : v.bolt === 'open'
          ? 'open'
          : 'unknown';
  return { name: v.name, state };
}

export async function lightsFromScene(): Promise<HomeStatus['lights']> {
  const scene = widgetScene();
  if (!scene) return { scene: null, on: null };
  if (!tuya.isConfigured()) return { scene: scene.name, on: null };
  const { units, error } = await getLightFleet();
  if (error && units.length === 0) return { scene: scene.name, on: null };
  const ids = new Set(scene.members.map((m) => m.lightId));
  const members = units.filter((u) => ids.has(u.id));
  return { scene: scene.name, on: members.length ? members.some((u) => u.power) : null };
}

export function mapEntrances(gates: { id: string; name: string; last: number; outcome: string }[]): HomeStatus['entrances'] {
  return gates.map((g) => ({
    id: g.id,
    name: g.name,
    last: g.last ? new Date(g.last).toISOString() : null,
    outcome: g.outcome ? g.outcome : null,
  }));
}

export async function entrancesFromOneControl(): Promise<HomeStatus['entrances']> {
  return mapEntrances(soloStatus().gates);
}

async function todayFromHistory(): Promise<{ solar: number[]; home: number[] } | null> {
  const day = history5m.getDay(history5m.madridDateKey(new Date()));
  if (!day) return null;
  const hourly = (a: number[]): number[] =>
    Array.from({ length: 24 }, (_, h) => r1(a.slice(h * 12, h * 12 + 12).reduce((x, y) => x + y, 0) / 12));
  return { solar: hourly(day.solarKw), home: hourly(day.homeKw) };
}

export function defaultSources(): StatusSources {
  return {
    live: () => getLive() as Promise<LiveSlice>,
    car: carFromTuya,
    door: doorFromLoqed,
    lights: lightsFromScene,
    entrances: entrancesFromOneControl,
    todayActual: todayFromHistory,
    solarForecast: async () => {
      const wf = await weather.getForecast();
      return forecastSolarKw(wf, new Date()).map((kw) => r1(kw));
    },
  };
}

export const getHomeStatus = (): Promise<HomeStatus> => buildHomeStatus(defaultSources());
