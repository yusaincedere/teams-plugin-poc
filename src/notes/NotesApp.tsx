// The notes app in its three places: the Teams sidebar and a meeting's chat tab show the library, a live meeting the recorder.
import { useEffect, useMemo, useState } from 'react';
import { onThemeChange } from '../teams/session';
import { createApi, type Me } from './api';
import { browserIdentity, signInError, teamsIdentity, type Identity } from './identity';
import { Library } from './Library';
import { MeetingPanel } from './MeetingPanel';
import type { DetectMode } from './mic';
import { Settings } from './Settings';
import { Icon } from './ui';

const embedded = window.self !== window.top;

export function NotesApp() {
  const [identity, setIdentity] = useState<Identity>();
  const [theme, setTheme] = useState('dark');
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);
  const [detectMode, setDetectMode] = useState<DetectMode>();
  const api = useMemo(() => (identity ? createApi(identity.tokens) : undefined), [identity]);

  useEffect(() => {
    (embedded ? teamsIdentity() : browserIdentity()).then((id) => {
      setIdentity(id);
      setTheme(id.theme);
      if (id.mode === 'teams') try { onThemeChange(setTheme); } catch { /* optional */ }
    }, () => setError('Teams bağlantısı kurulamadı. Paneli kapatıp yeniden açın.'));
  }, []);
  useEffect(() => { api?.me().then(setMe, (e: unknown) => setError(signInError(e))); }, [api]);

  const live = identity?.place === 'live';
  return <div className="notes" data-theme={theme}>
    <header className="n-top">
      <h1>{settings ? 'Ayarlar' : live ? 'Toplantı Notları' : identity?.place === 'sidebar' ? 'Toplantılarım' : 'Bu toplantının notları'}</h1>
      <button className="n-icon" aria-label={settings ? 'Ayarları kapat' : 'Ayarlar'} title={settings ? 'Ayarları kapat' : 'Ayarlar'} disabled={!api} onClick={() => setSettings(!settings)}><Icon name={settings ? 'close' : 'settings'} /></button>
    </header>
    {error && <div className="n-page"><p className="n-alert" role="alert">{error}</p></div>}
    {!identity && !error && <p className="n-page n-muted">Bağlanıyor…</p>}
    {api && identity && settings && <Settings api={api} identity={identity} me={me} detectMode={detectMode} />}
    {/* Stays mounted behind the settings, so opening them never interrupts a recording. */}
    {api && identity && !error && <div className="n-view" hidden={settings}>
      {live ? <MeetingPanel api={api} identity={identity} me={me} onDetectMode={setDetectMode} /> : <Library api={api} me={me} meeting={identity.place === 'sidebar' ? undefined : identity.meetingKey} />}
    </div>}
  </div>;
}
