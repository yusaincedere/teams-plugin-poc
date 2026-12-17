// Everything that isn't needed to record or read: the company glossary (admins) and, behind a switch, developer tools.
import { useEffect, useState } from 'react';
import { meetingDetails, refreshContext } from '../teams/session';
import type { Api, Me } from './api';
import type { Identity } from './identity';
import type { DetectMode } from './mic';
import { JsonView } from './JsonView';
import { currentMicMap } from './micMapStore';
import { SignalTest } from './SignalTest';
import { teamsSpeaking } from './teamsSpeaking';

const KEY = 'notes-developer-tools';
const stored = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export function Settings({ api, identity, me, detectMode }: { api: Api; identity: Identity; me?: Me; detectMode?: DetectMode }) {
  const [tools, setTools] = useState(stored);
  const toggle = (on: boolean) => { setTools(on); try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* not remembered */ } };
  return <div className="n-page n-settings">
    {me?.admin && <Glossary api={api} />}
    <section>
      <label className="n-switch"><span><b>Geliştirici araçları</b><br /><span className="n-muted n-small">Teams ve sunucudan gelen ham veriler, mikrofon testleri</span></span>
        <input type="checkbox" role="switch" checked={tools} onChange={(e) => toggle(e.target.checked)} /></label>
    </section>
    {tools && <DeveloperTools api={api} identity={identity} me={me} detectMode={detectMode} />}
  </div>;
}

/** The raw data the app works with. Sign-in tokens are never shown. */
function DeveloperTools({ api, identity, me: signedIn, detectMode }: { api: Api; identity: Identity; me?: Me; detectMode?: DetectMode }) {
  const [health, setHealth] = useState<unknown>(null);
  const [me, setMe] = useState<unknown>(signedIn);
  const [context, setContext] = useState(identity.context);
  const [details, setDetails] = useState<unknown>(null);
  const [recording, setRecording] = useState<unknown>(null);
  const [micMap, setMap] = useState<unknown>(() => currentMicMap()?.view() ?? null);
  const [test, setTest] = useState<boolean>();
  const inTeams = identity.mode === 'teams';
  useEffect(() => {
    const load = () => {
      fetch('/api/health').then((r) => r.json()).then(setHealth, (e: unknown) => setHealth({ error: String(e) }));
      api.me().then(setMe, (e: unknown) => setMe({ error: String(e) }));
      if (inTeams) refreshContext().then(setContext, () => undefined);
      if (identity.place !== 'sidebar') api.library({ meeting: identity.meetingKey }).then((list) => setRecording(list[0] ?? null), (e: unknown) => setRecording({ error: String(e) }));
    };
    load();
    identity.signIn().then((r) => setTest(r.test), () => undefined);
    if (inTeams && identity.place === 'live') {
      try { meetingDetails((error, result) => setDetails(error ? { error } : result)); } catch (e) { setDetails({ error: String(e) }); }
    }
    const timer = setInterval(load, 5000);
    const mapTimer = setInterval(() => setMap(currentMicMap()?.view() ?? null), 1000);
    return () => { clearInterval(timer); clearInterval(mapTimer); };
  }, [api, identity, inTeams]);
  return <>
    <section className="n-tools">
      {inTeams && <p className="n-small n-muted">Adınız, e-postanız ve toplantı bağlantısı burada açıkça görünür. Ekran paylaşırken dikkat edin.</p>}
      {inTeams && <JsonView title="Teams context" value={context} />}
      {inTeams && identity.place === 'live' && <JsonView title="Toplantı bilgisi" value={details} />}
      {inTeams && identity.place === 'live' && <JsonView title="Mikrofon haritası" value={micMap} />}
      {identity.place !== 'sidebar' && <JsonView title="Son kayıt" value={recording} />}
      <JsonView title="Sunucu" value={health} />
      <JsonView title="Oturum" value={me} />
      <JsonView title="Panel" value={{
        mode: identity.mode, place: identity.place, meetingKey: identity.meetingKey, testSignIn: test ?? null,
        speechDetection: detectMode ?? null, teamsSpeaking: inTeams && identity.place === 'live' ? teamsSpeaking.state : null, userAgent: navigator.userAgent,
      }} />
    </section>
    {identity.context !== undefined && <SignalTest context={identity.context} />}
  </>;
}

function Glossary({ api }: { api: Api }) {
  const [text, setText] = useState('');
  const [state, setState] = useState<'loading' | 'idle' | 'saving' | 'saved' | 'error'>('loading');
  useEffect(() => { api.glossary().then((r) => { setText(r.terms.join('\n')); setState('idle'); }, () => setState('error')); }, [api]);
  const save = async () => {
    setState('saving');
    try { setText((await api.setGlossary(text.split(/[,\n]/).map((t) => t.trim()).filter(Boolean))).terms.join('\n')); setState('saved'); } catch { setState('error'); }
  };
  return <section>
    <h3>Şirket sözlüğü</h3>
    <p className="n-muted n-small">Ürün, proje ve ekip adlarını her satıra bir tane yazın. Kişi adı yazmayın. Konuşma tanıma bu adları daha doğru yazar.</p>
    <textarea rows={8} aria-label="Şirket sözlüğü" value={text} disabled={state === 'loading'} onChange={(e) => { setText(e.target.value); setState('idle'); }} />
    <div className="n-actions"><button className="n-primary" disabled={state === 'saving' || state === 'loading'} onClick={() => void save()}>Kaydet</button>
      {state === 'saved' && <span className="n-muted" role="status">Kaydedildi</span>}{state === 'error' && <span className="n-live" role="alert">Sözlüğe ulaşılamadı, yeniden deneyin</span>}</div>
  </section>;
}
