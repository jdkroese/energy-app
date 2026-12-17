import type { ClimateGuardrails, ClimateLever, DeviceView, LightHsv, LightLever, LightUnit } from '../../lib/types';

export type Lever = LightLever | ClimateLever;
export type Value = boolean | number | string | LightHsv;
type Link = { room: string; inferred: boolean; token: string };
export type Unit = Link & ({ kind: 'light'; device: LightUnit } | { kind: 'climate'; device: DeviceView });
export type RoomSpec = { id: string; name: string; lights: string[] };
export const OTHER = 'unplaced';

// This catalogue comes from the digest-verified export. It supplies display
// labels only. No account IDs, device destinations or commands come from it.
export function isCatalog(input: unknown): input is RoomSpec[] {
  return Array.isArray(input) && input.length > 0 && input.length <= 256 &&
    input.every(r => r && typeof r.id === 'string' && /^[a-z0-9_-]+$/i.test(r.id) && r.id !== OTHER &&
      typeof r.name === 'string' && Array.isArray(r.lights) && r.lights.every((n: unknown) => typeof n === 'string')) &&
    new Set(input.map(r => r.id)).size === input.length;
}

// Compare whole names, including possessives and reversed word order.
// Never merge devices by name. Ambiguous matches remain individually accessible.
function normalize(raw: string) {
  return raw.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2019']s?\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^mbr\b/, 'primary bedroom').replace(/^gbr\b/, 'guest bedroom')
    .replace(/^(main|master) (bed|bedroom)\b/, 'primary bedroom')
    .replace(/^primary bedroom bathroom$/, 'en suite')
    .replace(/^guest (bedroom|down)$/, 'guest room')
    .replace(/^guest (bedroom )?up\b/, 'guest upstairs')
    .split(' ').sort().join(' ');
}

// The climate connectors still use the villa's original zone names. These are
// whole labels, never substrings. Keep them out of light/group matching.
const climateZones: Record<string, string[]> = {
  living: ['Living TV', 'Living dining', 'TV area', 'Dining room', 'Dining'],
  kitchen: ['Kitchen 1', 'Kitchen 2'],
  bo: ['Bo bedroom', 'Bo bed'],
  naoyo: ['Guest upstairs', 'Guest bedroom upstairs', 'Naoyo room'],
  guest: ['Guest downstairs', 'Guest bedroom downstairs'],
};

export function linkDevices(rooms: RoomSpec[], lights: LightUnit[], devices: DeviceView[],
  tokenFor: (key: string) => string): Unit[] {
  const aliases = new Map<string, Set<string>>();
  const zones = new Map<string, Set<string>>();
  const fixtures = new Map<string, Set<string>>();
  function add(map: Map<string, Set<string>>, label: string, id: string) {
    const k = normalize(label);
    if (!k) return;
    if (!map.has(k)) map.set(k, new Set());
    map.get(k)!.add(id);
  }
  for (const room of rooms) {
    add(aliases, room.id, room.id);
    add(aliases, room.name, room.id);
    for (const zone of climateZones[room.id] ?? []) add(zones, zone, room.id);
    for (const light of room.lights) {
      add(fixtures, light, room.id);
      add(fixtures, room.id + ' ' + light, room.id);
      add(fixtures, room.name + ' ' + light, room.id);
    }
  }
  function resolve(device: DeviceView | LightUnit, light: boolean) {
    const clean = (s: string) => s.replace(/^(?:heating|ac unit)\s*[-:–—·]\s*/i, '').trim();
    function lookup(raw: string) {
      const direct = aliases.get(normalize(raw));
      if (direct || light) return direct;
      const zone = normalize(clean(raw).replace(/\s+AC\b/i, ''));
      return aliases.get(zone) ?? zones.get(zone);
    }
    const label = device.roomName?.trim();
    const official = label && lookup(label);
    if (official) return official.size === 1 ? [...official][0] : OTHER;
    if (device.roomId || label) return OTHER;
    const matches = new Set<string>();
    for (const raw of [device.room, device.name, 'zone' in device ? device.zone : '']) {
      if (!raw) continue;
      const name = clean(raw);
      for (const id of lookup(name) ?? []) matches.add(id);
      if (light) {
        const fixture = fixtures.get(normalize(name)) ?? fixtures.get(normalize(name.replace(/\s+lights?$/i, '')));
        for (const id of fixture ?? []) matches.add(id);
      }
    }
    return matches.size === 1 ? [...matches][0] : OTHER;
  }
  const units: Unit[] = [];
  const seen = new Set<string>();
  for (const device of lights) {
    const key = 'light:' + device.id;
    if (!device.id || seen.has(key)) continue;
    seen.add(key);
    units.push({ kind: 'light', device, room: resolve(device, true), inferred: !device.roomName, token: tokenFor(key) });
  }
  for (const device of devices) {
    if (device.type !== 'cooling' && device.type !== 'heating') continue;
    const key = 'climate:' + device.id;
    if (!device.id || seen.has(key)) continue;
    seen.add(key);
    units.push({ kind: 'climate', device, room: resolve(device, false), inferred: !device.roomName, token: tokenFor(key) });
  }
  return units;
}

