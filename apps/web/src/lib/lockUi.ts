import type { LockView } from './types';

/** Presentation model for one LOQED lock (docs/55) — shared by the Doors panel, the TopBar
 *  pill, the System Status board and the wall-tablet screen so they always agree. */
export type LockStateKey = 'locked' | 'unlocked' | 'open' | 'unknown' | 'offline';

export interface LockStatus {
  key: LockStateKey;
  word: string;
  icon: string;
  /** CSS color var for the state. */
  color: string;
  /** Wash/background var for the state block. */
  wash: string;
  /** Present-continuous label while the bolt is moving ("Locking…"). */
  busy: string | null;
  /** Sub-line explaining an offline state. */
  sub: string | null;
}

export function lockStatus(l: LockView): LockStatus {
  if (!l.online) {
    const sub = !l.bridgeReachable
      ? 'Bridge unreachable'
      : l.ble === -1
        ? 'Lock out of Bluetooth range'
        : 'Lock reports offline';
    return { key: 'offline', word: 'Offline', icon: 'lock', color: 'var(--text-3)', wash: 'var(--surface-2)', busy: null, sub };
  }
  const target = l.pending?.target ?? l.transition;
  const busy = target && target !== l.bolt
    ? target === 'night_lock' ? 'Locking…' : target === 'open' ? 'Opening…' : target === 'day_lock' ? 'Unlocking…' : null
    : null;
  switch (l.bolt) {
    case 'night_lock':
      return { key: 'locked', word: 'Locked', icon: 'lock', color: 'var(--success)', wash: 'var(--solar-wash)', busy, sub: null };
    case 'day_lock':
      return { key: 'unlocked', word: 'Unlocked', icon: 'lock-open', color: 'var(--warning)', wash: 'rgba(245, 165, 36, 0.12)', busy, sub: null };
    case 'open':
      return { key: 'open', word: 'Open', icon: 'door-open', color: 'var(--warning)', wash: 'rgba(245, 165, 36, 0.12)', busy, sub: null };
    default:
      return { key: 'unknown', word: 'Unknown', icon: 'lock', color: 'var(--text-3)', wash: 'var(--surface-2)', busy, sub: null };
  }
}

/** "12 min ago" / "just now" / "3 h ago" / "2 d ago". */
export function agoText(ts: number | null | undefined, now: number = Date.now()): string {
  if (!ts) return '';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** Battery colour: amber ≤ 20, danger ≤ 10. */
export function batteryColor(pct: number | null): string {
  if (pct === null) return 'var(--text-3)';
  if (pct <= 10) return 'var(--danger)';
  if (pct <= 20) return 'var(--warning)';
  return 'var(--text-2)';
}

/** Signal colour: amber below 30; -1 (lost) is danger. */
export function signalColor(v: number | null): string {
  if (v === null) return 'var(--text-3)';
  if (v < 0) return 'var(--danger)';
  if (v < 30) return 'var(--warning)';
  return 'var(--text-2)';
}

/** Compact summary used by the pill / status board. */
export function summarizeLocks(locks: LockView[]): { total: number; locked: number; unlocked: number; open: number; offline: number } {
  const out = { total: locks.length, locked: 0, unlocked: 0, open: 0, offline: 0 };
  for (const l of locks) {
    const k = lockStatus(l).key;
    if (k === 'locked') out.locked += 1;
    else if (k === 'unlocked') out.unlocked += 1;
    else if (k === 'open') out.open += 1;
    else out.offline += 1; // offline + unknown both read as "can't vouch for it"
  }
  return out;
}
