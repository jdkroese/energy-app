import { useEffect, useMemo, useReducer, useRef } from 'react';
import { api } from '../../lib/api';
import type { DevicesResponse, LightsResponse } from '../../lib/types';
import { usePolling } from '../../lib/usePolling';
import { homeClimate, homeLights } from './homeTelemetry';
import { linkDevices, type RoomSpec } from './controlRules';

function useLiveFleet<T extends DevicesResponse | LightsResponse>(fetcher: () => Promise<T>, interval: number) {
  const { data, loading, stale, updatedAt, refetch } = usePolling(fetcher, interval);
  const [, checkAge] = useReducer(n => n + 1, 0);
  const expiresAt = (updatedAt ?? 0) + 3 * interval;
  const fresh = !stale && !!data?.connected && expiresAt > Date.now();
  useEffect(() => {
    if (!fresh) return;
    const timer = window.setTimeout(checkAge, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [fresh, expiresAt]);
  // One unavailable climate connector does not invalidate the other connectors.
  const available = fresh && (!data.fleetError || data.devices.length > 0);
  return { data: available ? data : null, loading, refetch, partial: available && !!data.fleetError };
}

export function useHomeTelemetry(rooms: RoomSpec[]) {
  const lights = useLiveFleet(api.lights.list, 15_000);
  const climate = useLiveFleet(api.devices.list, 20_000);
  // A transient lookup reference for the model. IDs stay in this document.
  const tokens = useRef(new Map<string, string>());
  const units = useMemo(() => linkDevices(rooms, lights.data?.devices ?? [], climate.data?.devices ?? [], key => {
    if (!tokens.current.has(key)) tokens.current.set(key, 'u' + tokens.current.size);
    return tokens.current.get(key)!;
  }), [rooms, lights.data, climate.data]);
  const loading = lights.loading || climate.loading;
  const data = useMemo(() => {
    const lamps = units.flatMap(u => u.kind === 'light' ? [{
      ...u.device, roomName: u.room, token: u.token,
      brightnessPct: u.device.workMode === 'colour' && u.device.color ? u.device.color.v : u.device.brightnessPct,
    }] : []);
    const systems = units.flatMap(u => u.kind === 'climate' ? [{
      room: u.room, token: u.token, name: u.device.name, type: u.device.type,
      online: u.device.online, power: u.device.power, target: u.device.setpointC,
      mode: u.device.mode, demand: u.device.floorDemand,
    }] : []);
    return {
      lights: lights.data ? homeLights(lamps)!.map((light, i) => ({ ...light, token: lamps[i].token })) : null,
      climate: climate.data ? homeClimate(units.flatMap(u => u.kind === 'climate'
        ? [{ ...u.device, roomName: u.room }] : [])) : null,
      systems, loading,
    };
  }, [units, lights.data, climate.data, loading]);
  return {
    data, units, limits: climate.data?.guardrails ?? null,
    partial: lights.partial || climate.partial,
    refresh: () => { lights.refetch(); climate.refetch(); },
  };
}
