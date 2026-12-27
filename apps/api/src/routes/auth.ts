// Auth route handlers, mounted under /api/auth/* (all PUBLIC except those that
// internally call requireAuth/requireAdmin via the router in index.ts).
//
// Security posture:
//  - No user enumeration: /login → generic 401; /request-reset → always 200.
//  - Lockout per account and address: 5 fails → 15 min lock; attempts are also bounded per IP and per account.
//  - bcrypt(12) password hashes; sha256-only token storage.
//  - 2FA via OTP (whatsapp|email), 6-digit, 10-min, 5 attempts.

import { Router, type Request, type Response } from 'express';
import * as notify from '../notify';
import * as store from '../store';
import { config } from '../config';
import {
  rateLimited,
  resetLimit,
  LOGIN_MAX_PER_EMAIL,
  LOGIN_MAX_PER_IP,
  OTP_MAX_PER_USER,
  OTP_SEND_MAX,
  OTP_SEND_WINDOW_MS,
  RESET_MAX_PER_EMAIL,
  RESET_MAX_PER_IP,
  RESET_WINDOW_MS,
  SIGNIN_WINDOW_MS,
} from '../auth/ratelimit';
import { deliverOtp, deliverResetLink } from '../auth/deliver';
import { endPending, isPending, PENDING_TTL_MS, startPending } from '../auth/pending';
import { limitAddress } from '../security/http';
import { clientIp, requireAdmin, requireAuth, userAgent } from '../auth/middleware';
import {
  clearSessionCookie,
  PENDING,
  readCookie,
  setPendingCookie,
  setSessionCookie,
  setTrustedDeviceCookie,
  SID,
  TDID,
} from '../auth/cookies';
import { assertStrongPassword, hashPassword, verifyPassword } from '../auth/password';
import {
  clearLoginAttempts,
  consumeSetupToken,
  createSetupToken,
  createUser,
  deleteUser,
  ensureKioskUser,
  findUserByEmail,
  findUserById,
  isLockedOut,
  normalizeEmail,
  publicUser,
  recordFailedLogin,
  setPasswordHash,
  updateUserRole,
} from '../auth/users';
import {
  consumeResetToken,
  createOtp,
  createResetToken,
  createSession,
  createTrustedDevice,
  hasValidTrustedDevice,
  listSessions,
  listTrustedDevices,
  revokeAllUserSessions,
  revokeSessionById,
  revokeSessionByToken,
  revokeTrustedDevice,
  revokeUserOtps,
  revokeUserResetTokens,
  verifyOtp,
  uaLabel,
} from '../auth/sessions';
import { tokenMatches } from '../auth/tokens';
import type { AuthUser, TwoFactorChannel } from '../store';

export const authRouter = Router();

const RESET_BASE = 'https://home.hirobo.nl/reset';
const SETUP_BASE = 'https://home.hirobo.nl/setup';

/** Text from a request body; anything else counts as empty. */
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function ctx(req: Request) {
  return { ua: userAgent(req), ip: clientIp(req) };
}

/** Audit line for the service log. Account ids only: no addresses, codes or tokens. */
function audit(event: string, req: Request, userId?: string): void {
  console.log(`[auth] ${event} user=${userId ?? '-'} ip=${clientIp(req) || '-'}`);
}

/** Start a fresh session for this browser and drop the one it replaces. */
function signIn(req: Request, res: Response, userId: string): void {
  revokeSessionByToken(readCookie(req, SID));
  setSessionCookie(res, createSession(userId, ctx(req)));
}

// ---- POST /login --------------------------------------------------------

