// One recording: its summary, to read, download or send. What was said isn't kept, so there is nothing else.
import { useCallback, useEffect, useState } from 'react';
import type { Api, Me, Session } from './api';
import { dayLabel, duration, elapsed, timeOf } from './format';
import { Summary } from './Summary';
import { Icon, STATUS_LABEL, Title } from './ui';

/** How often an open page looks again while the recording or its summary is still on the way. */
const SOON_MS = 3000;

interface Props { api: Api; me?: Me; id: string; terms?: string[]; version?: number; onBack?: () => void; onChanged: () => void; onRemoved: () => void }

export function Reader({ api, me, id, terms = [], version = 0, onBack, onChanged, onRemoved }: Props) {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [drafted, setDrafted] = useState(false);

  const load = useCallback(() => api.get(id).then((s) => { setSession(s); setError(''); }, () => setError('Kayıt açılamadı. Bağlantınızı kontrol edip yeniden deneyin.')), [api, id]);
  useEffect(() => { void load(); }, [load, version]);
  const summaryState = session?.summary?.status;
  const unsettled = session && (session.status !== 'done' || summaryState === 'queued' || summaryState === 'writing');
  useEffect(() => {
    if (!unsettled) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, SOON_MS);
    return () => clearInterval(timer);
  }, [load, unsettled]);

  async function save(kind: 'pdf' | 'eml', title: string) {
    setFetching(true);
    setError('');
    try {
      const url = URL.createObjectURL(await api.summaryFile(id, kind));
      Object.assign(document.createElement('a'), { href: url, download: `${title.replace(/[\\/:*?"<>|]/g, ' ')} özeti.${kind}` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (kind === 'eml') setDrafted(true);
    } catch { setError('Dosya indirilemedi. Yeniden deneyin.'); }
    setFetching(false);
  }

  const back = onBack && <button className="n-text n-back" onClick={onBack}><span className="n-icon"><Icon name="back" /></span>Geri</button>;
  if (!session) return <div className="n-reader">{back}{error ? <p className="n-alert">{error}</p> : <p className="n-muted">Açılıyor…</p>}</div>;
  const done = session.status === 'done';

  return <article className="n-reader">
    {back}
    <Title session={session} onRename={async (title) => { setSession(await api.rename(id, title)); onChanged(); }} />
    <p className="n-muted">{dayLabel(session.startedAt)} {timeOf(session.startedAt)}, {duration(elapsed(session, Date.now()))}{done ? '' : <>. <span className="n-live">{STATUS_LABEL[session.status]}</span></>}</p>
    {error && <p className="n-alert" role="alert">{error}</p>}
    <div className="n-body">
      <Summary session={session} available={me?.summaries} terms={terms}
        onRequest={() => api.summarize(id).then(setSession, () => { setError('Özet istenemedi. Yeniden deneyin.'); void load(); })} />
      {session.summary?.content && <div className="n-actions">
        <button disabled={fetching} onClick={() => void save('pdf', session.title)}>PDF indir</button>
        <button disabled={fetching} onClick={() => void save('eml', session.title)}>E-posta taslağı</button>
        {drafted && <p className="n-muted n-small" role="status">Taslak indirildi. Outlook ile açın; PDF ekli{session.emails?.length ? ', katılanların adresleri yazılı' : ''}. Taslak gönderilebilir şekilde açılmazsa PDF'i indirip e-postanıza ekleyin.</p>}
      </div>}
      {session.failedChunks > 0 && <p className="n-muted n-small">{session.failedChunks} konuşma parçası yazıya çevrilemedi, özette eksik olabilir.</p>}
      {done && session.youStarted && (removing
        ? <div className="n-alert n-more"><p>Bu toplantı, katılan herkes için kalıcı olarak silinir.</p><div className="n-actions">
          <button className="n-stop" onClick={() => void api.remove(id).then(onRemoved, () => setError('Toplantı silinemedi. Yeniden deneyin.'))}>Kalıcı olarak sil</button>
          <button onClick={() => setRemoving(false)}>Vazgeç</button></div></div>
        : <div><button className="n-text" onClick={() => setRemoving(true)}>Toplantıyı sil</button></div>)}
    </div>
  </article>;
}
