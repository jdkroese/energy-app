import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { usePrefersReducedMotion } from '../../lib/usePrefersReducedMotion';
import { agoText, batteryColor, lockStatus, summarizeLocks } from '../../lib/lockUi';
import type { LockView, LocksResponse } from '../../lib/types';
import { Card, Icon } from '../../components/ui';

/* ============================================================================
 * TabletDoors — wall-tablet Doors screen (docs/55). Big state per lock and a LOCK
 * button ONLY: there is no Unlock or Open on the wall, ever (the server also
 * refuses unlock/open for the kiosk role). Opened from the Doors tile on the home screen.
 * ==========================================================================*/

export function TabletDoors({ onBack }: { onBack: () => void }) {
  const { data, refetch } = usePolling<LocksResponse>(api.locks.list, 5_000);
  const locks = [...(data?.locks ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  return (
    <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to home"
          style={{ minHeight: 56, minWidth: 56, display: 'grid', placeItems: 'center', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-1)', background: 'var(--surface-1)', color: 'var(--text-1)', cursor: 'pointer' }}
        >
          <Icon name="chevron-left" size={26} />
        </button>
        <div style={{ fontSize: 28, fontWeight: 700, color: 'var(--text-1)' }}>Doors</div>
      </div>
      {!data && <div style={{ color: 'var(--text-3)', fontSize: 16 }}>Checking doors…</div>}
      {data && locks.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 16 }}>No door locks are set up.</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        {locks.map((l) => (
          <TabletLockCard key={l.id} lock={l} onChanged={() => void refetch()} />
        ))}
      </div>
    </div>
  );
}

function TabletLockCard({ lock, onChanged }: { lock: LockView; onChanged: () => void }) {
  const reduced = usePrefersReducedMotion();
  const [view, setView] = useState<LockView>(lock);
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [until, setUntil] = useState<number | null>(null);
  const clear = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { if (until === null) setView(lock); }, [lock, until]);
  useEffect(() => () => { if (clear.current) clearTimeout(clear.current); }, []);

  // Poll once a second until the server clears the pending command.
  useEffect(() => {
    if (until === null) return;
    const id = setInterval(async () => {
      try {
        const v = await api.locks.get(lock.id, true);
        setView(v);
        if (!v.pending) {
          clearInterval(id);
          setUntil(null);
          setMsg(v.lastError ? { ok: false, text: v.lastError } : { ok: true, text: 'Locked' });
          if (clear.current) clearTimeout(clear.current);
          clear.current = setTimeout(() => setMsg(null), 6000);
          onChanged();
        } else if (Date.now() > until + 3000) {
          clearInterval(id);
          setUntil(null);
          setMsg({ ok: false, text: 'Lock did not confirm' });
        }
      } catch { /* keep trying */ }
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);

  const lockIt = async () => {
    setSending(true);
    setMsg(null);
    try {
      const r = await api.locks.command(lock.id, 'lock');
      setView((v) => ({ ...v, pending: r.pending, transition: r.pending.target }));
      setUntil(r.pending.until);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message || 'Command failed' });
    } finally {
      setSending(false);
    }
  };

  const st = lockStatus(view);
  const pulse = st.busy && !reduced;
  const disabled = sending || Boolean(view.pending) || !view.online || !view.canCommand || view.bolt === 'night_lock';

  return (
    <Card padded style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <style>{'@keyframes pwrLockPulse{0%,100%{opacity:1}50%{opacity:.45}}'}</style>
      <div style={{ fontSize: 22, fontWeight: 600, color: 'var(--text-1)' }}>{view.name}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
        <span style={{ width: 84, height: 84, borderRadius: 24, display: 'grid', placeItems: 'center', background: st.wash, color: st.color, flex: 'none', animation: pulse ? 'pwrLockPulse 1.2s ease-in-out infinite' : undefined }}>
          <Icon name={st.icon} size={44} />
        </span>
        <div aria-live="polite">
          <div style={{ fontSize: 36, fontWeight: 700, lineHeight: 1.1, color: st.color }}>{st.busy ?? st.word}</div>
          <div style={{ fontSize: 15, color: 'var(--text-3)', marginTop: 4 }}>
            {st.sub ?? (view.lastChangeAt ? <><span className="pwr-mono">{agoText(view.lastChangeAt)}</span>{view.lastChangeBy ? ` · ${view.lastChangeBy}` : ''}</> : '')}
          </div>
        </div>
      </div>
      {view.battery !== null && view.battery <= 20 && (
        <div style={{ fontSize: 14, color: batteryColor(view.battery) }}>Battery {view.battery}%</div>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => void lockIt()}
        aria-label={`Lock ${view.name}`}
        style={{
          minHeight: 72, borderRadius: 'var(--radius-md)', border: '1px solid var(--border-solar)', cursor: disabled ? 'default' : 'pointer',
          background: disabled ? 'var(--surface-2)' : 'var(--solar)', color: disabled ? 'var(--text-3)' : 'var(--text-inverse)',
          fontSize: 20, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
        }}
      >
        <Icon name="lock" size={24} /> {sending ? 'Locking…' : 'Lock'}
      </button>
      {msg && (
        <div role="status" style={{ fontSize: 15, color: msg.ok ? 'var(--success)' : 'var(--danger)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Icon name={msg.ok ? 'check' : 'circle-alert'} size={18} /> {msg.text}
        </div>
      )}
    </Card>
  );
}

/** Home-screen launcher tile: renders nothing until a lock is configured. */
export function DoorsTile({ onOpen }: { onOpen: () => void }) {
  const { data } = usePolling<LocksResponse>(api.locks.list, 20_000);
  if (!data || !data.connected || data.locks.length === 0) return null;
  const sum = summarizeLocks(data.locks);
  const bad = sum.unlocked + sum.open;
  const color = bad > 0 ? 'var(--warning)' : sum.offline > 0 ? 'var(--text-3)' : 'var(--success)';
  const text = bad > 0 ? `${bad} unlocked` : sum.offline > 0 ? `${sum.offline} offline` : `${sum.locked} locked`;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Doors. ${text}. Open doors.`}
      style={{
        minHeight: 88, display: 'flex', alignItems: 'center', gap: 16, padding: '14px 20px', textAlign: 'left', cursor: 'pointer',
        border: `1px solid ${bad > 0 ? 'var(--warning)' : 'var(--border-1)'}`, borderRadius: 'var(--radius-lg)', background: 'var(--surface-1)', color: 'var(--text-1)',
      }}
    >
      <span style={{ width: 52, height: 52, borderRadius: 16, display: 'grid', placeItems: 'center', background: 'var(--surface-2)', color, flex: 'none' }}>
        <Icon name={bad > 0 ? 'lock-open' : 'lock'} size={28} />
      </span>
      <span style={{ display: 'flex', flexDirection: 'column' }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '.06em' }}>Doors</span>
        <span style={{ fontSize: 24, fontWeight: 700, color }}>{text}</span>
      </span>
      <Icon name="chevron-right" size={22} color="var(--text-3)" style={{ marginLeft: 'auto' }} />
    </button>
  );
}