authRouter.post('/login', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { email?: unknown; password?: unknown };
  const email = normalizeEmail(body.email);
  const password = str(body.password);

  // Lockout is checked first; response is the same generic 401 to avoid
  // distinguishing locked vs. wrong-password (no enumeration / oracle).
  const ip = clientIp(req);
  const net = limitAddress(ip);
  if (!email || isLockedOut(email, net)) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  // Counted before the (slow) password check, so a burst of parallel guesses is bounded too.
  const ipKey = `login:ip:${net}`;
  const emailKey = `login:email:${email}`;
  const user = findUserByEmail(email);
  const knownAddress = !!user && store.get().auth.sessions.some((x) => x.userId === user.id && x.ip === ip);
  if (
    rateLimited(ipKey, LOGIN_MAX_PER_IP, SIGNIN_WINDOW_MS) ||
    (!knownAddress && rateLimited(emailKey, LOGIN_MAX_PER_EMAIL, SIGNIN_WINDOW_MS))
  ) {
    audit('sign-in throttled', req);
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  // Always one bcrypt compare, so an unknown address answers as slowly as a known one.
  const ok = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user || !ok) {
    if (user) recordFailedLogin(email, net); // only count attempts on real accounts
    audit('sign-in failed', req, user?.id);
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  clearLoginAttempts(email, net);
  resetLimit(ipKey);
  resetLimit(emailKey);

  // 2FA: require an OTP unless this device is already trusted.
  const trusted = hasValidTrustedDevice(user.id, readCookie(req, TDID));
  if (user.twoFactor.enabled && !trusted) {
    // Throttle OTP *delivery* (anti-spam) without ever blocking login: when
    // rate-limited we skip minting/sending a new code — any code already sent
    // (10-min TTL) still verifies, and the user can request again after the window.
    if (!rateLimited(`otp:${user.id}`, OTP_SEND_MAX, OTP_SEND_WINDOW_MS)) {
      const code = createOtp(user.id, 'login');
      if (config.auth.debugSecrets) console.log(`[auth] login OTP for ${user.email}: ${code}`);
      await deliverOtp(user, code);
    }
    setPendingCookie(res, startPending(user.id), PENDING_TTL_MS);
    res.json({ step: 'otp', channel: user.twoFactor.channel });
    return;
  }

  signIn(req, res, user.id);
  audit('signed in', req, user.id);
  res.json({ user: publicUser(user) });
});

// ---- POST /verify-otp ---------------------------------------------------

authRouter.post('/verify-otp', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as {
    email?: unknown;
    code?: unknown;
    trustDevice?: unknown;
  };
  const email = normalizeEmail(body.email);
  const code = str(body.code);
  const user = email ? findUserByEmail(email) : undefined;
  const pending = readCookie(req, PENDING);
  if (!user || !isPending(pending, user.id)) {
    res.status(401).json({ error: 'Invalid or expired code' });
    return;
  }

  const limitKey = `otp-verify:${user.id}`;
  const result = rateLimited(limitKey, OTP_MAX_PER_USER, SIGNIN_WINDOW_MS) ? 'limited' : verifyOtp(user.id, 'login', code);
  if (result !== 'ok') {
    audit(`sign-in code ${result}`, req, user.id);
    res.status(401).json({ error: 'Invalid or expired code' });
    return;
  }

  resetLimit(limitKey);
  endPending(pending);
  setPendingCookie(res, '', 0);
  signIn(req, res, user.id);
  audit('signed in with code', req, user.id);

  if (body.trustDevice === true) {
    const tdToken = createTrustedDevice(user.id, userAgent(req));
    setTrustedDeviceCookie(res, tdToken);
  }

  res.json({ user: publicUser(user) });
});

// ---- POST /logout -------------------------------------------------------

authRouter.post('/logout', (req: Request, res: Response) => {
  revokeSessionByToken(readCookie(req, SID));
  clearSessionCookie(res);
  res.json({ ok: true });
});

// ---- GET /me ------------------------------------------------------------

authRouter.get('/me', requireAuth, (req: Request, res: Response) => {
  const u = req.user as AuthUser;
  // Expose the user's real 2FA state (so the Settings toggle seeds from truth and
  // can't accidentally disable 2FA) plus whether WhatsApp delivery is available
  // (so the UI can steer users to a channel that actually works).
  res.json({
    user: publicUser(u),
    twoFactor: u.twoFactor,
    whatsappAvailable: notify.whatsAppConfigured(),
  });
});

// ---- POST /request-reset (ALWAYS 200) -----------------------------------

