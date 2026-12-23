// Between the password step and the code step of a two-step sign-in. Only the browser that passed the
// password step holds the token, so a stranger can neither try codes nor use up the owner's attempts.
// In memory on purpose: after a restart the person simply signs in again.

import { randomBytes } from 'node:crypto';
import { sha256 } from './tokens';

export const PENDING_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING = 1000;
const pending = new Map<string, { userId: string; expiresAt: number }>();

export function startPending(userId: string): string {
  const now = Date.now();
  for (const [k, p] of pending) if (p.expiresAt < now || pending.size >= MAX_PENDING) pending.delete(k);
  const token = randomBytes(32).toString('hex');
  pending.set(sha256(token), { userId, expiresAt: now + PENDING_TTL_MS });
  return token;
}

export function isPending(token: string | undefined, userId: string): boolean {
  const p = token ? pending.get(sha256(token)) : undefined;
  return !!p && p.userId === userId && p.expiresAt > Date.now();
}

export function endPending(token: string | undefined): void {
  if (token) pending.delete(sha256(token));
}
