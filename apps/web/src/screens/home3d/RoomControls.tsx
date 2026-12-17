import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/ui/Icon';
import type { ClimateGuardrails, LightHsv } from '../../lib/types';
import { canGroupLights, modesFor, OTHER, temperatureBounds, type Unit, type RoomSpec } from './controlRules';
import type { useCommands } from './useCommands';
import './roomControls.css';

export type Selection = { room: string; section: 'light' | 'climate' | 'all'; token?: string };
type Commands = ReturnType<typeof useCommands>;
type Limits = ClimateGuardrails | null;
type Props = {
  selection: Selection; rooms: RoomSpec[]; units: Unit[]; limits: Limits; commands: Commands;
  partial: boolean; lighting: boolean; climate: boolean; close: () => void; refresh: () => void;
};

function Slider({ label, value, max = 100, min = 0, onChange, tone = '' }: {
  label: string; value: number; max?: number; min?: number; onChange: (value: number) => void; tone?: string;
}) {
  return <label className="h3-slider">{label}<output>{value}{max === 360 ? '°' : '%'}</output>
    <input type="range" className={tone} aria-label={label} min={min} max={max} value={value}
      onChange={e => onChange(e.currentTarget.valueAsNumber)} />
  </label>;
}

function LightControls({ unit, commands }: { unit: Extract<Unit, { kind: 'light' }>; commands: Commands }) {
  const d = unit.device;
  const { pending, send } = commands;
  const [colourTab, setColourTab] = useState(false);
  const colour = pending(unit, 'color') as LightHsv | undefined;
  const temp = pending(unit, 'colorTemp') as number | undefined;
  const level = pending(unit, 'brightness') as number | undefined;
  const hsv = colour ?? d.color ?? { h: 30, s: 80, v: d.brightnessPct ?? 80 };
  const white = d.dimmable || d.tunable;
  const useColour = d.colorable && (!white || !!colour || (temp == null && level == null && (d.workMode === 'colour' || (d.workMode == null && colourTab))));
  const adjust = (patch: Partial<LightHsv>) => send(unit, 'color', { ...hsv, ...patch }, 180);
  return <>
    {d.colorable && white && <div className="h3-pills">
      <button aria-pressed={!useColour} onClick={() => {
        if (!useColour) return;
        setColourTab(false);
        if (d.tunable) send(unit, 'colorTemp', d.colorTempPct ?? 50);
        else send(unit, 'brightness', d.brightnessPct || 80);
      }}>White</button>
      <button aria-pressed={useColour} onClick={() => { if (!useColour) { setColourTab(true); send(unit, 'color', hsv); } }}>Colour</button>
    </div>}
    {useColour ? <>
      <Slider label="Brightness" min={1} value={hsv.v} onChange={v => adjust({ v })} />
      <Slider label="Hue" max={360} tone="h3-hue" value={hsv.h} onChange={h => adjust({ h })} />
      <Slider label="Saturation" value={hsv.s} onChange={s => adjust({ s })} />
    </> : <>
      {d.dimmable && <Slider label="Brightness" min={1} value={level ?? d.brightnessPct ?? 100}
        onChange={v => send(unit, 'brightness', v, 180)} />}
      {d.tunable && <Slider label="Warm to cool" tone="h3-white" value={temp ?? d.colorTempPct ?? 50}
        onChange={v => send(unit, 'colorTemp', v, 180)} />}
    </>}
  </>;
}

const airOptions = [
  ['fan', 'Fan speed'], ['vaneUpDown', 'Up / down'], ['vaneLeftRight', 'Left / right'],
] as const;

function ClimateControls({ unit, commands, limits }: {
  unit: Extract<Unit, { kind: 'climate' }>; commands: Commands; limits: Limits;
}) {
  const d = unit.device;
  const { pending, send } = commands;
  const [lo, hi] = temperatureBounds(d, limits);
  const target = (pending(unit, 'setpoint') as number | undefined) ?? d.setpointC;
  const mode = pending(unit, 'mode') ?? d.mode;
  const set = (value: number) => send(unit, 'setpoint', Math.max(lo, Math.min(hi, Math.round(value * 2) / 2)), 500);
  return <>
    <div className="h3-target">
      <span>Target<small>{lo <= hi ? lo + '–' + hi + '°C' : 'Check limits'}</small></span>
      {lo <= hi && (target != null ? <div>
        <button aria-label="Lower target" disabled={target <= lo} onClick={() => set(target - .5)}><Icon name="minus" size={18} /></button>
        <strong>{target.toFixed(1)}°</strong>
        <button aria-label="Raise target" disabled={target >= hi} onClick={() => set(target + .5)}><Icon name="plus" size={18} /></button>
      </div> : <select aria-label="Set target" value="" onChange={e => set(Number(e.target.value))}>
        <option value="" disabled>Choose target</option>
        {Array.from({ length: 1 + 2 * (hi - lo) }, (_, i) => <option key={i} value={lo + i / 2}>{lo + i / 2}°C</option>)}
      </select>)}
    </div>
    <div className="h3-pills" role="group" aria-label="Mode">
      {modesFor(d).map(m => <button key={m} aria-pressed={mode === m}
        onClick={() => { if (mode !== m) send(unit, 'mode', m); }}>{m}</button>)}
    </div>
    {d.type === 'cooling' && <div className="h3-air">
      {airOptions.map(([lever, label]) => {
        const fan = lever === 'fan';
        const value = (pending(unit, lever) as number | undefined) ?? (fan ? d.fanLevel : d[lever]);
        return <label key={lever}>{label}
          <select value={value ?? ''} onChange={e => send(unit, lever, Number(e.target.value), fan ? 400 : 300)}>
            <option value="" disabled>—</option>
            <option value="0">Auto</option>
            {[1, 2, 3, 4, 5].map(i => <option key={i} value={i}>{i}</option>)}
            {!fan && <option value="10">Swing</option>}
          </select>
        </label>;
      })}
    </div>}
    {d.lowBattery && <small>Thermostat battery low</small>}
  </>;
}

