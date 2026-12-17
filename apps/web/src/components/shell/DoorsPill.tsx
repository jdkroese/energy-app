import { Link } from 'react-router-dom';
import { Icon } from '../ui';
import { api } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { lockStatus, summarizeLocks } from '../../lib/lockUi';

// Door state changes are rare and the bridges push events to the server, so a gentle poll is plenty.
const DOORS_POLL_MS = 20_000;

/**
 * DoorsPill — TopBar/MobileHeader trailing pill, after the water pill (docs/55). Calm when
 * everything is locked, amber when any door is unlocked/open, grey when a lock is offline.
 * Renders nothing until a LOQED lock is configured. Click → /devices?type=locks.
 * `compact` (mobile, <768) mirrors WaterPill's narrow behaviour: icon + count only.
 */
export function DoorsPill({ compact = false }: { compact?: boolean }) {
  const { data } = usePolling(api.locks.list, DOORS_POLL_MS);
  if (!data || !data.connected || data.locks.length === 0) return null;

  const sum = summarizeLocks(data.locks);
  const awake = sum.unlocked + sum.open;
  // Precedence: amber (a door is not secured) > grey (can't vouch) > calm.
  let tone: 'ok' | 'warn' | 'dim' = 'ok';
  let icon = 'lock';
  let text = `${sum.locked} locked`;
  if (awake > 0) {
    tone = 'warn';
    icon = sum.open > 0 && sum.unlocked === 0 ? 'door-open' : 'lock-open';
    const only = data.locks.length === 1 || awake === 1 ? data.locks.find((l) => ['unlocked', 'open'].includes(lockStatus(l).key)) : undefined;
    text = only && sum.open === 1 && awake === 1 ? `${only.name} open` : `${awake} unlocked`;
  } else if (sum.offline > 0) {
    tone = 'dim';
    text = sum.locked > 0 ? `${sum.locked} locked · ${sum.offline} offline` : `${sum.offline} offline`;
  }
  const color = tone === 'ok' ? 'var(--success)' : tone === 'warn' ? 'var(--warning)' : 'var(--text-3)';
  const count = tone === 'ok' ? sum.locked : tone === 'warn' ? awake : sum.offline;
  const label = `Doors. ${text}. Open the Doors page.`;

  return (
    <Link
      to="/devices?type=locks"
      aria-label={label}
      title={text}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: compact ? 6 : 8,
        padding: compact ? '5px 10px' : '6px 12px',
        borderRadius: 'var(--radius-pill)',
        background: 'var(--surface-1)',
        border: `1px solid ${tone === 'warn' ? 'var(--warning)' : 'var(--border-1)'}`,
        fontSize: 'var(--fs-sm)',
        color: tone === 'dim' ? 'var(--text-3)' : 'var(--text-2)',
        textDecoration: 'none',
        whiteSpace: 'nowrap',
      }}
    >
      <Icon name={icon} size={16} color={color} />
      {compact ? (
        <span className="pwr-mono" style={{ color }}>{count}</span>
      ) : (
        <span style={{ color: tone === 'ok' ? 'var(--text-2)' : color }}>{text}</span>
      )}
    </Link>
  );
}
