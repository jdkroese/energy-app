import { useEffect, useMemo, useReducer } from 'react';
import { api } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { homeClimate, homeLights, type HomeTelemetry } from './homeTelemetry';

interface Fleet<T> {
  connected: boolean;
  fleetError: string | null;
  devices: T[];
}

function useLiveFleet<T>(fetcher: () => Promise<Fleet<T>>, interval: number, visible: boolean) {
  const { data, loading, stale, updatedAt } = usePolling(fetcher, interval, [], visible);

  // usePolling keeps last-good data across mounts. Expire it even if the next
  // request hangs without raising an error or causing another render.
  const [, checkAge] = useReducer(n => n + 1, 0);
  const expiresAt = (updatedAt ?? 0) + 3 * interval;
  const fresh = visible && !stale && !!data?.connected && !data.fleetError && expiresAt > Date.now();
  useEffect(() => {
    if (!fresh) return;
    const timer = window.setTimeout(checkAge, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [fresh, expiresAt]);

  return { devices: fresh ? data.devices : null, loading: visible && loading };
}

export function useHomeTelemetry(visible: boolean): HomeTelemetry {
  const lights = useLiveFleet(api.lights.list, 15_000, visible);
  const climate = useLiveFleet(api.devices.list, 20_000, visible);
  const loading = lights.loading || climate.loading;
  return useMemo(() => ({
    lights: homeLights(lights.devices),
    climate: homeClimate(climate.devices),
    loading,
  }), [lights.devices, climate.devices, loading]);
}
