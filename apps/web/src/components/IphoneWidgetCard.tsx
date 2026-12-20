import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { WidgetSettings } from '../lib/types';
import { agoText } from '../lib/lockUi';
import { Button, Card, Icon, Select, Switch } from './ui';

const SCOPE_WORDS: Record<string, string> = {
  'home:read': 'view',
  'lights:write': 'lights',
  'door:write': 'door',
};

/**
 * Settings → "iPhone widget" (docs/56): the Home connector Claude's iPhone widget talks to.
 * Admin-only (the API enforces it). One layout for desktop and mobile — rows wrap on narrow
 * screens, the buttons keep a 44 px touch target.
 */
export function IphoneWidgetCard() {
  const [w, setW] = useState<WidgetSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api.widget.get().then(setW).catch((e) => setErr((e as Error).message || 'Could not load'));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<WidgetSettings>) => {
    setBusy(true);
    setErr(null);
    try {
      setW(await fn());
    } catch (e) {
      setErr((e as Error).message || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  if (!w) return err ? <Card title="iPhone widget"><div style={{ padding: '4px 16px 16px', fontSize: 13, color: 'var(--danger)' }}>{err}</div></Card> : null;

  const rowStyle = { display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderTop: '1px solid var(--border-1)', flexWrap: 'wrap' as const };
  const hint = { fontSize: 11.5, color: 'var(--text-3)', marginTop: 2, lineHeight: 1.4 };

  const covered = [...(w.doorLock ? [`“${w.doorLock.name}”`] : []), ...w.gates.map((g) => g.name)];

  return (
    <Card title="iPhone widget" subtitle="Claude's iPhone widget reaches your home through this connector" style={{ padding: 0 }}>
      <div style={rowStyle}>
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <div style={{ fontSize: 14 }}>Widget lights scene</div>
          <div style={hint}>The one scene the widget switches on and off.</div>
        </div>
        <div style={{ flex: '0 1 220px', minWidth: 160 }}>
          {w.scenes.length === 0 ? (
            <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>No scenes yet</span>
          ) : (
            <Select
              aria-label="Widget lights scene"
              value={w.sceneId ?? ''}
              disabled={busy}
              onChange={(e) => void run(() => api.widget.save({ sceneId: e.target.value }))}
              options={w.scenes.map((s) => ({ value: s.id, label: s.favorite ? `★ ${s.name}` : s.name }))}
            />
          )}
        </div>
      </div>

      <div style={rowStyle}>
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <div style={{ fontSize: 14 }}>Allow doors and gates from Claude</div>
          <div style={hint}>
            {covered.length
              ? `Lets the widget open ${covered.length > 1 ? `${covered.slice(0, -1).join(', ')} and ${covered[covered.length - 1]}` : covered[0]}. Admin accounts only.`
              : 'No front door or gates are set up yet (Connections → LOQED, 1Control).'}
          </div>
        </div>
        <Switch
          aria-label="Allow doors and gates from Claude"
          checked={w.doorEnabled}
          disabled={busy}
          onChange={(e) => void run(() => api.widget.save({ doorEnabled: e.target.checked }))}
        />
      </div>

      <div style={{ ...rowStyle, alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 100%', minWidth: 0 }}>
          <div style={{ fontSize: 14 }}>Connected apps</div>
          <div style={hint}>
            In Claude: Settings → Connectors → Add custom connector → <span style={{ fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{w.endpoint}</span>
          </div>
        </div>
        {w.apps.length === 0 && <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>Nothing connected yet.</div>}
        {w.apps.map((a) => (
          <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 12, flex: '1 1 100%', minWidth: 0 }}>
            <Icon name="smartphone" size={18} color="var(--text-2)" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5 }}>{a.clientName}</div>
              <div style={hint}>
                {a.lastUsedAt ? `Used ${agoText(a.lastUsedAt)}` : 'Not used yet'} · connected {new Date(a.connectedAt).toLocaleDateString()} ·{' '}
                {a.scopes.map((s) => SCOPE_WORDS[s] ?? s).join(', ')}
              </div>
            </div>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void run(() => api.widget.revoke(a.id))}>
              Revoke
            </Button>
          </div>
        ))}
      </div>
      {err && <div style={{ padding: '0 16px 14px', fontSize: 12.5, color: 'var(--danger)' }}>{err}</div>}
    </Card>
  );
}
