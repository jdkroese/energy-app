// In-memory sliding-window rate limiter for auth *issuance* (OTP sends, reset
// requests). Per-process and intentionally not persisted — we never want a disk
// write on every login attempt, and a restart simply resets the windows.
//
// FAIL-SAFE CONTRACT: callers treat a `true` ("limited") result as "skip the
// send / token mint" — never as "reject the login". A throttled user is never
// locked out; any code/link already delivered still works, and they can retry
// after the window. Limits are generous: a real user won't hit them; they only
// blunt spam / token-flooding abuse.

const buckets = new Map<string, number[]>();
const MAX_BUCKETS = 10_000;

/** Bound memory: forget idle keys, then the oldest ones (Map keeps insertion order). */
function prune(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [k, hits] of buckets) if (now - (hits.at(-1) ?? 0) > LONGEST_WINDOW_MS) buckets.delete(k);
  for (const k of buckets.keys()) {
    if (buckets.size < MAX_BUCKETS) break;
    buckets.delete(k);
  }
}

/** Forget the attempts for `key` (after a successful sign-in). */
export function resetLimit(key: string): void {
  buckets.delete(key);
}

/**
 * Record an attempt for `key` and report whether it should be throttled.
 * Returns true when `key` already has >= `max` attempts within `windowMs`.
 */
export function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    buckets.set(key, recent); // keep pruned history; do NOT add this attempt
    return true;
  }
  prune(now);
  recent.push(now);
  buckets.set(key, recent);
  return false;
}

// Generous thresholds — normal use sends 1 code / 1 reset; these only stop abuse.
export const OTP_SEND_MAX = 5;
export const OTP_SEND_WINDOW_MS = 15 * 60 * 1000; // 15 min, per user
export const RESET_MAX_PER_EMAIL = 3;
export const RESET_MAX_PER_IP = 10;
export const RESET_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const LONGEST_WINDOW_MS = 24 * 60 * 60 * 1000; // the daily AI limit

// Sign-in attempts, counted BEFORE the password/code check so parallel guesses count too.
// A successful sign-in clears them, so a household behind one address never notices.
export const LOGIN_MAX_PER_IP = 30;
export const LOGIN_MAX_PER_EMAIL = 10;
export const OTP_MAX_PER_USER = 15;
export const SIGNIN_WINDOW_MS = 15 * 60 * 1000;

// Paid AI calls and server-side page fetches, per user.
export const AI_MAX_PER_10_MIN = 30;
export const AI_MAX_PER_DAY = 200;
export const IMPORT_MAX_PER_HOUR = 60;
