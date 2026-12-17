/// <reference types="vite/client" />
import bridge from './viewerBridge.js?raw';
import styles from './viewer.css?raw';
import cabinet from './slidingWardrobe.js?raw';
import { updateUpperFloor } from './upperFloor';

// Only the approved export can run in the frame. The API checks the same
// digest before saving and serving. Never accept arbitrary HTML or a URL.
const digest = 'b7a083dd66841c7b7ad992b5bdbc403935706b73fd08addc9b02f7481f8d17a8';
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
  const source = updateUpperFloor(new TextDecoder().decode(bytes), cabinet);
  const start = source.lastIndexOf('\nstart();');
  if (start < 0) throw new Error('The model could not start.');
  const header = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  return source.slice(0, start)
    .replace('<head>', '<head>' + header)
    .replace('</head>', () => '<style>' + styles + '</style></head>') +
    '\n' + bridge + source.slice(start);
}
