// Settings → "iPhone widget" (docs/56): which light scene the connector switches, whether the
// front-door tool is enabled, and which LOQED lock is "the front door".

import * as store from '../store';
import type { LightScene } from '../store';
import * as loqed from '../connectors/loqed';
import type { LoqedLockConfig } from '../store';

/** The widget's scene: the chosen one if it still exists, else first favourite, else first scene. */
export function widgetScene(): LightScene | null {
  const s = store.get();
  const chosen = s.auth.oauth.widget.sceneId;
  return (
    s.lightScenes.find((x) => x.id === chosen) ??
    s.lightScenes.find((x) => x.favorite) ??
    s.lightScenes[0] ??
    null
  );
}

export function doorEnabled(): boolean {
  return store.get().auth.oauth.widget.doorEnabled;
}

/** The LOQED lock named like "Front door". Deliberately no fallback to "the first lock". */
export function frontDoorConfig(): LoqedLockConfig | null {
  return loqed.lockConfigs().find((c) => /front/i.test(c.name)) ?? null;
}
