/** Post-login destination from `?next=`. Same-origin absolute paths only (no `//host`, no scheme). */
export function safeNext(search: string): string | null {
  const next = new URLSearchParams(search).get('next');
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  return next;
}
