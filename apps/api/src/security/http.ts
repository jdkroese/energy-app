// Request-level protection shared by EVERY route (mounted first in index.ts): response headers,
// same-origin enforcement for state changes, unsafe object keys, and the final error handler.

import type { NextFunction, Request, Response } from 'express';
import { isIP } from 'node:net';
import { config } from '../config';

const isProd = (): boolean => process.env.NODE_ENV === 'production';

// ---- Response headers -----------------------------------------------------------------

/** For documents the browser shows by itself (PDF): its built-in viewer needs more than 'none'. */
export const DOCUMENT_CSP = "default-src 'self'; object-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'";
const API_CSP = "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', API_CSP);
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  // Household data must not stay in shared caches; revalidation (ETag) still works.
  res.setHeader('Cache-Control', 'private, no-cache');
  if (isProd()) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
}

// ---- Client address --------------------------------------------------------------------

const isLoopback = (ip: string): boolean => ip === '::1' || ip.replace(/^::ffff:/, '').startsWith('127.');

/**
 * The caller's address, for rate limits and the sessions list. Forwarding headers count only when
 * the socket peer is this machine's own proxy (cloudflared → Caddy → API):
 *  - Caddy appends the peer IT saw as the last X-Forwarded-For entry; earlier entries are caller-supplied.
 *  - When that peer is the local tunnel (loopback), Cloudflare's CF-Connecting-IP names the visitor.
 */
export function clientIp(req: Request): string {
  const peer = req.socket?.remoteAddress ?? '';
  if (!isLoopback(peer)) return peer;
  const fwd = req.headers['x-forwarded-for'];
  const last = (Array.isArray(fwd) ? fwd.join(',') : fwd ?? '').split(',').at(-1)!.trim();
  if (isIP(last) && !isLoopback(last)) return last;
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && isIP(cf.trim())) return cf.trim();
  return peer;
}

/** Key for per-address limits: one IPv6 network (/64) counts as one address. */
export function limitAddress(ip: string): string {
  if (isIP(ip) !== 6 || ip.includes('.')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = ip.includes('::') ? Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0') : [];
  return `${[...left, ...gap, ...right].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// ---- Same-origin state changes ------------------------------------------------------------

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Token-authenticated protocol endpoints: called by other origins by design, never by cookie. */
const CROSS_ORIGIN_OK = new Set(['/api/mcp', '/api/oauth/register', '/api/oauth/token', '/api/oauth/revoke']);

function sameOrigin(req: Request, origin: string): boolean {
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false; // 'null' (sandboxed frame) and garbage
  }
  if (o.host === req.headers.host) return true;
  if (o.origin === config.publicBaseUrl || o.origin === config.oauth.issuer) return true;
  // The Vite dev proxy rewrites Host, so local development compares by loopback instead.
  return !isProd() && ['localhost', '127.0.0.1', '[::1]'].includes(o.hostname);
}

/** Refuse state changes a browser sends from another site. Non-browser clients send neither header. */
export function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method) || CROSS_ORIGIN_OK.has(req.path.replace(/\/+$/, '').toLowerCase())) return next();
  const site = req.headers['sec-fetch-site'];
  const origin = req.headers.origin;
  const ok = typeof site === 'string' ? site === 'same-origin' || site === 'none' : !origin || sameOrigin(req, origin);
  if (ok) return next();
  res.status(403).json({ error: 'forbidden' });
}

// ---- Unsafe object keys ---------------------------------------------------------------------

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** True for names that must never index a plain object used as a map. */
export const isUnsafeKey = (key: string): boolean => UNSAFE_KEYS.has(key);

/** JSON.parse reviver: drop `__proto__` members so merging a body can never touch a prototype. */
export const jsonReviver = (key: string, value: unknown): unknown => {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new SyntaxError('number out of range'); // e.g. 1e999
  return key === '__proto__' ? undefined : value;
};

/** Ids in the path are used as map keys in many handlers — refuse the unsafe ones once, here. */
export function rejectUnsafePath(req: Request, res: Response, next: NextFunction): void {
  let bad: boolean;
  try {
    bad = req.path.split('/').some((p) => isUnsafeKey(decodeURIComponent(p)));
  } catch {
    bad = true; // malformed percent-encoding
  }
  if (bad) return void res.status(400).json({ error: 'Bad request', code: 'BAD_INPUT' });
  next();
}

// ---- Errors ------------------------------------------------------------------------------------

/** Text of an error that is safe to return or log: query strings can carry keys and tokens. */
export function safeMessage(e: unknown): string {
  return String((e as Error)?.message ?? 'error').slice(0, 500).replace(/(https?:\/\/[^\s?"']+)\?[^\s"']*/gi, '$1');
}

/** Last in the chain: body-parser/upload problems → a short 4xx, everything else → 500. No internals. */
export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(err);
  const e = err as { status?: number; code?: string; name?: string };
  const status = e.name === 'MulterError' ? (e.code === 'LIMIT_FILE_SIZE' ? 413 : 400) : Number(e.status);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? 'File or request too large' : 'Bad request', code: 'BAD_INPUT' });
    return;
  }
  console.error('[energy-api] unhandled:', safeMessage(err));
  res.status(500).json({ error: 'Internal error' });
}
