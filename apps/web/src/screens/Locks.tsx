import { getSolo, postSolo } from '../lib/onecontrol';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { usePolling } from '../lib/usePolling';
import { usePrefersReducedMotion } from '../lib/usePrefersReducedMotion';
import { agoText, batteryColor, lockStatus, signalColor } from '../lib/lockUi';
import type { EnergyEvent, LockCommandAction, LockView, LocksResponse } from '../lib/types';
import { Button, Card, HoldButton, Icon } from '../components/ui';
import { StaleBanner } from './_shared';
import { useAuth } from '../auth/AuthProvider';
import type { ShellContext } from '../components/shell/AppShell';

/* ============================================================================
 * LocksPanel — the "Doors" tab of the Devices hub (docs/55). One card per LOQED lock:
 * big state block, last change, battery + Wi-Fi/BLE signal, and the actions.
 *   Lock   — one tap, any signed-in role (the server allows the wall kiosk too)
 *   Unlock / Open — admin only, HOLD-to-confirm; hidden (with a note) for everyone else
 * Locks are NOT part of rooms / scenes / rules / "all off" — this is the only surface.
 * ==========================================================================*/

const STATE_LABEL: Record<LockCommandAction, string> = { lock: 'locked', unlock: 'unlocked', open: 'opened' };

