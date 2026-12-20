import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import type { OAuthConsentInfo } from '../../lib/types';
import { Button, Icon, Switch } from '../../components/ui';
import { AuthShell, AuthError } from './AuthShell';

/**
 * OAuth consent (docs/56): a Claude app asks to connect to the house. Standalone card (no app
 * shell) so it reads the same on desktop and a phone. Admin only — the server enforces it; a
 * member just sees why they cannot approve.
 */
export function OAuthConsent() {
  const { search } = useLocation();
  const query = search.replace(/^\?/, '');
  const [info, setInfo] = useState<OAuthConsentInfo | null>(null);
  const [door, setDoor] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);

  useEffect(() => {
    api.widget
      .consentInfo(query)
      .then(setInfo)
      .catch((e) =>
        setError(
          e instanceof ApiError && e.status === 403
            ? 'Only an admin can connect apps to this home. Ask an admin to approve it.'
            : e instanceof ApiError && e.message
              ? e.message
              : 'This connection request is not valid. Start again from Claude.',
        ),
      );
  }, [query]);

  const decide = async (approve: boolean) => {
    if (!info) return;
    setBusy(approve ? 'allow' : 'deny');
    setError(null);
    try {
      const granted = info.scopes.map((s) => s.id).filter((id) => id !== 'door:write' || door);
      const params = Object.fromEntries(new URLSearchParams(query).entries());
      const { redirect } = await api.widget.consent(params, approve, granted);
      window.location.assign(redirect);
    } catch (e) {
      setBusy(null);
      setError(e instanceof ApiError && e.message ? e.message : 'Could not complete the request. Please try again.');
    }
  };

  return (
    <AuthShell
      title={info ? `Connect ${info.client.name}?` : 'Connect to Home'}
      subtitle={info ? `${info.client.name} (${info.client.redirectHost}) wants to use your home as ${info.user.name || info.user.email}.` : undefined}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <AuthError>{error}</AuthError>}
        {info && (
          <>
            <div style={{ fontSize: 12, color: 'var(--text-3)', letterSpacing: '.04em', textTransform: 'uppercase' }}>It will be able to</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {info.scopes.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--surface-2)',
                    border: '1px solid var(--border-1)',
                    opacity: s.optional && !door ? 0.6 : 1,
                  }}
                >
                  <Icon name={s.id === 'door:write' ? 'lock' : s.id === 'lights:write' ? 'lightbulb' : 'eye'} size={18} color="var(--text-2)" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, color: 'var(--text-1)' }}>{s.label}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2, lineHeight: 1.4 }}>{s.description}</div>
                  </div>
                  {s.optional && <Switch aria-label={s.label} checked={door} onChange={(e) => setDoor(e.target.checked)} />}
                </div>
              ))}
            </div>
            <p style={{ fontSize: 13, color: 'var(--warning)', margin: 0, lineHeight: 1.5 }}>
              Only allow this if you just added Home yourself in Claude → Settings → Connectors. If someone sent you this
              link, choose Deny.
            </p>
            <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
              <Button block variant="ghost" loading={busy === 'deny'} disabled={busy !== null} onClick={() => void decide(false)}>
                Deny
              </Button>
              <Button block loading={busy === 'allow'} disabled={busy !== null} onClick={() => void decide(true)}>
                Allow
              </Button>
            </div>
            <p style={{ fontSize: 12, color: 'var(--text-3)', margin: 0, textAlign: 'center', lineHeight: 1.5 }}>
              You can revoke this any time in Settings → Connections → iPhone widget.
            </p>
          </>
        )}
        {!info && !error && <div style={{ fontSize: 13, color: 'var(--text-3)', textAlign: 'center' }}>Checking the request…</div>}
      </div>
    </AuthShell>
  );
}
