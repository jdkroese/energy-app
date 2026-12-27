// Auth middleware: requireAuth validates the `sid` cookie and attaches the
// user; requireAdmin additionally enforces the admin role.

import type { NextFunction, Request, Response } from 'express';
import type { AuthUser } from '../store';
import { readCookie, SID } from './cookies';
import { validateSession } from './sessions';

// Augment Express Request with the authenticated user.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export { clientIp } from '../security/http';

export function userAgent(req: Request): string {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' ? ua : '';
}

/** Validate the session cookie, refresh expiry, attach req.user, or 401. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const raw = readCookie(req, SID);
  const result = validateSession(raw);
  if (!result) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  req.user = result.user;
  next();
}

/**
 * Refuse the wall tablet (kiosk role) on routes outside its day-to-day controls: household settings,
 * bills and connection checks. Runs after requireAuth.
 */
export function blockKiosk(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role === 'kiosk') {
    res.status(403).json({ error: 'not available on the wall tablet' });
    return;
  }
  next();
}

/** requireAuth + admin role. */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.user?.role !== 'admin') {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    next();
  });
}

/**
 * requireAuth + (admin OR kiosk role). Gates the SAFE day-to-day control subset a wall
 * tablet may drive (lights/climate/blinds/rooms/radio/speakers/alarm/scene-apply) while
 * keeping control-authority + settings admin-only. A kiosk user can act here; everyone
 * else needs admin.
 */
export function requireKioskOrAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.user?.role !== 'admin' && req.user?.role !== 'kiosk') {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    next();
  });
}
