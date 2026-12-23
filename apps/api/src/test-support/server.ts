// Boots the REAL server (src/index.ts, every route and middleware) on a random local port with a
// throwaway data directory and no outside network (see offline.mjs), for the access-control tests.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { build } from 'esbuild';

export type Role = 'admin' | 'user' | 'kiosk';
export const PASSWORD = 'correct horse battery';

export interface TestServer {
  url: string;
  dir: string;
  log(): string;
  state(): Record<string, any>;
  /** Request as a role (or anonymous); JSON body when given. */
  call(role: Role | null, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  stop(): Promise<void>;
}

const DAY = 24 * 60 * 60 * 1000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const sid = (role: Role) => `test-session-${role}`;

// One bundle per test process, built like production (build.mjs) — it boots far faster than tsx.
let bundle: Promise<string> | null = null;
function serverBundle(): Promise<string> {
  bundle ??= (async () => {
    const outfile = resolve('node_modules/.cache', `server-test-${process.pid}.cjs`);
    await build({
      entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', target: 'node22', format: 'cjs',
      external: ['better-sqlite3', 'pdfjs-dist'], logLevel: 'error',
    });
    process.once('exit', () => rmSync(outfile, { force: true }));
    return outfile;
  })();
  return bundle;
}

function freePort(): Promise<number> {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });
}

export async function startServer(opts: { state?: Record<string, unknown>; env?: Record<string, string> } = {}): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), 'energy-test-'));
  const now = Date.now();
  const passwordHash = bcrypt.hashSync(PASSWORD, 4);
  const roles: Role[] = ['admin', 'user', 'kiosk'];
  const auth = {
    users: roles.map((role) => ({
      id: `u-${role}`,
      email: role === 'kiosk' ? 'kiosk@local' : `${role}@example.test`,
      name: role,
      role,
      passwordHash: role === 'kiosk' ? null : passwordHash,
      twoFactor: { enabled: false, channel: 'email' },
      createdAt: now,
    })).concat([{
      id: 'u-twostep', email: 'twostep@example.test', name: 'user', role: 'user', passwordHash,
      twoFactor: { enabled: true, channel: 'email' }, createdAt: now,
    }]),
    sessions: roles.map((role) => ({
      tokenHash: sha256(sid(role)), userId: `u-${role}`, createdAt: now, expiresAt: now + 30 * DAY, ua: 'test', ip: '127.0.0.1',
    })),
    trustedDevices: [], otps: [], resetTokens: [], setupTokens: [], loginAttempts: {},
    oneTimeSeedsApplied: ['2026-08-11:diederik-admin'],
  };
  const { auth: extraAuth, ...rest } = (opts.state ?? {}) as { auth?: Record<string, unknown> };
  const stateFile = join(dir, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ ...rest, auth: { ...auth, ...extraAuth } }));

  const port = await freePort();
  const mediaPort = await freePort();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMPDIR: process.env.TMPDIR,
    NODE_ENV: 'test', API_HOST: '127.0.0.1', API_PORT: String(port), MEDIA_PORT: String(mediaPort),
    STATE_FILE: stateFile, DATA_DIR: dir, KITCHEN_FILE: join(dir, 'kitchen.json'), EVENTS_LOG_FILE: join(dir, 'events.jsonl'),
    ARBITRAGE_LOG_FILE: join(dir, 'arbitrage.jsonl'), TUYA_LOCAL_ENABLED: '0', RESEND_API_KEY: '', CALLMEBOT_KEY: '',
    WHATSAPP_TOKEN: '', ANTHROPIC_API_KEY: '', TESLA_REFRESH_TOKEN: '', SONNEN_API_TOKEN: '', ENERGY_BOOT_DISARMED: '1',
    ...opts.env,
  };
  const offline = pathToFileURL(resolve('src/test-support/offline.mjs')).href;
  const child = spawn(process.execPath, ['--import', offline, await serverBundle()], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (out += b));

  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null) {
      const gone = new Promise((ok) => child.once('exit', ok));
      child.kill('SIGKILL');
      await gone;
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  const deadline = Date.now() + 240_000; // generous: CI and busy dev machines
  for (;;) {
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`server did not start:\n${out}`);
    }
    if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) break;
    await new Promise((ok) => setTimeout(ok, 150));
  }

  return {
    url, dir, stop,
    log: () => out,
    state: () => JSON.parse(readFileSync(stateFile, 'utf8')),
    call: (role, method, path, body, headers = {}) =>
      fetch(url + path, {
        method,
        redirect: 'manual',
        headers: {
          ...(role ? { cookie: `sid=${sid(role)}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
  };
}
