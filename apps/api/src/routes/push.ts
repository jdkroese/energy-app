import * as notify from '../notify';
import * as store from '../store';
import type { StoredPushSubscription } from '../store';
import { assertPublicUrl } from '../kitchen/ssrf';

/** Devices kept per person (oldest dropped first), so one account cannot push out another's. */
const MAX_PER_USER = 20;

/** The server later POSTs to this address, so it must be a public https push service. */
async function assertPushEndpoint(endpoint: string): Promise<void> {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || endpoint.length > 2000) throw new Error('not https');
    await assertPublicUrl(url);
  } catch {
    throw Object.assign(new Error('invalid subscription endpoint'), { code: 'BAD_INPUT' });
  }
}

/** GET /api/push/vapid-public → the VAPID public key for client subscription. */
export function getVapidPublic(): unknown {
  return { ts: new Date().toISOString(), publicKey: notify.vapidPublicKey() };
}

interface SubscribeBody {
  subscription?: {
    endpoint?: string;
    expirationTime?: number | null;
    keys?: { p256dh?: string; auth?: string };
  };
}

/** POST /api/push/subscribe {subscription} → dedupe-store the PushSubscription. */
export async function subscribe(body: SubscribeBody, userId: string): Promise<unknown> {
  const sub = body?.subscription;
  const isKey = (k: unknown): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200;
  if (typeof sub?.endpoint !== 'string' || !isKey(sub.keys?.p256dh) || !isKey(sub.keys?.auth)) {
    throw new Error('invalid subscription (need endpoint + keys.p256dh + keys.auth)');
  }
  await assertPushEndpoint(sub.endpoint);
  const normalized: StoredPushSubscription = {
    endpoint: sub.endpoint,
    expirationTime: typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
    keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    userId,
  };

  const count = store.update((s) => {
    const others = s.pushSubscriptions.filter((x) => x.endpoint !== normalized.endpoint);
    const mine = [...others.filter((x) => x.userId === userId), normalized].slice(-MAX_PER_USER);
    s.pushSubscriptions = [...others.filter((x) => x.userId !== userId), ...mine];
    return s.pushSubscriptions.length;
  });

  return { ts: new Date().toISOString(), ok: true, subscriptions: count };
}
