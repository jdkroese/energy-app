// Runs in the pinned renderer's private scope, after the data adapter.
// Hand navigation: a plain drag moves through the house instead of turning it.
// In the cutaway the ground follows the hand. Inside a room, dragging up or down
// walks and dragging sideways turns, through the renderer's own collision and
// stair checks. Right-drag, middle-drag or Shift+drag rotate or look around. On
// touch, two fingers pinch to zoom, twist to rotate and slide to tilt.
{
  // Keep the pivot over the plot so the house can never be dragged out of view.
  const plot = [-25, 25, -19, 28];
  const stride = () => 7 / Math.max(cv.clientHeight, 320);
  let glide = null;
  let hinted = false;

  // Intersect the ray under a canvas point with the pivot's horizontal plane.
  function ground(x, y) {
    const { eye, dir } = pose();
    const f = cv.clientHeight / (2 * Math.tan(fov * Math.PI / 360));
    const flat = Math.hypot(dir[0], dir[2]) || 1;
    const right = [-dir[2] / flat, 0, dir[0] / flat];
    const up = [right[1] * dir[2] - right[2] * dir[1], right[2] * dir[0] - right[0] * dir[2],
      right[0] * dir[1] - right[1] * dir[0]];
    const u = (x - cv.clientWidth / 2) / f, v = (cv.clientHeight / 2 - y) / f;
    const ray = [0, 1, 2].map(i => dir[i] + right[i] * u + up[i] * v);
    const t = Math.min(Math.max(eye[1] - pivot[1], 0) / Math.max(-ray[1], .05), distance * 4);
    return [eye[0] + ray[0] * t, eye[2] + ray[2] * t];
  }
  function shift(dx, dz) {
    const x = clamp(pivot[0] + dx, plot[0], plot[1]);
    const z = clamp(pivot[2] + dz, plot[2], plot[3]);
    const done = [x - pivot[0], z - pivot[2]];
    pivot = [x, pivot[1], z];
    return done;
  }
  // Move the camera so the ground point under the previous position stays under the hand.
  function slide(from, to) {
    const a = ground(...from), b = ground(...to);
    let dx = a[0] - b[0], dz = a[1] - b[1];
    const length = Math.hypot(dx, dz), limit = distance * .5;
    if (length > limit) {
      dx *= limit / length;
      dz *= limit / length;
    }
    return shift(dx, dz);
  }
  // Short sub-steps keep the wall test from skipping a partition. When the way
  // ahead is blocked, try each axis so the walker slides along the wall.
  function walkAhead(metres) {
    const steps = Math.ceil(Math.abs(metres) / .1);
    const fx = Math.sin(yaw) * metres / steps, fz = -Math.cos(yaw) * metres / steps;
    let walked = false;
    for (let i = 0; i < steps; i++) {
      const before = pos;
      move(fx, fz);
      if (pos === before) move(fx, 0);
      if (pos === before) move(0, fz);
      if (pos === before) break;
      walked = true;
    }
    return walked;
  }

  const cancel = cancelCamera;
  cancelCamera = (clearZoom = true) => {
    glide = null;
    cancel(clearZoom);
  };
  const run = runCamera;
  runCamera = now => {
    run(now);
    if (!glide || drag) return;
    if (reduced) return void (glide = null);
    const dt = clamp((now - glide.at) * .001, 0, .165);
    const tau = glide.walk ? .14 : .2, decay = Math.exp(-dt / tau), q = tau * (1 - decay);
    glide.at = now;
    let [a, b] = glide.v;
    if (glide.walk) {
      if (mode !== 'walk') return void (glide = null);
      // A wall ends the stride, but a turn that is still coasting carries on.
      if (a && !walkAhead(q * a)) a = 0;
      yaw += q * b;
    } else {
      if (mode !== 'orbit') return void (glide = null);
      const [x, z] = shift(q * a, q * b);
      if (!x && !z) return void (glide = null);
    }
    glide.v = [a * decay, b * decay];
    if (Math.hypot(...glide.v) < glide.stop) glide = null;
    moved = now;
    dirty = true;
  };

  function measure() {
    const [a, b] = [...pressed.values()];
    return {
      gap: Math.hypot(b[0] - a[0], b[1] - a[1]),
      angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
      middle: (a[1] + b[1]) / 2,
    };
  }
  // Pinch zooms and a twist rotates, together. A parallel vertical slide tilts,
  // but only when it starts before any pinch or twist, so the two never fight.
  function twoFingers() {
    const was = drag.pair, now = measure();
    const scale = Math.log(now.gap / was.gap);
    const twist = Math.atan2(Math.sin(now.angle - was.angle), Math.cos(now.angle - was.angle));
    const tilt = now.middle - was.middle;
    const p = drag.pair = { ...was, ...now };
    if (!Number.isFinite(scale)) return;
    p.scale += scale;
    p.twist += twist;
    p.tilt += tilt;
    if (!p.lock && Math.abs(p.tilt) > 14 && Math.abs(p.scale) < .08 && Math.abs(p.twist) < .1) p.lock = 'tilt';
    if (!p.lock && (Math.abs(p.scale) > .08 || Math.abs(p.twist) > .1)) p.lock = 'pinch';
    if (p.lock === 'tilt') pitch = rigLift(tilt * (mode === 'walk' ? -.004 : .004));
    else {
      zoom(scale, true);
      if (p.turning || Math.abs(p.twist) > .17) {
        p.turning = true;
        yaw -= twist;
      }
    }
    moved = performance.now();
    dirty = true;
  }

  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.onpointerdown = e => {
    if (e.button > 2) return;
    cancelCamera();
    journey = null;
    cv.setPointerCapture(e.pointerId);
    pressed.set(e.pointerId, [e.clientX, e.clientY]);
    if (!drag) {
      drag = { origin: [e.clientX, e.clientY], live: false, multi: false, at: performance.now(),
        vx: 0, vy: 0, turn: e.button > 0, turning: false, pair: null };
    }
    if (pressed.size > 1) {
      drag.live = drag.multi = true;
      drag.vx = drag.vy = 0;
      drag.pair = { ...measure(), lock: '', scale: 0, twist: 0, tilt: 0, turning: false };
    }
    cv.classList.add('held9');
  };
  cv.onpointermove = e => {
    if (!pressed.has(e.pointerId) || !drag) return;
    const last = pressed.get(e.pointerId), point = [e.clientX, e.clientY];
    // Small movement is still a click: hold the anchor until the hand clearly moves.
    if (!drag.live && Math.hypot(point[0] - drag.origin[0], point[1] - drag.origin[1]) < 4) return;
    drag.live = true;
    pressed.set(e.pointerId, point);
    if (pressed.size > 1) {
      if (drag.pair) twoFingers();
      return;
    }
    const d = [point[0] - last[0], point[1] - last[1]];
    const now = performance.now(), dt = clamp((now - drag.at) * .001, .008, .105), k = 1 - Math.exp(-dt / .031);
    const turning = drag.turn || e.shiftKey;
    if (turning !== drag.turning) {
      drag.turning = turning;
      drag.vx = drag.vy = 0;
    }
    let vx, vy;
    if (turning) {
      vx = d[0] * (mode === 'walk' ? .004 : -.005);
      vy = d[1] * (mode === 'walk' ? -.004 : .004);
      yaw += vx;
      pitch = rigLift(vy);
    } else if (mode === 'walk') {
      vx = -d[1] * stride();
      vy = d[0] * .004;
      yaw += vy;
      walkAhead(vx);
    } else {
      const box = cv.getBoundingClientRect();
      [vx, vy] = slide([last[0] - box.left, last[1] - box.top], [point[0] - box.left, point[1] - box.top]);
    }
    drag.at = now;
    drag.vx += k * (vx / dt - drag.vx);
    drag.vy += k * (vy / dt - drag.vy);
    moved = now;
    dirty = true;
  };
  cv.onpointerup = e => {
    if (!pressed.has(e.pointerId)) return;
    const click = drag && !drag.live && pressed.size === 1;
    pressed.delete(e.pointerId);
    if (drag && pressed.size === 1) {
      // The remaining finger carries on from where it is, without a jump or fling.
      drag.pair = null;
      drag.vx = drag.vy = 0;
      drag.at = performance.now();
    }
    if (!pressed.size) {
      const now = performance.now();
      if (drag?.live && !reduced && now - drag.at < 88) {
        const { vx, vy } = drag;
        if (drag.turning) {
          if (Math.hypot(vx, vy) > .115) rig.velocity = [clamp(vx, -1.6, 1.6), clamp(vy, -.96, .96)];
        } else if (mode === 'walk') {
          if (Math.abs(vx) > .3 || Math.abs(vy) > .115) {
            glide = { walk: true, v: [clamp(vx, -4, 4), clamp(vy, -1.6, 1.6)], at: now, stop: .04 };
          }
        } else if (Math.hypot(vx, vy) > distance * .12) {
          const top = distance * 2.4, speed = Math.hypot(vx, vy), k = Math.min(1, top / speed);
          glide = { walk: false, v: [vx * k, vy * k], at: now, stop: distance * .015 };
        }
      }
      drag = null;
      cv.classList.remove('held9');
    }
    if (click) {
      const box = cv.getBoundingClientRect();
      pick(e.clientX - box.left, e.clientY - box.top);
    }
  };
  cv.onpointercancel = () => {
    pressed.clear();
    drag = null;
    glide = null;
    rig.velocity = null;
    cv.classList.remove('held9');
  };

  cv.setAttribute('aria-label', '3D model of the house. Drag to move, Shift and drag to rotate, ' +
    'scroll to zoom, or use Rooms to explore by keyboard.');
  // Walking by drag is new inside a room. Say how once per visit.
  const chrome = chromeUI;
  chromeUI = () => {
    chrome();
    if (!insideView || hinted) return;
    hinted = true;
    toast(matchMedia('(pointer: coarse)').matches
      ? 'Drag to walk and turn. Slide two fingers to look up or down.'
      : 'Drag to walk and turn. Shift and drag to look around.');
  };
}
