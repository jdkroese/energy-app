import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDir } from './store';
import { logEvent } from './events';

// Public client identifiers and protocol from andriensis/ha-1control.
const signIn = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaSyAfwZUW5HAbDmA1KJxA4-6n3yeq2eBH5KA';
const cloud = 'https://onecontrolcloud.appspot.com/_ah/api/';
const clientKey = 'AIzaSyDt90BzaVvT167H7t2o7QXZHnAjb-EClGw';

type Solo = { serial: number; name?: string; actions?: { cloned: boolean; number: number; name?: string }[] };
type Link = { serial: number; pairedDevices?: { serial: number }[] };


type Gate = {
  id: string; name: string; serial: number; link: number; action: number; base: string;
  seconds: number; last: number; outcome: string;
};
type Account = { token: string; gates: Gate[] };
const file = () => join(dataDir(), 'onecontrol.json');
function read(): Account | null {
  return existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : null;
}
function write(account: Account) {
  const temp = file() + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(account), { mode: 0o600, flag: 'wx' });
  renameSync(temp, file());
}
export function soloStatus() {
  const account = read();
  return { gates: account?.gates.map(({ id, name, seconds, last, outcome }) =>
    ({ id, name, seconds, last, outcome })) ?? [], busy };
}

async function discoverSolo(save: boolean, input: { email?: string; password?: string } | undefined) {
  const { email, password } = input ?? {};
  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password)
    return { error: 'Enter your 1Control email and password.' };
  const options = { signal: AbortSignal.timeout(18000), redirect: 'error' as const };
  try {
    const auth = await fetch(signIn, { ...options, method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }) });
    if (!auth.ok) return { error: auth.status === 429 ? 'Too many attempts. Try later.' : 'Sign-in failed. Check your 1Control app login.' };
    const { idToken, refreshToken } = await auth.json() as { idToken?: string; refreshToken?: string };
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

      const gates: Gate[] = [];
      const devicesFound = [];
      for (const solo of devices) {
        const serial = Number(solo.serial);
        if (!Number.isSafeInteger(serial) || serial <= 0) continue;
        let link = Number(links?.find(l => l.pairedDevices?.some(p => Number(p.serial) === serial))?.serial);
        if (!link) {
          const res = await fetch(cloud + 'webAdmin/v1/device/' + serial + '/link?key=' + clientKey,
            { ...options, headers: { Authorization: 'Bearer ' + idToken } }).catch(() => null);
          if (res?.ok) link = Number((await res.json() as Link).serial);
        }
        const linked = Number.isSafeInteger(link) && link > 0;
        const channels = [];
        for (const a of solo.actions ?? []) {
          if (!a.cloned) continue;
          const name = String(a.name || 'Channel ' + a.number);
          channels.push(name);
          if (!linked || a.number == null || !Number.isSafeInteger(Number(a.number)) || Number(a.number) < 0) continue;
          gates.push({ id: randomUUID(), serial, link, name, base, action: Number(a.number), seconds: 0, last: 0, outcome: '' });
        }
        devicesFound.push({ name: String(solo.name || 'SOLO'), linked, channels });
      }
      if (save) {
        if (!refreshToken || !gates.length || gates.length !== devicesFound.flatMap(d => d.channels).length ||
            new Set(gates.map(g => g.serial + ':' + g.action)).size !== gates.length)
          return { error: 'Cannot save. Check the LINK pairing and channel numbers in 1Control.' };
        write({ token: refreshToken, gates });
      }
      return { devices: devicesFound };
    }
    return { error: empty ? 'Signed in. No SOLO devices listed.' : 'Signed in. Device list unavailable.' };
  } catch {
    return { error: 'Discovery failed. Check connectivity and retry.' };
  }
}

let busy = false;
type Input = { email?: string; password?: string; confirm?: boolean; id?: string; name?: string; seconds?: number };

export async function soloRequest(op: string, input: Input, actor: string, source: 'user' | 'claude-connector' = 'user') {
  if (busy) return { error: 'A 1Control request is in progress.' };
  busy = true;
  try {
    if (op === 'test' || op === 'save') return await discoverSolo(op === 'save', input);
    if (op === 'disconnect' && input.confirm === true) {
      if (existsSync(file())) unlinkSync(file());
      return { ok: true };
    }
    const account = read();
    const gate = account?.gates.find(g => g.id === input.id);
    if (!gate || !account) return { error: 'Refresh the saved connection.' };
    if (op === 'edit' && typeof input.name === 'string' && input.name.trim() &&
        typeof input.seconds === 'number' && Number.isInteger(input.seconds) && input.seconds >= 0 && input.seconds <= 3600) {
      gate.name = input.name.trim().slice(0, 80);
      gate.seconds = input.seconds;
      write(account);
      return { ok: true };
    }
    if (op !== 'activate' || input.confirm !== true) return { error: 'Confirmation required.' };
    if (Date.now() - gate.last < 15000) return { error: 'Wait 15 seconds between commands.' };
    const options = { signal: AbortSignal.timeout(15000), redirect: 'error' as const, method: 'POST' };
    const auth = await fetch('https://securetoken.googleapis.com/v1/token?key=' + signIn.split('?key=')[1], {
      ...options, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: account.token })
    });
    if (!auth.ok) return { error: 'Sign-in failed. Reconnect in Settings.' };
    const token = await auth.json() as { id_token: string; refresh_token?: string };
    if (!token.id_token) return { error: 'Reconnect in Settings.' };
    account.token = token.refresh_token || account.token;
    gate.last = Date.now();
    gate.outcome = 'Unconfirmed';
    write(account);
    let ok = false;
    try {
      const response = await fetch(cloud + gate.base + '/v1/link/' + gate.link + '/open?key=' + clientKey, {
        ...options, headers: { Authorization: 'Bearer ' + token.id_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ open: true, serial: gate.serial, action: gate.action, deviceType: 'Solo' })
      });
      ok = response.status === 200 || response.status === 204;
      gate.outcome = ok ? 'Command accepted' : 'Unconfirmed (HTTP ' + response.status + ')';
    } catch { /* An interrupted request may have operated the gate. Never retry. */ }
    write(account);
    logEvent({ class: 'action', category: 'security', summary: gate.name + ' · ' + gate.outcome,
      trigger: { source, detail: actor }, device: gate.id, ok, detail: '1Control · ' + actor });
    return ok ? { ok } : { error: gate.outcome + '. Check the entrance before trying again.' };
  } catch {
    return { error: 'Request failed. Verify the entrance before trying again.' };
  } finally { busy = false; }
}