// Distinct official room IDs can share the same name. Only combine unique
// assignments. Inferred members require review in the room panel.
export function canGroupLights(lights: Unit[]) {
  const room = lights[0]?.room;
  return !!room && room !== OTHER && lights.every(u => u.kind === 'light' && u.room === room) &&
    new Set(lights.map(u => u.device.roomId).filter(Boolean)).size <= 1;
}

export function temperatureBounds(d: DeviceView, limits: ClimateGuardrails | null) {
  const low = Math.max(d.type === 'heating' ? 10 : 16, limits?.setpointMinC ?? 0,
    d.minSetpointC ?? 0, d.comfortFloorC ?? 0);
  const high = Math.min(30, limits?.setpointMaxC ?? 30, d.maxSetpointC ?? 30, d.comfortCeilingC ?? 30);
  return [Math.ceil(low * 2) / 2, Math.floor(high * 2) / 2];
}

export const modesFor = (d: DeviceView) => d.type === 'heating'
  ? ['heat', 'cool', 'auto'] : ['cool', 'heat', 'auto', 'dry', 'fan'];

export function validCommand(unit: Unit, lever: Lever, value: Value, limits: ClimateGuardrails | null) {
  if (!unit.device.online || !unit.device.id) return false;
  if (lever === 'power') return typeof value === 'boolean';
  const integer = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  if (unit.kind === 'light') {
    const d = unit.device;
    if (lever === 'brightness') return d.dimmable && integer(value, 1, 100);
    if (lever === 'colorTemp') return d.tunable && integer(value, 0, 100);
    return lever === 'color' && d.colorable && typeof value === 'object' && value != null &&
      integer(value.h, 0, 360) && integer(value.s, 0, 100) && integer(value.v, 0, 100);
  }
  const d = unit.device;
  if (lever === 'setpoint') {
    const [lo, hi] = temperatureBounds(d, limits);
    return typeof value === 'number' && Number.isInteger(value * 2) && value >= lo && value <= hi;
  }
  if (lever === 'mode') return typeof value === 'string' && modesFor(d).includes(value);
  if (d.type !== 'cooling') return false;
  if (lever === 'fan') return integer(value, 0, 5);
  return (lever === 'vaneUpDown' || lever === 'vaneLeftRight') && (integer(value, 0, 5) || value === 10);
}

export function liveValue(unit: Unit, lever: Lever): Value | null {
  if (lever === 'power') return unit.device.power;
  if (unit.kind === 'light') {
    const d = unit.device;
    if (lever === 'color') return d.workMode === 'colour' || (d.workMode == null && d.colorable) ? d.color : null;
    if (d.workMode === 'colour') return null;
    return lever === 'brightness' ? d.brightnessPct : lever === 'colorTemp' ? d.colorTempPct : null;
  }
  const d = unit.device;
  if (lever === 'mode') return d.mode;
  if (lever === 'setpoint') return d.setpointC;
  if (lever === 'fan') return d.fanLevel ?? null;
  if (lever === 'vaneUpDown' || lever === 'vaneLeftRight') return d[lever] ?? null;
  return null;
}
