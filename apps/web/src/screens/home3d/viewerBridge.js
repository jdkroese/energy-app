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
  const slots = lightSeed.map(([id, name]) => ({ id, name: key(name) }));
  const point = fixturePoint;
  const located = new Set();
  fixturePoint = i => located.has(i) ? point(i) : null;
  let waiting = true;
  let lightsReady = false;
  let climateReady = false;
  const safe = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const unmatched = 'unplaced';


  function applyReadings(data) {
    waiting = data.loading;
    lightsReady = Array.isArray(data.lights);
    climateReady = Array.isArray(data.climate);
    // The first slots correspond to fixed light-volume textures. Reserve exact
    // matches first. Others add approximate room glow but never a fixture pin.
    located.clear();
    const readings = (data.lights || []).map(light => ({
      ...light, id: aliases.get(key(light.room)) || unmatched,
    }));
    const arranged = slots.map(() => null);
    const spare = [];
    for (const light of readings) {
      const fixture = key(light.name);
      const i = slots.findIndex((slot, n) => !arranged[n] && slot.id === light.id &&
        (slot.name === fixture || key(light.room) + slot.name === fixture));
      if (i < 0) spare.push(light);
      else {
        arranged[i] = light;
        located.add(i);
      }
    }
    for (const light of spare.sort((a, b) => Number(!!b.on) - Number(!!a.on))) {
      const i = slots.findIndex((slot, n) => !arranged[n] && slot.id === light.id);
      if (i < 0) arranged.push(light);
      else arranged[i] = light;
    }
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

  // Existing artwork stays visible. There is deliberately no command path
  // for scenes, saving presets, switches, audio, heating or automations.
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
    const [cmd, target] = value.split(':');
    if (cmd === 'page' && target === 'rooms') return dispatch('page:rooms');
    if (cmd === 'roomLight') return dispatch('room:' + target);
    if (cmd === 'light') return;
    if (allowed.has(cmd)) return dispatch(value);
  };

  const chrome = chromeUI;
  chromeUI = () => {
    chrome();
    const state = q('.preview9');
    state.textContent = 'Read only';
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
      el.disabled = true;
      el.removeAttribute('title');
      el.removeAttribute('aria-label');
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
  function devices(id, onlyOn = false) {
    return match(lightSeed, id).filter(i => !onlyOn || S.lights[i]).map(i => {
      const [, name, value, kind] = lightSeed[i];
      const status = kind === 'offline' ? 'Offline' : !value ? 'Off' : kind === 'switch' ? 'On' : value + '%';
      return line(name, '<strong class="reading3d' + (value ? ' on3d' : '') + '">' + status + '</strong>', 'separate');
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
    for (const floor of new Set(names.map(id => R[id][1]))) {
      const group = names.filter(id => R[id][1] === floor && filter(id));
      if (!group.length) continue;
      out += '<section class="idxGroup9">' + head(floorWord(floor)) + group.map(id =>
        '<div class="idxRow9" data-name="' + safe(byName(id).toLowerCase()) + '">' +
        btn('room:' + id, ic(R[id][4], 17) + '<span>' + byName(id) + muted(summary(id)) + '</span>', 'idxTitle9') +
        btn('room:' + id, ic(onCount(id) ? 'bulb' : 'more', 18), 'simple' + (onCount(id) ? ' on3d' : ''), 'Open ' + byName(id)) +
        '</div>').join('') + '</section>';
    }
    if (tab !== 'all' && filter(unmatched)) {
      out += head('Other lights') + note('These lights have no matching room in the model.') +
        block(devices(unmatched, onOnly));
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
    out += head('Lighting') + block(line(ic('bulb', 18), summary(id, false)) + devices(id));
    if (!insideView && available(id).some(i => located.has(i))) {
      out += btn('fixtures9', ic('target', 16) +
        (viewLayer === 'light' && pinsOn ? 'Hide fixture labels' : 'Show fixtures in 3D'), 'soft wide fixturesBtn9');
    }
    if (current(id)) out += head('Climate') + block(line('Room temperature', current(id) + 'C'));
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
    head('Read only') + note('Amber markers count lights reporting on. Offline lights are excluded. Fixture locations and illumination are approximate. Temperatures average online sensors in each room. Scenes are previews.')];
  panel = () => page === 'room' ? roomDetail(room) : page === 'prefs' ? prefs9() : roomIndex9();

  applyReadings({ loading: true });
  let previous = '';
  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'home3d:state') return;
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
