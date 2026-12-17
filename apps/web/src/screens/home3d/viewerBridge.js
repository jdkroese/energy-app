// Runs in the pinned renderer's private scope, with no network or same-origin access.
// Keep the original camera, geometry, animation and baked lighting engine. Replace
// the demo's data, panels and action dispatch before its first render.
{
  const key = value => String(value).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
  const aliases = new Map();
  for (const id of names) {
    for (const word of [id, byName(id), byName(id).replace(/[\u2019']s\s.*/, '')]) {
      aliases.set(key(word), id);
    }
  }
  const fixtureKey = text => key(text.toLowerCase().replace(/\b(?:lights?|lamps?)\b/g, ''));
  const slots = lightSeed.map(([id, name]) => ({
    id, label: name, keys: [name, id + ' ' + name, byName(id) + ' ' + name].map(fixtureKey),
  }));
  const point = fixturePoint;
  const located = new Set();
  fixturePoint = i => located.has(i) ? point(i) : null;
  let interactive = false;
  let systems = [];
  let targets = [];
  let waiting = true;
  let lightsReady = false;
  let climateReady = false;
  const safe = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const unmatched = 'unplaced';


  function applyReadings(data) {
    interactive = data.admin === true;
    systems = data.systems || [];
    waiting = data.loading;
    lightsReady = Array.isArray(data.lights);
    climateReady = Array.isArray(data.climate);
    // The first slots correspond to fixed light-volume textures. Reserve name
    // matches first. A single residual pairing is unique within its room.
    located.clear();
    const readings = (data.lights || []).map(light => ({
      ...light, id: aliases.get(key(light.room)) || unmatched,
    }));
    const arranged = slots.map(() => null);
    const spare = [];
    // Never let a change in power or response order move a fixture pin.
    for (const light of [...readings].sort((a, b) => a.name.localeCompare(b.name))) {
      const fixture = fixtureKey(light.name);
      const indices = slots.flatMap((slot, n) => slot.id === light.id && slot.keys.includes(fixture) ? [n] : []);
      if (indices.length !== 1 || arranged[indices[0]]) spare.push(light);
      else {
        arranged[indices[0]] = light;
        located.add(indices[0]);
      }
    }
    for (const light of spare) {
      const free = slots.flatMap((slot, n) => !arranged[n] && slot.id === light.id ? [n] : []);
      if (!free.length) arranged.push(light);
      else {
        arranged[free[0]] = light;
        if (free.length === 1 && spare.filter(l => l.id === light.id).length === 1) located.add(free[0]);
      }
    }
    targets = arranged.map(light => light?.token);
    lightSeed.length = 0;
    S.lights = arranged.map(light => {
      const value = light?.on ? Math.max(1, Math.round(light.brightness ?? 100)) : 0;
      const kind = light?.on == null ? 'offline' : light.brightness == null ? 'switch' : 'dim';
      lightSeed.push([light?.id || '', safe(light?.name || 'Light'), value, kind]);
      return value;
    });
    climateSeed.length = 0;
    // The mesh references every original AC index, even with no readings.
    // Temperature measurements alone do not tell us the operating mode.
    for (const unit of S.hvac) unit.on = false;
    for (const id of names) {
      const readings = (data.climate || []).filter(r => aliases.get(key(r.room)) === id);
      if (!readings.length) continue;
      const mean = readings.reduce((total, r) => total + r.temp, 0) / readings.length;
      climateSeed.push([id, 'Temperature', mean]);
      if (S.hvac.length < climateSeed.length) S.hvac.push({ on: false });
    }
  }

  // Keep the model navigation-only. Scene artwork stays visible and inert.
  topModes.splice(3);
  updateScenes9 = () => {
    $('save9').textContent = 'Preview';
    for (const card of all('.scene9')) {
      card.disabled = true;
      card.removeAttribute('aria-pressed');
      card.removeAttribute('data-do');
      card.title = 'Scene preview only';
    }
  };
  const dispatch = action;
  const allowed = new Set([
    'home9', 'onlist', 'prefs', 'pins', 'map9', 'tour', 'spin9', 'sun9', 'level',
    'room', 'tab', 'close', 'overview', 'reset', 'zoom', 'full', 'interior',
    'reduce9', 'journey', 'angle', 'sliding', 'fixtures9',
  ]);
  action = value => {
    const [cmd, target, section, token] = value.split(':');
    function open(room, section, token) {
      if (interactive) parent.postMessage({ type: 'home3d:open', room, section, token }, '*');
    }
    if (cmd === 'controls') return open(target, section, token);
    if (cmd === 'page' && target === 'rooms') return dispatch('page:rooms');
    if (cmd === 'roomLight') return interactive ? open(target, 'light') : dispatch('room:' + target);
    if (cmd === 'light') {
      if (targets[target]) open(lightSeed[target][0], 'light', targets[target]);
      return;
    }
    if (allowed.has(cmd)) return dispatch(value);
  };

  const chrome = chromeUI;
  chromeUI = () => {
    chrome();
    const state = q('.preview9');
    state.textContent = interactive ? 'Controls' : 'Read only';
    const count = $('numOn');
    if (!lightsReady) {
      count.parentElement.title = 'Lighting data is unavailable';
      count.textContent = '—';
      const text = count.nextElementSibling;
      text.textContent = waiting ? 'Connecting' : 'Unavailable';
      count.parentElement.setAttribute('aria-label', 'Lighting ' + text.textContent.toLowerCase());
    }
    q('#cameraOptions [data-do="theme"]')?.remove();
    const empty = q('.emptyView');
    if (empty && viewLayer === 'temp') {
      empty.textContent = climateReady ? 'No temperature readings on this floor' : 'Climate unavailable';
    }
    if (empty && viewLayer === 'light' && !lightsReady) empty.textContent = 'Lighting unavailable';
  };
  const pins = makePins;
  makePins = () => {
    pins();
    for (const button of all('#pins [data-do^="roomLight:"]')) {
      const id = button.dataset.do.split(':')[1];
      button.title = byName(id) + ' · ' + lightPhrase(id);
      button.setAttribute('aria-label', button.title);
      button.removeAttribute('aria-pressed');
    }
    for (const el of all('#pins [data-do^="light:"]')) {
      const i = Number(el.dataset.do.split(':')[1]);
      el.disabled = !interactive || !targets[i];
      el.title = el.disabled ? 'Read only' : 'Adjust light';
      el.setAttribute('aria-label', el.title + ' · ' + el.textContent);
    }
    for (const el of all('#pins .pinLight[data-do^="level:"]')) {
      const levelId = Number(el.dataset.do.split(':')[1]);
      if (!names.some(id => R[id][1] === levelId && available(id).length)) el.remove();
    }
  };

  function summary(id, includeClimate = true) {
    const [on, known, offline] = roomCounts(id);
    const parts = [];
    if (includeClimate && current(id)) parts.push(current(id) + 'C');
    if (known) parts.push(on + ' of ' + known + ' on');
    if (offline) parts.push(offline + ' offline');
    if (!parts.length) return !lightsReady ? (waiting ? 'Connecting' : 'Lighting unavailable') : 'No linked lights';
    return parts.join(' · ');
  }
  function deviceRow(id, token, section, name, status, active) {
    const reading = '<strong class="reading3d' + (active ? ' on3d' : '') + '">' + status + '</strong>';
    if (!interactive || !token) return line(name, reading, 'separate');
    return btn('controls:' + id + ':' + section + ':' + token,
      '<span>' + name + '</span>' + reading + '<span aria-hidden="true">›</span>', 'adjust3d');
  }
  function climateRows(id) {
    return systems.filter(u => u.room === id).map(u => {
      const mode = u.type === 'heating' && u.demand ? 'Heating' : safe(u.mode || 'On');
      const status = !u.online ? 'Offline' : !u.power ? 'Off' :
        mode + (u.target == null ? '' : ' · ' + Number(u.target) + '°');
      return deviceRow(id, u.token, 'climate', safe(u.name), status, u.online && u.power);
    }).join('');
  }
  function devices(id, onlyOn = false) {
    return match(lightSeed, id).filter(i => !onlyOn || S.lights[i]).map(i => {
      const [, name, value, kind] = lightSeed[i];
      const status = kind === 'offline' ? 'Offline' : !value ? 'Off' : kind === 'switch' ? 'On' : value + '%';
      return deviceRow(id, targets[i], 'light', name, status, !!value);
    }).join('');
  }
  roomIndex9 = () => {
    const onOnly = tab === 'on';
    const filter = id => onOnly ? onCount(id) : tab === 'lit' ? match(lightSeed, id).length : true;
    let out = tabs([['all','All rooms'], ['on','Lights on'], ['lit','Lighting']]);
    if (tab === 'all') {
      out += '<div class="find9">' + ic('search', 17) +
        '<input type="search" id="search9" placeholder="Find a room" aria-label="Find a room"></div>';
    }
    if (!lightsReady) out += note(waiting ? 'Connecting to lights…' : 'Lighting data is unavailable.');
    else if (onOnly && !onCount()) out += note('No lights are reporting on.');
    else if (tab === 'lit' && !lightSeed.some(([id]) => id)) out += note('No linked lights.');
    const extras = devices(unmatched, onOnly) + (tab === 'all' ? climateRows(unmatched) : '');
    if (extras) out += head('Other devices') + block(extras);
    for (const floor of new Set(names.map(id => R[id][1]))) {
      const group = names.filter(id => R[id][1] === floor && filter(id));
      // The WC is a viewing destination only. Keep it out of the device catalogue.
      if (floor === 1 && R.guestwc && tab === 'all') group.push('guestwc');
      if (!group.length) continue;
      out += '<section class="idxGroup9">' + head(floorWord(floor)) + group.map(id =>
        '<div class="idxRow9" data-name="' + safe(byName(id).toLowerCase()) + '">' +
        btn('room:' + id, ic(R[id][4], 17) + '<span>' + byName(id) + muted(summary(id)) + '</span>', 'idxTitle9') +
        (interactive && (match(lightSeed, id).length || systems.some(u => u.room === id))
          ? btn('controls:' + id + ':all', ic('more', 18), 'simple', 'Controls for ' + safe(byName(id)))
          : btn('room:' + id, ic(onCount(id) ? 'bulb' : 'more', 18), 'simple', 'Open ' + safe(byName(id)))) +
        '</div>').join('') + '</section>';
    }
    return ['Rooms', lightsReady ? onCount() + ' lights on' : '3D Home', out + '<div hidden id="noRooms">No matching rooms</div>'];
  };
  roomDetail = id => {
    const [, floor, , view] = R[id];
    let out = '<div class="roomNav9">' + btn('interior', ic(insideView ? 'layers' : 'view', 17) +
      (insideView ? 'Back to cutaway' : 'Look inside'), 'pwr-btn pwr-btn--secondary wide') + '</div>';
    if (insideView && viewOptions[id]) {
      out += '<div class="vchoose angles9">' + viewOptions[id].map(([i, label]) =>
        btn('angle:' + i, label, (perspective ?? view) === i ? 'primary' : 'soft')).join('') + '</div>';
    }
    const climate = climateRows(id);
    if (interactive && (climate || match(lightSeed, id).length)) {
      out += btn('controls:' + id + ':all', 'Room controls', 'pwr-btn pwr-btn--primary wide control3d');
    }
    out += head('Lighting') + block(line(ic('bulb', 18), summary(id, false)) + devices(id));
    if (!insideView && available(id).some(i => located.has(i))) {
      out += btn('fixtures9', ic('target', 16) +
        (viewLayer === 'light' && pinsOn ? 'Hide fixture labels' : 'Show fixtures in 3D'), 'soft wide fixturesBtn9');
    }
    if (climate || current(id)) out += head('Climate') +
      block((current(id) ? line('Room temperature', current(id) + 'C') : '') + climate);
    else if (!climateReady && !waiting) out += note('Climate unavailable');
    // Derive cameras, virtual walkthroughs and transitions from this export.
    // Exclude the standalone app's device pages and mock status text.
    const links = document.createElement('template');
    links.innerHTML = linksFor(id);
    for (const el of links.content.children) {
      const controls = el.matches('[data-do]') ? [el] : [...el.querySelectorAll('[data-do]')];
      if (controls.length && controls.every(button =>
        ['level', 'angle', 'journey', 'sliding'].includes(button.dataset.do.split(':')[0]))) {
        out += el.outerHTML;
      } else if (el.matches('.over') && el.nextElementSibling?.querySelector('[data-do^="sliding:"]')) {
        out += el.outerHTML;
      }
    }
    return [byName(id), floorWord(floor), out];
  };
  prefs9 = () => ['Model settings', '3D Home',
    block(line('Room labels', toggle('pins', pinsOn, 'Room labels')) +
      line('Reduce motion', toggle('reduce9', reduced, 'Reduce motion'), 'separate')) +
    head('Explore') + note('Drag to rotate, pinch or scroll to zoom, and select a room to look inside. Press Esc to step back.') +
    head(interactive ? 'Room controls' : 'Read only') + note('Amber markers count lights reporting on. Offline lights are excluded. Fixture locations and illumination are approximate. Temperatures average online sensors in each room. Scenes are previews.')];
  panel = () => page === 'room' ? roomDetail(room) : page === 'prefs' ? prefs9() : roomIndex9();

  applyReadings({ loading: true });
  let previous = '';
  window.addEventListener('message', event => {
    if (event.source !== parent) return;
    if (event.data?.type === 'home3d:init') {
      const rooms = names.map(id => ({
        id, name: byName(id), lights: slots.filter(slot => slot.id === id).map(slot => slot.label),
      }));
      parent.postMessage({ type: 'home3d:catalog', rooms }, '*');
      return;
    }
    if (event.data?.type !== 'home3d:state') return;
    const { data, theme } = event.data;
    const next = JSON.stringify([data, theme]);
    if (previous === next) return;
    previous = next;
    lightMode = theme === 'light';
    document.documentElement.dataset.theme = lightMode ? 'light' : 'dark';
    const search = $('search9');
    const focused = search && search === document.activeElement;
    applyReadings(data);
    refresh(true);
    if (search && $('search9')) {
      $('search9').value = search.value;
      $('search9').dispatchEvent(new Event('input', { bubbles: true }));
      if (focused) $('search9').focus({ preventScroll: true });
    }
    dirty = true;
  });
}