authRouter.post('/request-reset', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { email?: unknown };
  const email = normalizeEmail(body.email);
  const user = email ? findUserByEmail(email) : undefined;
  // Throttle by email AND IP so /request-reset can't be used to spam a victim's
  // inbox or flood live reset tokens. Evaluated even for unknown emails (so the
  // timing/behaviour can't enumerate accounts) and the response is ALWAYS 200;
  // when limited we simply skip the token mint + send.
  const limited =
    !email ||
    rateLimited(`reset:ip:${limitAddress(clientIp(req))}`, RESET_MAX_PER_IP, RESET_WINDOW_MS) ||
    rateLimited(`reset:email:${email}`, RESET_MAX_PER_EMAIL, RESET_WINDOW_MS);
  // The wall-tablet account never signs in with a password, so it has nothing to reset.
  if (user && user.role !== 'kiosk' && !limited) {
    audit('password reset requested', req, user.id);
    const token = createResetToken(user.id);
    const link = `${RESET_BASE}?token=${token}`;
    if (config.auth.debugSecrets) console.log(`[auth] password reset link for ${user.email}: ${link}`);
    // Not awaited: waiting for the send would make known addresses answer slower than unknown ones.
    void deliverResetLink(user, link).catch((e) => console.error('[auth] reset delivery failed:', (e as Error).message));
  }
  // Same response whether or not the email exists / was throttled.
  res.json({ ok: true });
});

// ---- POST /reset --------------------------------------------------------

authRouter.post('/reset', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { token?: unknown; password?: unknown };
  const token = str(body.token);
  let password: string;
  try {
    password = assertStrongPassword(body.password);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message, code: 'BAD_INPUT' });
    return;
  }

  const user = consumeResetToken(token);
  if (!user) {
    res.status(400).json({ error: 'Invalid or expired reset token', code: 'BAD_INPUT' });
    return;
  }

  const hash = await hashPassword(password);
  setPasswordHash(user.id, hash);
  // Invalidate everything for that user: sessions, OTPs, reset tokens.
  revokeAllUserSessions(user.id);
  revokeUserOtps(user.id);
  revokeUserResetTokens(user.id);
  clearLoginAttempts(user.email);
  audit('password reset', req, user.id);

  res.json({ ok: true });
});

// ---- POST /setup --------------------------------------------------------

authRouter.post('/setup', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { token?: unknown; password?: unknown; name?: unknown };
  const token = str(body.token);
  let password: string;
  try {
    password = assertStrongPassword(body.password);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message, code: 'BAD_INPUT' });
    return;
  }

  const user = consumeSetupToken(token);
  if (!user) {
    res.status(400).json({ error: 'Invalid or expired setup token', code: 'BAD_INPUT' });
    return;
  }

  const hash = await hashPassword(password);
  setPasswordHash(user.id, hash);
  const name = str(body.name).trim();
  if (name) {
    store.update((s) => {
      const u = s.auth.users.find((x) => x.id === user.id);
      if (u) u.name = name;
    });
  }

  const fresh = findUserById(user.id) as AuthUser;
  signIn(req, res, fresh.id);
  audit('account set up', req, fresh.id);
  res.json({ user: publicUser(fresh) });
});

// ---- POST /2fa (session) ------------------------------------------------

authRouter.post('/2fa', requireAuth, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { enabled?: unknown; channel?: unknown };
  const enabled = Boolean(body.enabled);
  const channel: TwoFactorChannel = body.channel === 'email' ? 'email' : 'whatsapp';
  // Don't let a user arm 2FA on a channel that can't deliver — that's the classic
  // lock-out. WhatsApp is only selectable once a provider is configured.
  if (enabled && channel === 'whatsapp' && !notify.whatsAppConfigured()) {
    res.status(400).json({
      error: 'WhatsApp delivery isn’t configured — choose Email for two-factor codes.',
      code: 'BAD_INPUT',
    });
    return;
  }
  const user = req.user as AuthUser;
  store.update((s) => {
    const u = s.auth.users.find((x) => x.id === user.id);
    if (u) u.twoFactor = { enabled, channel };
  });
  audit(`two-step sign-in ${enabled ? 'on' : 'off'}`, req, user.id);
  res.json({ twoFactor: { enabled, channel } });
});

// ---- GET /sessions + revoke ---------------------------------------------

authRouter.get('/sessions', requireAuth, (req: Request, res: Response) => {
  const user = req.user as AuthUser;
  const sidRaw = readCookie(req, SID);
  const tdidRaw = readCookie(req, TDID);
  // Shape matches the web SessionsResponse contract exactly
  // ({ sessions: SessionInfo[], trusted: TrustedDevice[] }). Mismatched keys
  // here previously crashed the Settings screen (undefined.length).
  const sessions = listSessions(user.id).map((s) => ({
    id: s.tokenHash, // hash doubles as the opaque revoke id (not the raw token)
    device: uaLabel(s.ua),
    location: s.ip,
    lastSeen: new Date(s.createdAt).toISOString(),
    current: sidRaw ? tokenMatches(sidRaw, s.tokenHash) : false,
  }));
  const trusted = listTrustedDevices(user.id).map((d) => ({
    id: d.id,
    device: d.label,
    expiresAt: new Date(d.expiresAt).toISOString(),
    current: tdidRaw ? tokenMatches(tdidRaw, d.tokenHash) : false,
  }));
  res.json({ sessions, trusted });
});

