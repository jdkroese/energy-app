// The Home connector: a stateless remote MCP server at /api/mcp (Streamable HTTP) guarded by
// the OAuth tokens of ../oauth. Four tools only — this is the house (docs/56):
//   home_status  (read-only)           scope home:read
//   lights_scene (plain write)         scope lights:write → acts on the FIRST tap
//   front_door   (destructiveHint)     scope door:write + Settings switch + admin
//   gate         (destructiveHint)     same gating → one 1Control gate/garage impulse
// front_door and gate are deliberately NOT marked read-only / plain-write: the Claude host then
// holds the first call for a "tap again" confirmation, which is the widget's safety for the
// entrances. lights_scene is an explicit plain write (destructiveHint: false, owner decision
// 2026-12-21): lights are low-risk, so they switch on one tap.

import type { Request, Response } from 'express';
import { Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { config } from '../config';
import { rateLimited } from '../auth/ratelimit';
import { verifyAccessToken, type TokenInfo } from '../oauth/service';
import { guardedLockCommand } from '../routes/locks';
import { applyScene } from '../routes/lights';
import { soloRequest } from '../onecontrol';
import { widgetGates } from './widget';
import { runFrontDoor, runGate, runLightsScene, type ActionDeps, type ToolResult } from './actions';
import { doorFromLoqed, getHomeStatus, lightsFromScene } from './home-status';

export const WRITE_LIMIT_PER_MIN = 10;

export const resourceUrl = (): string => `${config.oauth.issuer}/api/mcp`;
export const resourceMetadataUrl = (): string => `${config.oauth.issuer}/.well-known/oauth-protected-resource/api/mcp`;

export function defaultActionDeps(): ActionDeps {
  return {
    applyScene: (id, on) => applyScene(id, on),
    lockCommand: (lockId, action, user, by) => guardedLockCommand(lockId, action, true, user, by),
    lightsBlock: lightsFromScene,
    doorBlock: doorFromLoqed as ActionDeps['doorBlock'],
    gateCommand: (id, actor) => soloRequest('activate', { id, confirm: true }, actor, 'claude-connector'),
    gates: widgetGates,
  };
}

function asContent(r: ToolResult) {
  const body = { ok: r.ok, message: r.message, ...(r.data ?? {}) };
  return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], structuredContent: body, ...(r.ok ? {} : { isError: true }) };
}

/** One MCP server per request, bound to the verified token (stateless transport). */
export function buildMcpServer(info: TokenInfo, deps: ActionDeps = defaultActionDeps(), status: () => Promise<unknown> = getHomeStatus): McpServer {
  const server = new McpServer({ name: 'home', version: '1.0.0' });
  const limited = (): ToolResult | null =>
    rateLimited(`mcp-write:${info.grantId}`, WRITE_LIMIT_PER_MIN, 60_000)
      ? { ok: false, message: 'Too many switch commands; wait a minute.' }
      : null;

  server.registerTool(
    'home_status',
    {
      title: 'Home status',
      description:
        'Current solar, home use, grid, battery, car charging, front-door state, 1Control gates and garage (entrances: last impulse only, no open/closed state), widget lights scene, and today\'s hourly solar/home curves with the solar forecast. Values are null when a source is offline.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (!info.scopes.includes('home:read')) return asContent({ ok: false, message: 'Missing home:read scope.' });
      const s = (await status()) as Record<string, unknown>;
      return { content: [{ type: 'text' as const, text: JSON.stringify(s) }], structuredContent: s };
    },
  );

  server.registerTool(
    'lights_scene',
    {
      title: 'Widget lights scene',
      description: 'Switch the saved widget lights scene on (apply it) or off (turn its lights off). Returns the new lights state.',
      inputSchema: { on: z.boolean().describe('true = apply the scene, false = turn its lights off') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ on }) => asContent(limited() ?? (await runLightsScene(info, { on }, deps))),
  );

  server.registerTool(
    'front_door',
    {
      title: 'Front door',
      description: "Open (pull the latch) or lock (night lock) the front door. Needs the door permission and an admin account; can be switched off in Home settings.",
      inputSchema: { action: z.enum(['open', 'lock']).describe("'open' = unlock and pull the latch, 'lock' = night lock") },
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ action }) => asContent(limited() ?? (await runFrontDoor(info, { action }, deps))),
  );

  server.registerTool(
    'gate',
    {
      title: 'Gate or garage',
      description:
        'Send one open/close impulse to a 1Control gate or garage door, like pressing its remote. Pass an id or exact name from home_status.entrances. These entrances report no open/closed state. Needs the door permission and an admin account; can be switched off in Home settings.',
      inputSchema: { gate: z.string().min(1).max(100) },
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ gate }) => asContent(limited() ?? (await runGate(info, { gate }, deps))),
  );

  return server;
}

function bearer(req: Request): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m?.[1];
}

export function unauthorized(res: Response, hadToken: boolean): void {
  const attrs = [`resource_metadata="${resourceMetadataUrl()}"`];
  if (hadToken) attrs.unshift('error="invalid_token"');
  res.setHeader('WWW-Authenticate', `Bearer ${attrs.join(', ')}`);
  res.status(401).json({ error: 'unauthorized' });
}

export function mcpRouter(deps: ActionDeps = defaultActionDeps(), status: () => Promise<unknown> = getHomeStatus): Router {
  const r = Router();
  r.all('/api/mcp', async (req: Request, res: Response) => {
    const token = bearer(req);
    const info = verifyAccessToken(token);
    if (!info) return unauthorized(res, token !== undefined);
    if (req.method !== 'POST') {
      // Stateless server: no standalone SSE stream and no sessions to terminate.
      res.setHeader('Allow', 'POST');
      res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
      return;
    }
    const server = buildMcpServer(info, deps, status);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('[mcp] request failed:', (e as Error).message);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });
  return r;
}
