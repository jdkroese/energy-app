import type { DeviceView, LightUnit } from '../../lib/types';

type Light = Pick<LightUnit, 'id' | 'name' | 'room' | 'roomName' | 'online' | 'power' | 'brightnessPct'>;
type Climate = Pick<DeviceView, 'id' | 'name' | 'room' | 'roomName' | 'online' | 'type' | 'currentTempC'
  | 'power' | 'setpointC' | 'mode' | 'floorDemand'> & { token: string };

export interface HomeTelemetry {
  lights: Array<{ room: string; name: string; on: boolean | null; brightness: number | null }> | null;
  climate: Array<{
    room: string; token: string; name: string; type: 'heating' | 'cooling'; temp: number | null;
    online: boolean; power: boolean; target: number | null; mode: string; demand?: boolean | null;
  }> | null;
  loading: boolean;
}

// Both Tuya connectors also put the fixture name in the legacy room field.
function roomOf(device: Light | Climate): string {
  const legacy = device.room?.trim() || '';
  return device.roomName?.trim() || (legacy !== device.name.trim() ? legacy : '');
}

function unique<T extends { id: string }>(devices: T[]): T[] {
  return Array.from(new Map(devices.map(d => [d.id, d])).values());
}

// Only send display fields to the model. A dimmer may retain its level while off.
export function homeLights(devices: Light[] | null): HomeTelemetry['lights'] {
  if (!devices) return null;
  return unique(devices).map(d => {
    const on = d.online && typeof d.power === 'boolean' ? d.power : null;
    const pct = d.brightnessPct;
    return {
      room: roomOf(d),
      name: d.name.trim(),
      on,
      brightness: on && pct != null && Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : null,
    };
  });
}

// Device presence determines coverage. Only fresh measurements contribute to
// the room average, so an offline unit can still be shown without a stale value.
export function homeClimate(devices: Climate[] | null): HomeTelemetry['climate'] {
  if (!devices) return null;
  return unique(devices).flatMap(d => {
    if (d.type !== 'heating' && d.type !== 'cooling') return [];
    return [{
      room: roomOf(d), token: d.token, name: d.name, type: d.type,
      online: d.online, power: d.power, target: d.setpointC, mode: d.mode, demand: d.floorDemand,
      temp: d.online && Number.isFinite(d.currentTempC) ? d.currentTempC : null,
    }];
  });
}