export function LocksPanel({ ctx }: { ctx: ShellContext }) {
  const wide = ctx.desktop;
  const { user } = useAuth();
  const { data, loading, stale, updatedAt, refetch } = usePolling<LocksResponse>(api.locks.list, 10_000);
  const locks = [...(data?.locks ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {stale && <StaleBanner updatedAt={updatedAt} />}
      {!data && loading && <Card padded style={{ color: 'var(--text-3)', fontSize: 13 }}>Checking doors…</Card>}

      {data && !data.connected && (
        <Card padded style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <span style={{ width: 30, height: 30, borderRadius: 9, display: 'grid', placeItems: 'center', background: 'var(--grid-wash)', color: 'var(--grid)', flex: 'none' }}>
            <Icon name="lock" size={16} />
          </span>
          <div style={{ fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
            Add your LOQED Touch smart locks to lock and check your doors from here. Each lock talks to the app
            through its bridge on your home network. Set it up in{' '}
            <Link to="/settings?tab=connections" style={{ color: 'var(--text-1)', fontWeight: 600 }}>Settings → Connections → LOQED locks</Link>.
          </div>
        </Card>
      )}

      {data && data.connected && (
        <div style={{ display: 'grid', gridTemplateColumns: wide ? 'repeat(2, minmax(0, 1fr))' : '1fr', gap: 12 }}>
          {locks.map((l) => (
            <LockCard key={l.id} lock={l} wide={wide} onChanged={() => void refetch()} />
          ))}
        </div>
      )}
      {user?.role === 'admin' && <SoloDoors wide={wide} />}
    </div>
  );
}

function SoloDoors({ wide }: { wide: boolean }) {
  const { data, stale, refetch } = usePolling(getSolo, 10000);
  const [now, setNow] = useState(Date.now);
  const [pending, setPending] = useState('');
  const [message, setMessage] = useState('');
  const sending = useRef(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function activate(id: string, name: string) {
    if (sending.current || stale) return;
    sending.current = true;
    setPending(id);
    setMessage('');
    try {
      const result = await postSolo('activate', { id, confirm: true });
      setMessage(name + ' · ' + (result.error || (result.ok ? 'Command accepted' : 'Unconfirmed')));
      await refetch();
    } finally { sending.current = false; setPending(''); }
  }
  if (!data?.gates.length) return null;
  return <>
    <div style={{ color: 'var(--text-2)', fontSize: 13 }}>1Control · Check the entrance is clear. Position is unknown. A second command may stop or reverse movement.</div>
    <div style={{ display: 'grid', gridTemplateColumns: wide ? 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' : '1fr', gap: 12 }}>
      {data.gates.map(g => {
        const elapsed = Math.floor((now - g.last) / 1000);
        const left = g.seconds - elapsed;
        return <Card key={g.id} padded style={{ display: 'grid', gap: 12, minWidth: 0 }}>
          <strong style={{ overflowWrap: 'anywhere' }}><Icon name="door-open" size={18} /> {g.name}</strong>
          <div style={{ color: 'var(--text-2)', fontSize: 13 }}>
            {g.last ? g.outcome + ' · ' + new Date(g.last).toLocaleString() : 'No commands from Home yet'}
            {g.seconds > 0 && left > 0 && g.outcome === 'Command accepted' && <div>Estimated closure in {left}s</div>}
          </div>
          <HoldButton icon="door-open" aria-label={'Hold to activate ' + g.name} minHeight={52} tone="danger"
            disabled={!!pending || stale || data.busy || elapsed < 15} onConfirm={() => void activate(g.id, g.name)}>
            {pending === g.id ? 'Sending…' : elapsed < 15 ? 'Wait ' + (15 - elapsed) + 's' : 'Hold to activate'}
          </HoldButton>
        </Card>;
      })}
    </div>
    <div role="status">{stale ? 'Connection stale. Controls disabled.' : message}</div>
  </>;
}

function SignalBars({ value, label }: { value: number | null; label: string }) {
  const color = signalColor(value);
  const lit = value === null || value < 0 ? 0 : Math.max(1, Math.min(4, Math.ceil(value / 25)));
  return (
    <span title={`${label} ${value === null ? 'unknown' : value < 0 ? 'lost' : `${value}%`}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 2, height: 14 }}>
        {[1, 2, 3, 4].map((i) => (
          <span key={i} style={{ width: 3, height: 3 + i * 2.6, borderRadius: 1, background: i <= lit ? color : 'var(--border-2)' }} />
        ))}
      </span>
      <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{label}</span>
      <span className="pwr-mono" style={{ fontSize: 11.5, color }}>{value === null ? '–' : value < 0 ? 'lost' : `${value}%`}</span>
    </span>
  );
}

type Outcome = { kind: 'ok'; text: string } | { kind: 'err'; text: string } | null;

function LockCard({ lock, wide, onChanged }: { lock: LockView; wide: boolean; onChanged: () => void }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const reduced = usePrefersReducedMotion();
  const [view, setView] = useState<LockView>(lock);
  const [sending, setSending] = useState<LockCommandAction | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [watch, setWatch] = useState<{ action: LockCommandAction; until: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const outcomeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Follow the parent's slow poll unless we're actively watching a command.
  useEffect(() => { if (!watch) setView(lock); }, [lock, watch]);
  // Tick the "x min ago" line.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => () => { if (outcomeTimer.current) clearTimeout(outcomeTimer.current); }, []);

  // After an accepted command: poll this lock every 1 s until it reaches the target or the pending state expires.
  useEffect(() => {
    if (!watch) return;
    let cancelled = false;
    const id = setInterval(async () => {
      try {
        const v = await api.locks.get(lock.id, true);
        if (cancelled) return;
        setView(v);
        if (!v.pending) {
          clearInterval(id);
          setWatch(null);
          // The server clears `pending` on confirmation (no lastError) or expiry (lastError = 'Lock did not confirm').
          const ok = !v.lastError;
          showOutcome(ok ? { kind: 'ok', text: `${v.name} ${STATE_LABEL[watch.action]}` } : { kind: 'err', text: v.lastError ?? 'Lock did not confirm' });
          onChanged();
        } else if (Date.now() > watch.until + 3000) {
          clearInterval(id);
          setWatch(null);
          showOutcome({ kind: 'err', text: 'Lock did not confirm' });
        }
      } catch { /* keep trying until the window ends */ }
    }, 1000);
    return () => { cancelled = true; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch]);

  const showOutcome = (o: Outcome) => {
    setOutcome(o);
    if (outcomeTimer.current) clearTimeout(outcomeTimer.current);
    if (o?.kind === 'ok') outcomeTimer.current = setTimeout(() => setOutcome(null), 6000);
  };

  const send = async (action: LockCommandAction) => {
    setSending(action);
    setOutcome(null);
    try {
      const r = await api.locks.command(lock.id, action, action === 'lock' ? undefined : true);
      setView((v) => ({ ...v, pending: r.pending, transition: r.pending.target }));
      setWatch({ action, until: r.pending.until });
    } catch (e) {
      showOutcome({ kind: 'err', text: (e as Error).message || 'Command failed' });
    } finally {
      setSending(null);
    }
  };

  const st = lockStatus(view);
  const busy = Boolean(view.pending) || sending !== null;
  const noKey = !view.canCommand;
  const touch = wide ? 40 : 48;
  const pulse = st.busy && !reduced;

  return (
    <Card padded style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
      <style>{'@keyframes pwrLockPulse{0%,100%{opacity:1}50%{opacity:.45}}'}</style>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{view.name}</div>
        {noKey && (
          <span style={{ fontSize: 11, color: 'var(--text-3)', border: '1px solid var(--border-1)', borderRadius: 'var(--radius-pill)', padding: '2px 8px', flex: 'none' }}>Read-only</span>
        )}
      </div>

      {/* State block */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <span
          style={{
            width: 56, height: 56, borderRadius: 16, display: 'grid', placeItems: 'center', flex: 'none',
            background: st.wash, color: st.color,
            animation: pulse ? 'pwrLockPulse 1.2s ease-in-out infinite' : undefined,
          }}
        >
          <Icon name={st.icon} size={28} />
        </span>
        <div style={{ minWidth: 0 }} aria-live="polite">
          <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.15, color: st.color, animation: pulse ? 'pwrLockPulse 1.2s ease-in-out infinite' : undefined }}>
            {st.busy ?? st.word}
          </div>
          {st.sub && <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>{st.sub}</div>}
          {!st.sub && view.lastChangeAt && (
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
              {st.word} <span className="pwr-mono">{agoText(view.lastChangeAt, now)}</span>
              {view.lastChangeBy ? ` · ${view.lastChangeBy}` : ''}
            </div>
          )}
        </div>
      </div>

      {/* Meta row */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 16px' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} title="Battery">
          <Icon name={view.battery !== null && view.battery <= 20 ? 'battery-warning' : 'battery'} size={15} color={batteryColor(view.battery)} />
          <span className="pwr-mono" style={{ fontSize: 12.5, color: batteryColor(view.battery) }}>{view.battery === null ? '–' : `${view.battery}%`}</span>
        </span>
        <SignalBars value={view.wifi} label="Wi-Fi" />
        <SignalBars value={view.ble} label="Bluetooth" />
      </div>

      {/* Actions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Button
          variant="primary"
          block
          iconLeft={<Icon name="lock" size={16} />}
          loading={sending === 'lock'}
          disabled={!view.online || noKey || busy || view.bolt === 'night_lock'}
          onClick={() => void send('lock')}
          style={{ minHeight: touch }}
          aria-label={`Lock ${view.name}`}
        >
          Lock
        </Button>
        {isAdmin ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <HoldButton
              icon="lock-open"
              aria-label={`Hold to unlock ${view.name}`}
              disabled={!view.online || noKey || busy}
              onConfirm={() => void send('unlock')}
              minHeight={touch}
              tone="danger"
            >
              Hold to unlock
            </HoldButton>
            <HoldButton
              icon="door-open"
              aria-label={`Hold to open ${view.name}`}
              disabled={!view.online || noKey || busy}
              onConfirm={() => void send('open')}
              minHeight={touch}
              tone="danger"
            >
              Hold to open
            </HoldButton>
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>Unlocking is admin-only</div>
        )}
        {noKey && (
          <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            No lock key is set, so commands are off. An admin can add it in Settings → Connections → LOQED locks.
          </div>
        )}
        {outcome && (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: outcome.kind === 'ok' ? 'var(--success)' : 'var(--danger)' }}>
            <Icon name={outcome.kind === 'ok' ? 'check' : 'circle-alert'} size={15} />
            {outcome.text}
          </div>
        )}
      </div>

      <RecentActivity lockId={lock.id} />
    </Card>
  );
}

function RecentActivity({ lockId }: { lockId: string }) {
  const { data } = usePolling<{ events: EnergyEvent[] }>(
    () => api.events.list({ category: ['security'], device: lockId, limit: 8 }),
    30_000,
    [lockId],
  );
  const events = data?.events ?? [];
  return (
    <div style={{ borderTop: '1px solid var(--border-1)', paddingTop: 10 }}>
      <div className="pwr-eyebrow" style={{ color: 'var(--text-3)', marginBottom: 6 }}>Recent activity</div>
      {events.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
          Nothing yet. See the <Link to="/automations?tab=events" style={{ color: 'var(--text-2)' }}>Event Viewer</Link> for the full log.
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
          {events.map((e) => (
            <li key={e.id} style={{ display: 'flex', gap: 8, fontSize: 12, color: e.ok === false ? 'var(--danger)' : 'var(--text-2)' }}>
              <span className="pwr-mono" style={{ color: 'var(--text-3)', flex: 'none' }}>
                {new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
              <span style={{ minWidth: 0 }}>{e.summary}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
