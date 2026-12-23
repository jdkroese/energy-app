// Small HTML scanners for imported pages. The page is untrusted and up to megabytes long, so every
// function is one forward pass: a regex that backtracks would block the whole server.

const MAX_ATTRS = 4000;

/** ASCII lower-case only: keeps string offsets equal to the original. */
const lower = (s: string): string => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());

export interface HtmlElement {
  attrs: string;
  body: string;
  start: number;
  end: number;
}

/** Every `<name …>…</name>`, in order (no nesting — meant for script/style/title). */
export function elements(html: string, name: string): HtmlElement[] {
  const low = lower(html);
  const out: HtmlElement[] = [];
  let at = 0;
  for (;;) {
    const start = low.indexOf(`<${name}`, at);
    if (start < 0) break;
    const open = low.indexOf('>', start);
    if (open < 0) break;
    const close = low.indexOf(`</${name}`, open);
    if (close < 0) break;
    const closeEnd = low.indexOf('>', close);
    const end = closeEnd < 0 ? html.length : closeEnd + 1;
    out.push({ attrs: html.slice(start + name.length + 1, Math.min(open, start + MAX_ATTRS)), body: html.slice(open + 1, close), start, end });
    at = end;
  }
  return out;
}

/** The page without the given elements (each replaced by a space). */
export function dropElements(html: string, name: string): string {
  let out = '';
  let at = 0;
  for (const e of elements(html, name)) {
    out += `${html.slice(at, e.start)} `;
    at = e.end;
  }
  return out + html.slice(at);
}

/** `content` of the first `<meta property="…">` with this property. */
export function metaContent(html: string, property: string): string | null {
  const low = lower(html);
  let at = 0;
  for (;;) {
    const start = low.indexOf('<meta', at);
    if (start < 0) return null;
    const end = low.indexOf('>', start);
    if (end < 0) return null;
    at = end + 1;
    if (end - start > MAX_ATTRS) continue;
    const tag = html.slice(start, end);
    const lowTag = low.slice(start, end);
    if (!lowTag.includes(`property="${property}"`) && !lowTag.includes(`property='${property}'`)) continue;
    const m = /\scontent=["']([^"']+)["']/i.exec(tag);
    if (m) return m[1];
  }
}

/** Remove tags. `[^<>]` stops at the next `<`, which keeps this linear. */
export const stripTags = (s: string, by = ''): string => s.replace(/<[^<>]*>/g, by);
