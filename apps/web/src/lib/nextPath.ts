/** Post-login destination from `?next=`. Same-origin absolute paths only (no `//host`, no scheme). */
export function safeNext(search: string): string | null {
  const next = new URLSearchParams(search).get('next');
  if (!next || !next.startsWith('/')) return null;
  // Resolve like the browser will: it drops tabs/newlines and reads `\` as `/`, so string checks alone miss hosts.
  const base = 'https://same-origin.invalid';
  try {
    const url = new URL(next, base);
    return url.origin === base && !url.pathname.startsWith('//') ? url.pathname + url.search + url.hash : null;
  } catch {
    return null;
  }
}
