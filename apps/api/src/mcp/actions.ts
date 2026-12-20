// The three WRITE tools of the Home connector (docs/56), gated and logged here so the gating is
// unit-testable without the MCP transport or real devices.
//
//   lights_scene : scope lights:write  → the ONE saved widget scene on/off
//   front_door   : scope door:write AND Settings switch AND an admin user → LOQED open | lock
//
//   gate         : scope door:write AND Settings switch AND an admin user → one 1Control impulse
//                  (bottom gate, top gate, garage; they report no open/closed state)
//
// Every attempt (allowed, denied or failed) lands in the Event Viewer: trigger
// `claude-connector`, detail = the Claude client name; the door and gates under category `security`.

import { logEvent } from '../events';
import * as store from '../store';
import type { LightScene } from '../store';
import type { TokenInfo } from '../oauth/service';
import { doorEnabled, frontDoorConfig, widgetScene } from './widget';

export interface ActionDeps {
  applyScene(id: string, on: boolean): Promise<unknown>;
  lockCommand(
    lockId: string,
    action: 'open' | 'lock',
    user: { id: string; name?: string; email: string; role: string },
    by: { name: string; source: 'claude-connector' },
  ): Promise<unknown>;
  /** Fresh state blocks to return after the write. */
  lightsBlock(): Promise<{ scene: string | null; on: boolean | null }>;
  doorBlock(): Promise<{ name: string; state: string } | null>;
  /** One 1Control impulse. soloRequest logs its own Event Viewer entry. */
  gateCommand(id: string, actor: string): Promise<{ ok?: boolean; error?: string }>;
  gates(): { id: string; name: string }[];
}

export interface ToolResult {
  ok: boolean;
  /** Human-readable line for the model/widget. */
  message: string;
  data?: Record<string, unknown>;
}

const refuse = (message: string): ToolResult => ({ ok: false, message });

function user(info: TokenInfo) {
  return store.get().auth.users.find((u) => u.id === info.userId) ?? null;
}

function logWrite(info: TokenInfo, ok: boolean, category: 'app' | 'security', summary: string, detail: string, data: Record<string, unknown>): void {
  logEvent({
    class: 'action',
    category,
    summary,
    trigger: { source: 'claude-connector', detail: info.clientName },
    ok,
    detail,
    data: { client: info.clientName, ...data },
  });
}

export async function runLightsScene(info: TokenInfo, input: { on: boolean }, deps: ActionDeps): Promise<ToolResult> {
  const on = input.on === true;
  const scene: LightScene | null = widgetScene();
  const name = scene?.name ?? 'widget scene';
  if (!info.scopes.includes('lights:write')) {
    logWrite(info, false, 'app', `Lights "${name}": ${on ? 'on' : 'off'} denied`, 'Token lacks the lights:write scope', { tool: 'lights_scene', on });
    return refuse('This connection was not allowed to switch lights (missing lights:write scope).');
  }
  if (!scene) {
    logWrite(info, false, 'app', 'Lights: no widget scene set', 'No lights scene exists', { tool: 'lights_scene', on });
    return refuse('No lights scene is set. Choose one in Home → Settings → iPhone widget.');
  }
  try {
    await deps.applyScene(scene.id, on);
  } catch (e) {
    logWrite(info, false, 'app', `Lights "${scene.name}": ${on ? 'on' : 'off'} failed`, (e as Error).message, { tool: 'lights_scene', on, scene: scene.id });
    return refuse(`Could not switch the lights: ${(e as Error).message}`);
  }
  logWrite(info, true, 'app', `Lights "${scene.name}" switched ${on ? 'on' : 'off'}`, `via ${info.clientName}`, { tool: 'lights_scene', on, scene: scene.id });
  const lights = await deps.lightsBlock().catch(() => ({ scene: scene.name, on: null }));
  return { ok: true, message: `Lights "${scene.name}" ${on ? 'on' : 'off'}.`, data: { lights } };
}

export async function runFrontDoor(info: TokenInfo, input: { action: 'open' | 'lock' }, deps: ActionDeps): Promise<ToolResult> {
  const action = input.action;
  const cfg = frontDoorConfig();
  const label = cfg?.name ?? 'Front door';
  const deny = (why: string, detail: string): ToolResult => {
    logWrite(info, false, 'security', `${label}: ${action} denied (connector)`, detail, { tool: 'front_door', action, command: action });
    return refuse(why);
  };
  if (action !== 'open' && action !== 'lock') return refuse("action must be 'open' or 'lock'.");
  if (!info.scopes.includes('door:write')) return deny('This connection was not allowed to use the door (missing door:write scope).', 'Token lacks the door:write scope');
  if (!doorEnabled()) return deny('The front door is switched off for Claude. Turn it on in Home → Settings → iPhone widget.', 'Settings switch "Allow the front door from Claude" is off');
  const u = user(info);
  if (!u || u.role !== 'admin') return deny('Only an admin may use the front door.', 'Connected user is not an admin');
  if (!cfg) return deny('No front-door lock is configured.', 'No LOQED lock named "Front …"');
  try {
    // The host's "tap again" is the confirmation, so confirm:true is passed to the shared guard.
    await deps.lockCommand(cfg.id, action, u, { name: `${u.name || u.email} via Claude connector (${info.clientName})`, source: 'claude-connector' });
  } catch (e) {
    logWrite(info, false, 'security', `${label}: ${action} failed (connector)`, (e as Error).message, { tool: 'front_door', action });
    return refuse(`The door did not respond: ${(e as Error).message}`);
  }
  const door = await deps.doorBlock().catch(() => null);
  return { ok: true, message: `${label}: ${action === 'open' ? 'opening' : 'locking'}.`, data: { door } };
}

export async function runGate(info: TokenInfo, input: { gate: string }, deps: ActionDeps): Promise<ToolResult> {
  const asked = String(input.gate ?? '').trim();
  const deny = (why: string, detail: string): ToolResult => {
    logWrite(info, false, 'security', `Gate "${asked.slice(0, 60)}": command denied (connector)`, detail, { tool: 'gate', gate: asked.slice(0, 60) });
    return refuse(why);
  };
  if (!info.scopes.includes('door:write')) return deny('This connection was not allowed to use the gates (missing door:write scope).', 'Token lacks the door:write scope');
  if (!doorEnabled()) return deny('Doors and gates are switched off for Claude. Turn them on in Home → Settings → iPhone widget.', 'Settings switch "Allow doors and gates from Claude" is off');
  const u = user(info);
  if (!u || u.role !== 'admin') return deny('Only an admin may use the gates.', 'Connected user is not an admin');
  const gates = deps.gates();
  const gate = gates.find((g) => g.id === asked) ?? gates.find((g) => g.name.trim().toLowerCase() === asked.toLowerCase());
  if (!gate) return deny(`No gate or garage called "${asked}". Use an id or name from home_status.entrances.`, 'Unknown gate');
  let res: { ok?: boolean; error?: string };
  try {
    res = await deps.gateCommand(gate.id, `${u.name || u.email} via Claude connector (${info.clientName})`);
  } catch (e) {
    logWrite(info, false, 'security', `${gate.name}: command failed (connector)`, (e as Error).message, { tool: 'gate', gate: gate.id });
    return refuse(`The gate did not respond: ${(e as Error).message}`);
  }
  // soloRequest logs every impulse it sends; its other refusals (cooldown, busy) send nothing.
  if (res.error) return refuse(res.error);
  return { ok: true, message: `${gate.name}: command sent.`, data: { gate: { id: gate.id, name: gate.name } } };
}
