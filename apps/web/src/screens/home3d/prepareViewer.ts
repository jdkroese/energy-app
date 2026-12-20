/// <reference types="vite/client" />
import bridge from './viewerBridge.js?raw';
import equipment from './viewerEquipment.js?raw';
import views from './viewerEquipmentViews.js?raw';
import navigation from './viewerNavigation.js?raw';
import styles from './viewer.css?raw';
import suite from './mainSuite.js?raw';
import { updateMainSuite } from './suiteLayout';
import cabinet from './slidingWardrobe.js?raw';
import bathroom from './boBathroom.js?raw';
import tableTennis from './tableTennis.js?raw';
import { updateUpperFloor } from './upperFloor';
import livingRoom from './livingRoom.js?raw';
import { updateLivingRoom } from './livingLayout';
import { updateBasementStairs } from './stairLayout';
import lounge from './officeLounge.js?raw';
import { updateOffice } from './officeLayout';
import breakfast from './breakfastRoom.js?raw';
import { updateBreakfastRoom } from './breakfastLayout';

// Only the approved export can run in the frame. The API checks the same
// digest before saving and serving. Never accept arbitrary HTML or a URL.
const digest = 'b7a083dd66841c7b7ad992b5bdbc403935706b73fd08addc9b02f7481f8d17a8';
// The generic wall cabinet is the insertion point in this exact export.
const utilityCabinet = 'box(B(-14.807,4.82),Y+.33,.401,1.436,.891,white,9);';
const terracePots = 'for(let p of [P(923,641),P(966,713)]){pot(p,3.1,.236,.52,0xa56845);spike(p,3.628,.645,0x688147)}';
const policy = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data:', 'font-src data:', "base-uri 'none'", "form-action 'none'",
].join('; ');

export async function prepareViewer(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== digest) {
    throw new Error('Choose the original, unmodified 3D Home export.');
  }
  // The pinned, offline renderer uses an IIFE. Install its data adapter
  // inside that scope before the first frame so sample states never render.
  const model = new TextDecoder().decode(bytes);
  const upper = updateUpperFloor(model, cabinet, bathroom);
  const living = updateLivingRoom(updateMainSuite(upper, suite), livingRoom);
  const office = updateOffice(updateBasementStairs(living), lounge);
  const source = updateBreakfastRoom(office, breakfast);
  const start = source.lastIndexOf('\nstart();');
  if (start < 0 || !source.includes(utilityCabinet) || !source.includes(terracePots)) {
    throw new Error('The model could not start.');
  }
  const header = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  return source.slice(0, start)
    .replace(utilityCabinet, () => equipment)
    .replace(terracePots, () => tableTennis)
    .replace('<head>', '<head>' + header)
    .replace('</head>', () => '<style>' + styles + '</style></head>') +
    '\n' + bridge + '\n' + views + '\n' + navigation + source.slice(start);
}
