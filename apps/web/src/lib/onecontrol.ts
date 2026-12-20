export type SoloGate = { id: string; name: string; seconds: number; last: number; outcome: string };
const root = '/api/integrations/onecontrol';
export async function getSolo(): Promise<{ gates: SoloGate[]; busy: boolean }> {
  const res = await fetch(root, { cache: 'no-store', redirect: 'error' });
  if (!res.ok) throw new Error('1Control unavailable');
  return res.json();
}
export async function postSolo(op: string, input: object): Promise<{
  error?: string; ok?: boolean; devices?: { name: string; linked: boolean; channels: string[] }[];
}> {
  try {
    const res = await fetch(root + '/' + op, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Home-Action': 'onecontrol' },
      body: JSON.stringify(input), redirect: 'error', signal: AbortSignal.timeout(24000)
    });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) return await res.json();
  } catch { /* Never repeat a request. */ }
  return { error: op === 'activate' ? 'Unconfirmed. Check the entrance before trying again.' : 'Connection unavailable.' };
}