authRouter.delete('/sessions/:id', requireAuth, (req: Request, res: Response) => {
  const user = req.user as AuthUser;
  const ok = revokeSessionById(user.id, String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  res.json({ ok: true });
});

authRouter.delete('/trusted/:id', requireAuth, (req: Request, res: Response) => {
  const user = req.user as AuthUser;
  const ok = revokeTrustedDevice(user.id, String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  res.json({ ok: true });
});

// ---- ADMIN: users -------------------------------------------------------

authRouter.get('/users', requireAdmin, (_req: Request, res: Response) => {
  const users = store.get().auth.users.map((u) => ({
    ...publicUser(u),
    twoFactor: u.twoFactor,
    hasPassword: u.passwordHash !== null,
    createdAt: u.createdAt,
  }));
  res.json({ users });
});

authRouter.post('/users', requireAdmin, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { email?: unknown; name?: unknown; role?: unknown };
  try {
    const user = createUser({
      email: str(body.email),
      name: str(body.name),
      role: body.role === 'admin' ? 'admin' : 'user',
    });
    const token = createSetupToken(user);
    audit(`account created (${user.role}) by ${req.user?.id}`, req, user.id);
    res.json({
      user: publicUser(user),
      setupToken: token,
      setupUrl: `${SETUP_BASE}?token=${token}`,
    });
  } catch (e) {
    const err = e as Error & { code?: string };
    res.status(err.code === 'BAD_INPUT' ? 400 : 500).json({
      error: err.message,
      code: err.code ?? 'ERROR',
    });
  }
});

// ---- ADMIN: kiosk (wall-tablet) provisioning ---------------------------
//
// Turn the CALLING browser into a limited-role wall tablet: ensure the single kiosk user
// exists, then mint a session for it and set the `sid` cookie on THIS response — exactly
// as /login does. The browser's session is swapped to the kiosk role (safe day-to-day
// controls only), and the ~30-day session persistence keeps it logged in across reboots.
// Admin-gated at its mount in index.ts.
export function provisionKiosk(req: Request, res: Response): void {
  const user = ensureKioskUser();
  signIn(req, res, user.id);
  audit(`wall tablet provisioned by ${req.user?.id}`, req, user.id);
  res.json({
    ts: new Date().toISOString(),
    ok: true,
    user: publicUser(user),
  });
}

authRouter.delete('/users/:id', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const self = req.user as AuthUser;
  if (id === self.id) {
    res.status(400).json({ error: 'Cannot delete your own account', code: 'BAD_INPUT' });
    return;
  }
  const ok = deleteUser(id);
  if (!ok) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  audit(`account deleted by ${self.id}`, req, id);
  res.json({ ok: true });
});

// ---- ADMIN: change an existing user's role ------------------------------

authRouter.patch('/users/:id/role', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const self = req.user as AuthUser;
  if (id === self.id) {
    res.status(400).json({ error: 'Cannot change your own role', code: 'BAD_INPUT' });
    return;
  }
  const body = (req.body ?? {}) as { role?: unknown };
  if (body.role !== 'admin' && body.role !== 'user') {
    res.status(400).json({ error: 'Role must be "admin" or "user"', code: 'BAD_INPUT' });
    return;
  }
  const updated = updateUserRole(id, body.role);
  if (!updated) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  audit(`role set to ${updated.role} by ${self.id}`, req, id);
  res.json({ user: publicUser(updated) });
});

// ---- ADMIN: (re)issue a setup link for a passwordless user ---------------
//
// Covers a link that was closed before it was copied, or one whose TTL expired
// before the invitee used it — without needing to delete + recreate the account.

authRouter.post('/users/:id/setup-link', requireAdmin, (req: Request, res: Response) => {
  const target = findUserById(String(req.params.id));
  if (!target) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  if (target.passwordHash !== null) {
    res.status(400).json({ error: 'User already has a password set', code: 'BAD_INPUT' });
    return;
  }
  const token = createSetupToken(target);
  res.json({ setupUrl: `${SETUP_BASE}?token=${token}` });
});
