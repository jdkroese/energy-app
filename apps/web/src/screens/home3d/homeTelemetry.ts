import type { DeviceView, LightUnit } from '../../lib/types';

type Light = Pick<LightUnit, 'id' | 'name' | 'room' | 'roomName' | 'online' | 'power' | 'brightnessPct'>;
type Climate = Pick<DeviceView, 'id' | 'name' | 'room' | 'roomName' | 'online' | 'type' | 'currentTempC'>;

export interface HomeTelemetry {
  lights: Array<{ room: string; name: string; on: boolean | null; brightness: number | null }> | null;
  climate: Array<{ room: string; temp: number }> | null;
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

// Keep each valid reading so the model can group aliases for the same room.
export function homeClimate(devices: Climate[] | null): HomeTelemetry['climate'] {
  if (!devices) return null;
  return unique(devices).flatMap(d => {
    const temp = d.currentTempC;
    if (!d.online || (d.type !== 'heating' && d.type !== 'cooling') || temp == null || !Number.isFinite(temp)) {
      return [];
    }
    const room = roomOf(d);
    return room ? [{ room, temp }] : [];
  });
}
