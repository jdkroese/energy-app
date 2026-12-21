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
  const climateByRoom = new Map();
  const unitsIn = id => climateByRoom.get(id) || [];
  let targets = [];
  let waiting = true;
  let lightsReady = false;
  let climateReady = false;
  const safe = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const unmatched = 'unplaced';


  function applyReadings(data) {
    interactive = data.admin === true;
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
    climateByRoom.clear();
    for (const unit of data.climate || []) {
      const id = aliases.get(key(unit.room)) || unmatched;
      if (!climateByRoom.has(id)) climateByRoom.set(id, []);
      climateByRoom.get(id).push(unit);
    }
    climateSeed.length = 0;
    // The mesh references every original AC index, even with no readings.
    // Temperature measurements alone do not tell us the operating mode.
    for (const unit of S.hvac) unit.on = false;
    for (const id of names) {
      if (!climateByRoom.has(id)) continue;
      const readings = unitsIn(id).filter(u => Number.isFinite(u.temp));
      const mean = readings.length ? readings.reduce((total, r) => total + r.temp, 0) / readings.length : null;
      climateSeed.push([id, 'Temperature', mean]);
      if (S.hvac.length < climateSeed.length) S.hvac.push({ on: false });
    }
  }

  // The renderer uses seed membership to keep a focused room open when
  // switching layers. A linked device without a measurement still belongs.
  current = id => {
    const temp = climateSeed.find(row => row[0] === id)?.[2];
    return temp == null ? '' : temp.toFixed(1) + '°';
  };
  // The export's exterior tour only names two indoor rooms. Climate covers
  // the entire house there, and follows the selected floor in cutaway views.
  const tourRooms = layerRooms;
  layerRooms = () => viewLayer !== 'temp' ? tourRooms() :
    names.filter(id => climateByRoom.has(id) && (level === 3 || R[id][1] === level));

  function equipment(id) {
    const units = unitsIn(id);
    const ac = units.filter(u => u.type === 'cooling').length;
    const floor = units.length - ac;
    const label = (name, count) => count ? name + (count > 1 ? ' ×' + count : '') : '';
    return [label('AC', ac), label('Floor heat', floor)].filter(Boolean).join(' · ');
  }
  function temperature(id) {
    return current(id) || (unitsIn(id).some(u => u.online) ? '—' : 'Offline');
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
    if (cmd === 'page' && target === 'rooms') {
      if (viewLayer === 'temp' && page !== 'rooms') return dispatch('page:rooms:climate');
      return dispatch('page:rooms');
    }
    if (cmd === 'tab' && target === 'climate') {
      viewLayer = 'temp';
      pinsOn = true;
    }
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
      empty.textContent = !climateReady ? (waiting ? 'Connecting to climate…' : 'Climate unavailable')
        : level === 3 ? 'No linked climate devices' : 'No climate devices on this floor';
    }
    if (empty && viewLayer === 'light' && !lightsReady) empty.textContent = 'Lighting unavailable';
  };
  // The tour hides pins when its nearby offsets are exhausted. For a dense
  // climate view, sort anchors into columns and lead each label back to its
  // room. Keep off-camera rooms off the map when the user has zoomed in.
  const placeTourPins = positionPins;
  positionPins = () => {
    if (viewLayer !== 'temp' || !pinsOn || !pinList.length) return placeTourPins();
    const w = cv.clientWidth, h = cv.clientHeight;
    if (w > 500 || pinList.length < 5) {
      placeTourPins();
      if (!pinList.some(({ e }) => e.style.visibility === 'hidden')) return;
    }
    const visible = [];
    for (const { p, e, stem } of pinList) {
      const [x, y, z] = project(p);
      if (z <= 0 || x < 3 || x > w - 3 || y < 3 || y > h - 4) {
        e.style.visibility = 'hidden';
        continue;
      }
      const width = e.offsetWidth, height = e.offsetHeight - stem - 4;
      visible.push({ e, x, y, stem, width, height });
    }
    if (!visible.length) return;
    const margin = mobile() ? 58 : 75;
    const step = Math.max(...visible.map(v => v.height)) + 6;
    const capacity = Math.floor((h - 2 * margin) / step);
    if (capacity < 1) return placeTourPins();
    const columns = Math.max(2, Math.ceil(visible.length / capacity));
    if (columns * (Math.max(...visible.map(v => v.width)) + 6) > w) return placeTourPins();
    visible.sort((a, b) => a.x - b.x);
    for (let c = 0; c < columns; c++) {
      const edge = n => Math.round(n * visible.length / columns);
      const group = visible.slice(edge(c), edge(c + 1)).sort((a, b) => a.y - b.y);
      const top = (h - group.length * step) / 2;
      group.forEach(({ e, x, y, stem, width, height }, i) => {
        const dx = (c + .5) * w / columns - x;
        const dy = top + i * step + height + stem + 4 - y;
        const u = dx - clamp(dx, -width / 2 + 10, width / 2 - 10);
        const v = stem - dy + (dy > stem ? height : 0);
        e.style.visibility = 'visible';
        e.style.left = x + 'px';
        e.style.top = y + 'px';
        e.style.setProperty('--caption-x', dx + 'px');
        e.style.setProperty('--caption-y', dy + 'px');
        e.style.setProperty('--leader-r', Math.atan2(u, v) + 'rad');
        e.style.setProperty('--leader-k', String(Math.hypot(u, v) / stem));
      });
    }
  };
  const pins = makePins;
  makePins = () => {
    pins();
    if (viewLayer === 'temp') {
      for (const { id, e } of pinList) {
        const button = e.querySelector('.pinName');
        const stat = e.querySelector('.pinStat');
        if (!button || !stat) continue;
        const units = unitsIn(id);
        const value = temperature(id);
        const types = equipment(id);
        const name = button.querySelector('span');
        // The mobile basement plan uses station numbers for its tour.
        if (level === 0) name.textContent = byName(id);
        name.insertAdjacentHTML('beforeend', muted(types));
        stat.textContent = value;
        button.append(stat);
        button.classList.add('climate3d');
        button.title = [byName(id), types, value === '—' ? 'Temperature unavailable' : value].join(' · ');
        button.setAttribute('aria-label', button.title);
        const active = units.filter(u => u.online && u.power);
        const warm = active.some(u => u.type === 'heating' ? u.demand : u.mode === 'heat');
        const cool = active.some(u => u.type === 'cooling' && u.mode === 'cool');
        if (warm !== cool) e.style.setProperty('--pc', warm ? '#ffb96a' : '#71dfff');
      }
      // Reflow after adding equipment labels, including on narrow screens.
      positionPins();
      return;
    }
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
    if (includeClimate && climateByRoom.has(id)) parts.push(temperature(id), equipment(id));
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
    return unitsIn(id).map(u => {
      const mode = u.type === 'heating' && u.demand ? 'Heating' : safe(u.mode || 'On');
      const status = !u.online ? 'Offline' : !u.power ? 'Off' :
        mode + (u.target == null ? '' : ' · ' + Number(u.target) + '°');
      const type = u.type === 'heating' ? 'Floor heating' : 'AC';
      const measured = Number.isFinite(u.temp) ? ' · ' + u.temp.toFixed(1) + '°C' : '';
      return deviceRow(id, u.token, 'climate', safe(u.name) + muted(type + measured), status, u.online && u.power);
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
    const climateOnly = tab === 'climate';
    const filter = id => climateOnly ? climateByRoom.has(id) :
      onOnly ? onCount(id) : tab === 'lit' ? match(lightSeed, id).length : true;
    let out = tabs([['all','All rooms'], ['climate','Climate'], ['on','Lights on'], ['lit','Lighting']]);
    if (tab === 'all') {
      out += '<div class="find9">' + ic('search', 17) +
        '<input type="search" id="search9" placeholder="Find a room" aria-label="Find a room"></div>';
    }
    if (climateOnly) {
      if (!climateReady) out += note(waiting ? 'Connecting to climate…' : 'Climate unavailable.');
      else if (!climateByRoom.size) out += note('No linked climate devices.');
    } else if (!lightsReady) out += note(waiting ? 'Connecting to lights…' : 'Lighting data is unavailable.');
    else if (onOnly && !onCount()) out += note('No lights are reporting on.');
    else if (tab === 'lit' && !lightSeed.some(([id]) => id)) out += note('No linked lights.');
    const extras = (climateOnly ? '' : devices(unmatched, onOnly)) +
      (tab === 'all' || climateOnly ? climateRows(unmatched) : '');
    if (extras) out += head('Other devices') + block(extras);
    for (const floor of new Set(names.map(id => R[id][1]))) {
      const group = names.filter(id => R[id][1] === floor && filter(id));
      // The WC is a viewing destination only. Keep it out of the device catalogue.
      if (floor === 1 && R.guestwc && tab === 'all') group.push('guestwc');
      if (!group.length) continue;
      out += '<section class="idxGroup9">' + head(floorWord(floor)) + group.map(id =>
        '<div class="idxRow9" data-name="' + safe(byName(id).toLowerCase()) + '">' +
        btn('room:' + id, ic(R[id][4], 17) + '<span>' + byName(id) +
          muted(climateOnly ? temperature(id) + ' · ' + equipment(id) : summary(id)) + '</span>', 'idxTitle9') +
        (interactive && (match(lightSeed, id).length || climateByRoom.has(id))
          ? btn('controls:' + id + (climateOnly ? ':climate' : ':all'), ic('more', 18), 'simple', 'Controls for ' + safe(byName(id)))
          : btn('room:' + id, ic(onCount(id) ? 'bulb' : 'more', 18), 'simple', 'Open ' + safe(byName(id)))) +
        '</div>').join('') + '</section>';
    }
    const subtitle = climateOnly ? 'Climate' : lightsReady ? onCount() + ' lights on' : '3D Home';
    return ['Rooms', subtitle, out + '<div hidden id="noRooms">No matching rooms</div>'];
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
    const climatePanel = climate ? head('Climate') +
      block((current(id) ? line('Room temperature', current(id) + 'C') : '') + climate)
      : !climateReady && !waiting ? note('Climate unavailable') : '';
    if (viewLayer === 'temp') out += climatePanel;
    out += head('Lighting') + block(line(ic('bulb', 18), summary(id, false)) + devices(id));
    if (!insideView && available(id).some(i => located.has(i))) {
      out += btn('fixtures9', ic('target', 16) +
        (viewLayer === 'light' && pinsOn ? 'Hide fixture labels' : 'Show fixtures in 3D'), 'soft wide fixturesBtn9');
    }
    if (viewLayer !== 'temp') out += climatePanel;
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
    head('Explore') + note('Drag to move through the house. Inside a room, drag up or down to walk and sideways to turn. ' +
      'Shift and drag or right-drag to rotate and look around. On a phone, twist or slide two fingers. ' +
      'Pinch or scroll to zoom, and select a room to look inside. Press Esc to step back.') +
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
