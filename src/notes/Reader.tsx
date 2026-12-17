// One recording: the summary first, the transcript as its source.
import { useCallback, useEffect, useState } from 'react';
import { fold, ribbon } from '../../server/search.ts';
import { MIN_SUMMARY_CHARS, summaryMail, summaryText } from '../../server/summaryCore.ts';
import type { Api, Me, Session } from './api';
import { copyText } from './copy';
import { dayLabel, duration, elapsed, timeOf } from './format';
import { Summary } from './Summary';
import { Icon, Ribbon, speakersOf, STATUS_LABEL, Title, Transcript, Who } from './ui';

/** How often an open page looks again while the recording or its summary is still on the way. */
const SOON_MS = 3000;

interface Props { api: Api; me?: Me; id: string; terms?: string[]; version?: number; onBack?: () => void; onChanged: () => void; onRemoved: () => void }

export function Reader({ api, me, id, terms = [], version = 0, onBack, onChanged, onRemoved }: Props) {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState('');
  const [picked, setTab] = useState<'summary' | 'transcript'>();
  const [removing, setRemoving] = useState(false);
  const [copied, setCopied] = useState<boolean>();

  const load = useCallback(() => api.get(id).then((s) => { setSession(s); setError(''); }, () => setError('Kayıt açılamadı. Bağlantınızı kontrol edip yeniden deneyin.')), [api, id]);
  useEffect(() => { void load(); }, [load, version]);
  const summaryState = session?.summary?.status;
  const unsettled = session && (session.status !== 'done' || summaryState === 'queued' || summaryState === 'writing');
  useEffect(() => {
    if (!unsettled) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, SOON_MS);
    return () => clearInterval(timer);
  }, [load, unsettled]);

  function save(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: `${name}.txt` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function download(s: Session) {
    try { save(s.title, await api.transcript(s.id)); } catch { setError('Transkript indirilemedi. Yeniden deneyin.'); }
  }

  const back = onBack && <button className="n-text n-back" onClick={onBack}><span className="n-icon"><Icon name="back" /></span>Geri</button>;
  if (!session) return <div className="n-reader">{back}{error ? <p className="n-alert">{error}</p> : <p className="n-muted">Açılıyor…</p>}</div>;

  const names = speakersOf(session);
  const segments = (session.segments ?? []).map((s) => ({ ...s, speaker: names.indexOf(s.speaker) }));
  const length = Math.max(elapsed(session, Date.now()), ...segments.map((s) => s.offsetMs + s.durationMs));
  const done = session.status === 'done';
  const lines = session.segments ?? [];
  const content = session.summary?.content;
  const summary = content && summaryText(session.title, content);
  const draft = content && summaryMail(session.emails ?? [], session.title, content);
  // The summary comes first, unless a search only matches what was said.
  const found = (text: string) => terms.some((t) => fold(text).includes(t));
  const tab = picked ?? (terms.length && !(summary && found(summary)) && lines.some((l) => found(l.text)) ? 'transcript' : 'summary');

  return <article className="n-reader">
    {back}
    <Title session={session} onRename={async (title) => { setSession(await api.rename(id, title)); onChanged(); }} />
    <p className="n-muted">{dayLabel(session.startedAt)} {timeOf(session.startedAt)}, {duration(elapsed(session, Date.now()))}. Kaydı başlatan: {session.starterName}{done ? '' : <>. <span className="n-live">{STATUS_LABEL[session.status]}</span></>}</p>
    {error && <p className="n-alert">{error}</p>}
    <div className="n-voices">
      <Ribbon tall slices={ribbon(segments, length, 120)} />
      <div className="n-people">{names.map((name, i) => {
        const ms = segments.reduce((n, s) => n + (s.speaker === i ? s.durationMs : 0), 0);
        return <span key={name}>{name && <Who name={name} index={i} />} <span className="n-muted n-small">{ms ? `${duration(ms)} ${name ? 'konuştu' : 'konuşma'}` : name ? 'konuşmadı' : 'Konuşma yok'}{!name && ' (Teams sesi, adlar yok)'}</span></span>;
      })}</div>
    </div>
    <div className="n-tabs" role="tablist">
      <button className="n-tab" role="tab" aria-selected={tab === 'summary'} onClick={() => setTab('summary')}>Özet</button>
      <button className="n-tab" role="tab" aria-selected={tab === 'transcript'} onClick={() => setTab('transcript')}>Transkript</button>
    </div>
    <div className="n-tabpanel" role="tabpanel">
      {tab === 'summary' ? <>
        <Summary session={session} available={me?.summaries} enough={lines.reduce((n, l) => n + l.text.length, 0) >= MIN_SUMMARY_CHARS} terms={terms}
          onRequest={() => api.summarize(id).then(setSession, () => { setError('Özet istenemedi. Yeniden deneyin.'); void load(); })} />
        {summary && draft ? <div className="n-actions">
          <button onClick={() => save(`${session.title} özeti`, summary)}>Özeti indir</button>
          <a className="n-button" href={draft.href} onClick={() => { if (!draft.whole) void copyText(summary).then(setCopied); }}>E-posta taslağı</a>
          {copied !== undefined && <p className="n-muted n-small" role="status">{copied ? 'Metnin tamamı taslağa sığmadı. Tamamı kopyalandı, e-postaya yapıştırabilirsiniz.' : 'Metnin tamamı taslağa sığmadı. Tamamı için Özeti indir düğmesini kullanın.'}</p>}
        </div> : lines.length > 0 && <div><button onClick={() => setTab('transcript')}>Transkripti aç</button></div>}
      </> : <>
        {segments.length ? <Transcript session={session} terms={terms} /> : <p className="n-muted">Bu kayıtta yazıya geçen konuşma yok.</p>}
        {session.failedChunks > 0 && <p className="n-muted n-small">{session.failedChunks} konuşma parçası yazıya çevrilemedi.</p>}
        {done && <div className="n-actions">
          {segments.length > 0 && <button onClick={() => void download(session)}>Transkripti indir</button>}
        </div>}
      </>}
      {done && session.youStarted && (removing
        ? <div className="n-alert n-more"><p>Bu toplantı, katılan herkes için kalıcı olarak silinir.</p><div className="n-actions">
          <button className="n-stop" onClick={() => void api.remove(id).then(onRemoved, () => setError('Toplantı silinemedi. Yeniden deneyin.'))}>Kalıcı olarak sil</button>
          <button onClick={() => setRemoving(false)}>Vazgeç</button></div></div>
        : <div><button className="n-text" onClick={() => setRemoving(true)}>Toplantıyı sil</button></div>)}
    </div>
  </article>;
}
