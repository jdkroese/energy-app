// Runs alongside the renderer adapter. These are inspection views only.
{
  const storageView = spots.push(['Battery wall', [-5.47, -1.42, 8.15], [-2.82, -1.82, 8.51], 54, 3, 1]) - 1;
  viewOptions.plant = [[storageView, 'Batteries'], [R.plant[3], 'Tanks']];
  R.plant[3] = storageView;

  // A virtual focus target uses the existing back, reset and zoom controls.
  // Keep it out of the list of rooms used to match live devices.
  R.solarRoof = ['Solar roof', 3, [1.6, 4, -.05], 1, 'sun'];
  const plan = planFrame;
  planFrame = () => {
    plan();
    if (focusRoom === 'solarRoof' && !insideView) {
      const aspect = cv.clientWidth / Math.max(cv.clientHeight, 1);
      rigWrite([...R.solarRoof[2], 0, -1.43, Math.max(29.5, 27 / Math.max(.23, aspect)), 48]);
    }
  };

  const chrome = chromeUI;
  chromeUI = () => {
    chrome();
    if (!page && level === 3 && !insideView && viewLayer === 'overview') {
      $('context9').innerHTML = btn('room:solarRoof', ic('sun', 16) + 'Solar roof', 'glass9');
    }
  };

  const detail = roomDetail;
  roomDetail = id => {
    if (id === 'solarRoof') {
      return ['Solar roof', '40 panels',
        row('room:plant', 'battery', 'Utility room', '2 Tesla Powerwalls · 1 sonnen battery') + block(
          line('Pool roof', '24 panels') + line('Upper wing', '8 panels', 'separate') +
          line('Office', '8 panels', 'separate')
        )];
    }
    const panel = detail(id);
    if (id === 'plant') {
      panel[2] += head('Energy storage') + block(line('Tesla Powerwall 3', '2 units') +
        line('sonnen', '1 unit', 'separate')) + row('room:solarRoof', 'sun', 'Solar roof', '40 panels');
    }
    return panel;
  };
}
