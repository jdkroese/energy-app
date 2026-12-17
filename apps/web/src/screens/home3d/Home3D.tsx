import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { Icon } from '../../components/ui/Icon';
import { useTheme } from '../../lib/ThemeProvider';
import { prepareViewer } from './prepareViewer';
import { useHomeTelemetry } from './useHomeTelemetry';
import './home3d.css';

const endpoint = '/api/home-3d';

function Viewer({ source }: { source: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { resolved } = useTheme();
  const data = useHomeTelemetry(true);
  // A sandboxed srcDoc has an opaque origin. Send only the display fields
  // to this frame, never credentials, IDs or a device-command channel.
  function sync() {
    frame.current?.contentWindow?.postMessage({ type: 'home3d:state', data, theme: resolved }, '*');
  }
  useEffect(sync, [data, resolved]);
  return <iframe
    className="home3d-frame"
    sandbox="allow-scripts"
    referrerPolicy="no-referrer"
    ref={frame}
    title="3D Home"
    onLoad={sync}
    srcDoc={source}
  />;
}

export default function Home3D() {
  const { user, refresh } = useAuth();
  const [source, setSource] = useState('');
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const admin = user?.role === 'admin';

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(endpoint, { signal, cache: 'no-store' });
        if (response.status === 401) return void refresh();
        if (response.status === 404) return setMissing(true);
        if (!response.ok) throw new Error();
        const html = await prepareViewer(await response.arrayBuffer());
        if (!signal.aborted) setSource(html);
      } catch {
        if (!signal.aborted) setError('The private model could not be loaded. Check your connection and try again.');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, refresh]);

  async function install(model: File) {
    setLoading(true);
    setError('');
    try {
      if (model.size > 5 * 1024 * 1024) throw new Error('Choose the original 3D Home export.');
      const bytes = await model.arrayBuffer();
      const html = await prepareViewer(bytes);
      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes,
      });
      if (response.status === 401) return void refresh();
      if (!response.ok) throw new Error('Could not save the model. Check your admin access and retry.');
      setSource(html);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not install the model.');
    } finally {
      setLoading(false);
    }
  }

  if (source) return <Viewer source={source} />;

  return (
    <section className="home3d-setup" aria-busy={loading}>
      <div className="pwr-card">
        <Icon name="box" size={40} strokeWidth={1.4} color="var(--solar)" />
        <h2>{loading ? 'Opening 3D Home' : missing ? 'Your private 3D model' : '3D Home'}</h2>
        {missing && !loading && <p>{admin
          ? 'Choose the approved HTML model once. It stays on your home server and is shared with signed-in members of this household.'
          : 'An administrator needs to add the model before you can explore the house.'}</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && (missing && admin ? (
          <>
            <input ref={file} type="file" accept=".html,text/html" hidden onChange={event => {
              const selected = event.target.files?.[0];
              event.target.value = '';
              if (selected) void install(selected);
            }} />
            <button type="button" className="pwr-btn pwr-btn--primary" onClick={() => file.current?.click()}>
              Choose model
            </button>
          </>
        ) : (
          <button type="button" className="pwr-btn pwr-btn--secondary" onClick={() => setAttempt(a => a + 1)}>
            Try again
          </button>
        ))}
      </div>
    </section>
  );
}
