// Read-only compatibility probe. Public client identifiers from andriensis/ha-1control.
// Never persist the password, provider response or session token.
const signIn = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaSyAfwZUW5HAbDmA1KJxA4-6n3yeq2eBH5KA';
const cloud = 'https://onecontrolcloud.appspot.com/_ah/api/';
const clientKey = 'AIzaSyDt90BzaVvT167H7t2o7QXZHnAjb-EClGw';

type Solo = { serial: number; name?: string; actions?: { cloned: boolean; number: number; name?: string }[] };
type Link = { pairedDevices?: { serial: number }[] };

export async function discoverSolo(input: { email?: string; password?: string } | undefined) {
  const { email, password } = input ?? {};
  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password)
    return { error: 'Enter your 1Control email and password.' };
  const options = { signal: AbortSignal.timeout(18000), redirect: 'error' as const };
  try {
    const auth = await fetch(signIn, { ...options, method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }) });
    if (!auth.ok) return { error: auth.status === 429 ? 'Too many attempts. Try later.' : 'Sign-in failed. Check your 1Control app login.' };
    const { idToken } = await auth.json() as { idToken?: string };
    if (!idToken) return { error: 'Sign-in requires additional verification.' };
    async function list<T>(base: string, kind: 'solo' | 'link') {
      const res = await fetch(cloud + base + '/v1/devices/' + kind + '?key=' + clientKey,
        { ...options, headers: { Authorization: 'Bearer ' + idToken } });
      if (!res.ok) return null;
      const data = await res.json() as { items?: T[] };
      return Array.isArray(data.items) ? data.items : null;
    }
    let empty = false;
    for (const base of ['app1Control', 'webAdmin']) {
      const devices = await list<Solo>(base, 'solo');
      if (!devices) continue;
      if (!devices.length) { empty = true; continue; }
      const links = await list<Link>(base, 'link').catch(() => null);
      return { devices: devices.map(s => ({
        name: String(s.name || 'SOLO'),
        linked: !!s.serial && !!links?.some(l => l.pairedDevices?.some(p => String(p.serial) === String(s.serial))),
        channels: (s.actions ?? []).filter(a => a.cloned).map(a => String(a.name || 'Channel ' + a.number))
      })) };
    }
    return { error: empty ? 'Signed in. No SOLO devices listed.' : 'Signed in. Device list unavailable.' };
  } catch {
    return { error: 'Discovery failed. Check connectivity and retry.' };
  }
}