function DeviceCard({ unit, commands, limits, selected }: {
  unit: Unit; commands: Commands; limits: Limits; selected: boolean;
}) {
  const { device: d } = unit;
  const on = (commands.pending(unit, 'power') as boolean | undefined) ?? d.power;
  const status = commands.status(unit);
  const light = unit.kind === 'light';
  const floor = !light && unit.device.type === 'heating';
  const description = [light ? 'Light' : floor ? 'Floor heating' : 'Air conditioning'];
  if (!d.online) description.push('Offline');
  else if (!light) {
    const { currentTempC, humidity, floorDemand, manualOverrideUntil } = unit.device;
    if (currentTempC != null) description.push(currentTempC.toFixed(1) + '°C');
    if (humidity != null) description.push(humidity + '% RH');
    if (floor && floorDemand) description.push('Demand');
    if (manualOverrideUntil && manualOverrideUntil > Date.now()) description.push('Manual hold');
  }
  return <section className="h3-card" aria-label={d.name} data-selected={selected}>
    <div className="h3-row">
      <span className="h3-symbol" data-on={d.online && on} data-light={light}>
        <Icon name={light ? 'lightbulb' : floor ? 'flame' : 'wind'} size={20} />
      </span>
      <div className="h3-name"><strong>{d.name}</strong><small>{description.join(' · ')}</small>
        {unit.inferred && unit.room !== OTHER && <small>Matched by name</small>}
      </div>
      <button className="h3-switch" role="switch" aria-label={d.name + ' power'}
        aria-checked={!!on && d.online} disabled={!d.online} onClick={() => commands.send(unit, 'power', !on)} />
    </div>
    {d.online && (light ? on && <LightControls unit={unit} commands={commands} />
      : <ClimateControls unit={unit} commands={commands} limits={limits} />)}
    {status && <small className="h3-feedback" role={status.error ? 'alert' : 'status'}>{status.text}</small>}
  </section>;
}

function RoomPower({ lights, commands }: { lights: Unit[]; commands: Commands }) {
  const [review, setReview] = useState<boolean | null>(null);
  const inferred = lights.filter(u => u.inferred);
  const change = (on: boolean) => inferred.length ? setReview(on) : commands.roomPower(lights, on);
  const on = lights.filter(u => commands.pending(u, 'power') ?? u.device.power).length;
  return <div className="h3-group">
    {review == null ? <>
      <span>{on} of {lights.length} lights on</span>
      <button onClick={() => change(false)}>All off</button>
      <button onClick={() => change(true)}>All on</button>
    </> : <>
      <span>Turn {review ? 'on' : 'off'} {lights.length} lights including {inferred.map(u => u.device.name).join(', ')}?</span>
      <button onClick={() => setReview(null)}>Cancel</button>
      <button onClick={() => { commands.roomPower(lights, review); setReview(null); }}>Confirm</button>
    </>}
  </div>;
}

export function RoomControls({ selection, rooms, units, limits, commands, partial, lighting, climate, close, refresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState(selection.section);
  const here = units.filter(u => u.room === selection.room);
  const lights = here.filter(u => u.kind === 'light');
  const online = lights.filter(u => u.device.online);
  const missing = [!lighting && 'Lighting', !climate && 'Climate'].filter(Boolean).join(' and ');
  const tabs = [['all', 'All', here.length], ['light', 'Lights', lights.length],
    ['climate', 'Climate', here.length - lights.length]] as const;
  const visible = here.filter(u => section === 'all' || section === u.kind)
    .sort((a, b) => Number(b.token === selection.token) - Number(a.token === selection.token));
  const title = rooms.find(r => r.id === selection.room)?.name ?? 'Other devices';
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} className="h3-panel" aria-labelledby="h3-title"
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="h3-shell">
      <header className="h3-row">
        <div className="h3-name"><small>3D Home</small><h2 id="h3-title">{title}</h2></div>
        <button aria-label="Refresh devices" onClick={refresh}><Icon name="refresh-cw" size={17} /></button>
        <button aria-label="Close controls" onClick={close}><Icon name="x" size={19} /></button>
      </header>
      <div className="h3-pills">
        {tabs.map(([key, name, count]) => <button key={key} aria-pressed={section === key}
          onClick={() => setSection(key)}>{name} · {count}</button>)}
      </div>
      <div className="h3-content" key={section}>
        {(missing || partial) && <p role="status">{missing ? missing + ' unavailable' : 'Some devices are unavailable'}</p>}
        {selection.token && !here.some(u => u.token === selection.token) && <p role="alert">Selected device unavailable</p>}
        {section !== 'climate' && online.length > 1 && canGroupLights(online) &&
          <RoomPower lights={online} commands={commands} key={JSON.stringify(online.map(u => [u.token, u.inferred, u.device.roomId]))} />}
        {!visible.length && <p>No devices in this view</p>}
        {visible.map(unit => <DeviceCard key={unit.token} unit={unit} commands={commands}
          limits={limits} selected={unit.token === selection.token} />)}
      </div>
    </div>
  </dialog>;
}
