// The private viewer stays beside state.json and out of the web build. Pin its
// exact bytes on both upload and read, since it carries executable HTML.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Router, raw } from 'express';
import { requireAdmin } from '../auth/middleware';
import { dataDir } from '../store';

const VIEWER_SHA256 = 'b7a083dd66841c7b7ad992b5bdbc403935706b73fd08addc9b02f7481f8d17a8';
const MIME = 'application/octet-stream';
const MAX_BYTES = 5 * 1024 * 1024;
const parseUpload = raw({ type: MIME, limit: MAX_BYTES, inflate: false });

/** Mounted after requireAuth. The digest argument lets tests use a public fixture. */
export function createHome3dRouter(digest = VIEWER_SHA256) {
  const router = Router();
  const file = join(dataDir(), 'home-3d.bin');
  const valid = (bytes: Buffer) =>
    bytes.length <= MAX_BYTES && createHash('sha256').update(bytes).digest('hex') === digest;

  router.get('/', async (_req, res) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    try {
      const bytes = await readFile(file);
      if (!valid(bytes)) return res.sendStatus(404);
      res.type(MIME).end(bytes);
    } catch (error) {
      res.sendStatus((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500);
    }
  });

  router.put('/', requireAdmin, (req, res, next) => {
    // The Vite proxy rewrites Host. Prefer the browser's Fetch Metadata
    // when present, otherwise compare Origin against the public host.
    const site = req.get('Sec-Fetch-Site');
    const protocol = req.get('X-Forwarded-Proto') ?? req.protocol;
    const origin = `${protocol}://${req.get('host')}`;
    if (site ? site !== 'same-origin' : req.get('origin') !== origin) return res.sendStatus(403);
    if (!req.is(MIME)) return res.sendStatus(415);
    parseUpload(req, res, (error?: { status?: number }) => {
      if (error) return res.sendStatus(error.status === 413 ? 413 : error.status === 415 ? 415 : 400);
      next();
    });
  }, async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !valid(req.body)) return res.sendStatus(422);
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(dataDir(), { recursive: true });
      await writeFile(tmp, req.body, { flag: 'wx', mode: 0o600 });
      await rename(tmp, file);
      res.sendStatus(204);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
      res.sendStatus(500);
    }
  });

  return router;
}
