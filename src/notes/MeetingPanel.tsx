// Inside a live meeting: record, see who accepted, read along. Finished recordings open in the Reader.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, type Api, type LibraryItem, type Me, type Session } from './api';
import { clock, dayLabel, elapsed } from './format';
import { signInError, type Identity } from './identity';
import { currentMicMap, onMicMap, setMicMap } from './micMapStore';
import { MicStreamer, micErrorText, type DetectMode, type MicPhase } from './mic';
import { Reader } from './Reader';
import { signalErrorText } from './speaking';
import { teamsSpeaking } from './teamsSpeaking';
import { streamErrorText } from './streamError';
import { startStream, stopStream } from './teamsStream';
import { Row, speakersOf, STATUS_LABEL, Transcript, Who } from './ui';

const LAG_WARN_MS = 20_000;
/** The server ends a recording two minutes after the last check-in. */
const CHECK_IN_MS = 15_000;
/** Teams goes on sending this long after the recording, so the last words still arrive. */
const STREAM_TAIL_MS = 5000;
/** Teams says yes before the sound arrives; if it still isn't there after this, the button comes back. */
const ARRIVES_MS = 25_000;
const noSubscription = () => () => undefined;

export function MeetingPanel({ api, identity, me, onDetectMode }: { api: Api; identity: Identity; me?: Me; onDetectMode: (mode: DetectMode) => void }) {
  const [sessions, setSessions] = useState<LibraryItem[]>();
  const [detail, setDetail] = useState<Session>();
  const [opened, setOpened] = useState<string>();
  const [error, setError] = useState('');
  const [title, setTitle] = useState<string>(); // undefined until Teams has answered
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [live, setLive] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [micPhase, setMicPhase] = useState<MicPhase>('off');
  const [micError, setMicError] = useState('');
  const [level, setLevel] = useState(0);
  const [uploadFailures, setUploadFailures] = useState(0);
  const micMap = useSyncExternalStore(onMicMap, currentMicMap);
  const [streamError, setStreamError] = useState('');
  const [streamAsked, setStreamAsked] = useState(false);
  const mic = useRef<MicStreamer | undefined>(undefined);
  const uploads = useRef(new Set<Promise<unknown>>());
  const meeting = identity.meetingKey;

  const active = sessions?.find((s) => s.status !== 'done');
  const current = active && detail?.id === active.id ? detail : undefined;
  const recording = current?.status === 'recording' || current?.status === 'paused';

  // Live updates: an event stream when available, polling as the safety net.
  useEffect(() => {
    const abort = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      api.events(meeting, () => setRefresh((n) => n + 1), () => setLive(true), abort.signal)
        .catch(() => undefined)
        .finally(() => { setLive(false); if (!abort.signal.aborted) retry = setTimeout(connect, 3000); });
    };
    connect();
    return () => { abort.abort(); clearTimeout(retry); };
  }, [api, meeting]);

  const openId = recording ? current?.id : undefined;
  useEffect(() => {
    if (!openId) return;
    const checkIn = () => { api.attend(openId).catch(() => undefined); };
    checkIn();
    const timer = setInterval(checkIn, CHECK_IN_MS);
    return () => clearInterval(timer);
  }, [api, openId]);

  useEffect(() => { void identity.title().then(setTitle); }, [identity]);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const list = await api.library({ meeting });
        const running = list.find((s) => s.status !== 'done');
        const next = running ? await api.get(running.id) : undefined;
        if (stop) return;
        setSessions(list);
        setDetail(next);
        setError((e) => (e.startsWith('Sunucu') ? '' : e));
      } catch (e) {
        if (!stop) setError(signInError(e) || 'Sunucuya ulaşılamıyor. Yeniden deneniyor.');
      }
    };
    void tick();
    const timer = setInterval(() => { void tick(); }, live ? 30_000 : 5_000);
    return () => { stop = true; clearInterval(timer); };
  }, [api, meeting, live, refresh]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Only a panel inside the live meeting hears from Teams whether this person's speech reaches the meeting.
  const followsMute = identity.mode === 'teams';
  // Microphone follows the session: on while recording and this person consented.
  const teamsSound = current?.teamsSound ?? 'off';
  const wantMic = Boolean(current?.youJoined && recording && teamsSound === 'off');
  const teams = useSyncExternalStore(followsMute && wantMic ? teamsSpeaking.subscribe : noSubscription, teamsSpeaking.snapshot);
  const sessionId = current?.id;
  useEffect(() => {
    if (!sessionId || !wantMic) return;
    const streamer = new MicStreamer((pcm, waited) => {
      const upload = api.utterance(sessionId, pcm, waited).catch(() => setUploadFailures((n) => n + 1));
      uploads.current.add(upload);
      void upload.finally(() => uploads.current.delete(upload));
    }, setLevel, followsMute ? teamsSpeaking : undefined, (report) => api.voices(sessionId, report));
    mic.current = streamer;
    setMicPhase('starting');
    setMicError('');
    setUploadFailures(0);
    streamer.start().then(() => { setMicPhase('live'); onDetectMode(streamer.mode); setMicMap(streamer.map); }, (e: unknown) => { setMicPhase('error'); setMicError(micErrorText(e)); });
    return () => { void streamer.stop(); mic.current = undefined; setMicPhase('off'); setLevel(0); setMicMap(undefined); };
    // Restart only when the session or consent changes, not on every poll.
  }, [api, sessionId, wantMic, followsMute, onDetectMode]);

  useEffect(() => { if (mic.current) mic.current.setPaused(current?.status === 'paused'); }, [current?.status, micPhase]);

  // Should the sound stop arriving later, the starter can ask again.
  useEffect(() => { if (teamsSound === 'live') { setStreamAsked(false); setStreamError(''); } }, [teamsSound]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await action(); } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? 'Kayıt durumu bu sırada değişti. Güncel hali aşağıda.' : 'İşlem tamamlanamadı. Yeniden deneyin.');
    } finally { setBusy(false); setRefresh((n) => n + 1); }
  }
  async function stopMic() {
    await mic.current?.stop();
    await Promise.allSettled(uploads.current);
  }
  const control = (action: 'pause' | 'resume' | 'stop') => run(async () => {
    if (action === 'stop') await stopMic();
    setDetail(await api.control(sessionId!, action));
    // The server hangs up too, so a closed panel doesn't leave the stream running.
    if (action === 'stop' && teamsSound !== 'off' && followsMute) setTimeout(() => { void stopStream().catch(() => undefined); }, STREAM_TAIL_MS);
  });
  async function askForSound(id: string) {
    setStreamError('');
    setStreamAsked(true);
    try {
      const target = await api.stream(id);
      if (followsMute) await startStream(target);
      setTimeout(() => setStreamAsked(false), ARRIVES_MS);
    } catch (e) { setStreamError(streamErrorText(e)); setStreamAsked(false); }
  }
  const start = (withTeams: boolean) => run(async () => {
    const session = await api.start({ meetingKey: meeting, title: title ?? '', noticeConfirmed: true, teamsSound: withTeams });
    if (session.teamsSound !== 'off') void askForSound(session.id);
  });

  if (opened) return <div className="n-view n-library n-reading">
    <Reader api={api} me={me} id={opened} onBack={() => setOpened(undefined)} onChanged={() => setRefresh((n) => n + 1)} onRemoved={() => { setOpened(undefined); setRefresh((n) => n + 1); }} />
  </div>;

  if (!sessions || (active && !current)) return <div className="n-page">{error ? <p className="n-alert">{error}</p> : <p className="n-muted">Bağlanıyor…</p>}</div>;

  if (!current) return <div className="n-page">
    {error && <p className="n-alert" role="alert">{error}</p>}
    <Start title={title} summaries={Boolean(me?.summaries)} canStream={Boolean(me?.teamsSound)} busy={busy || !me || title === undefined} onStart={(withTeams) => void start(withTeams)} />
    {sessions.length > 0 && <section className="n-past">
      <h3>Bu toplantının kayıtları</h3>
      {sessions.map((item) => <Row key={item.id} item={item} withDay={dayLabel(item.startedAt)} onOpen={() => setOpened(item.id)} />)}
    </section>}
  </div>;

  const names = speakersOf(current);
  const micText = micPhase === 'starting' || (followsMute && teams.status === 'waiting') ? 'Mikrofon açılıyor…'
    : current.status === 'paused' ? 'Duraklatıldı, konuşmanız yazılmıyor'
    : followsMute && !teams.speaking ? 'Dinliyor, şu an yazılacak konuşma yok'
    : 'Dinliyor, konuşmanız yazıya geçiyor';

  return <div className="n-view">
    <section className="n-recorder" aria-label="Kayıt">
      <div className={`n-state n-${current.status}`}><span><i />{STATUS_LABEL[current.status]}</span><span className="n-num">{clock(elapsed(current, now))}</span></div>
      <div className="n-headline"><h2>{current.title}</h2></div>
      {error && <p className="n-alert" role="alert">{error}</p>}

      {recording && teamsSound !== 'off' && <div className="n-mic">
        {streamError ? <p className="n-alert" role="alert">{streamError}</p>
          : <p className="n-small n-muted" role="status">{current.status === 'paused' ? 'Duraklatıldı, konuşmalar yazılmıyor.'
            : teamsSound === 'live' ? 'Teams sesi geliyor. Mikrofonu açık olanların konuşması yazıya geçiyor.'
            : 'Teams sesi bekleniyor. Gelene kadar hiçbir konuşma yazılmaz.'}</p>}
        {teamsSound === 'waiting' && current.youStarted && !streamAsked && <div><button onClick={() => void askForSound(current.id)}>Teams sesini başlat</button></div>}
      </div>}
      {recording && teamsSound !== 'off' && !current.youStarted && <div className="n-note n-more">
        <p><b>{current.starterName} bu toplantıyı Teams sesinden yazıya geçiriyor.</b> Mikrofonunuz Teams'te açıkken söyledikleriniz, adınız yazılmadan metne girer. Metni toplantıya katılanlar okuyabilir. Ses saklanmaz.{me?.summaries && ' Kayıt bitince metin, özetlenmesi için Anthropic şirketinin Claude hizmetine gönderilir.'}</p>
        <p className="n-small n-muted">İstemiyorsanız mikrofonunuzu kapalı tutun veya kaydı başlatana söyleyin.</p>
      </div>}

      {wantMic && <div className="n-mic">
        {micError ? <p className="n-alert">{micError}</p>
          : followsMute && teams.status === 'error' ? <p className="n-alert">{signalErrorText(teams.error)}</p>
          : <><div className="n-level" aria-hidden="true"><span style={{ transform: `scaleX(${Math.min(1, level * 4)})` }} /></div><p className="n-small n-muted">{micText}</p></>}
        {micMap?.stranger && <p className="n-small n-muted" role="status">Paneli açık olmayan biri konuşuyor. Konuşması yazılmaz ve sessizdeki kişiler daha zor ayırt edilir. Herkes paneli açıp onay verirse kayıt daha doğru olur.</p>}
        {uploadFailures > 0 && <p className="n-small n-muted">{uploadFailures} konuşma parçası gönderilemedi.</p>}
      </div>}

      {recording && teamsSound === 'off' && !current.youJoined && <div className="n-note n-more">
        <p><b>{current.starterName} bu toplantıyı kaydediyor.</b> Onay verirseniz yalnızca sizin mikrofonunuz yazıya çevrilir ve adınız ({me?.name ?? '…'}) metinde görünür. Metni toplantıya katılanlar okuyabilir. Ses saklanmaz.{me?.summaries && ' Kayıt bitince metin, özetlenmesi için Anthropic şirketinin Claude hizmetine gönderilir.'}</p>
        <button className="n-primary" disabled={busy} onClick={() => void run(async () => setDetail(await api.join(current.id)))}>Onaylıyorum, katıl</button>
        <p className="n-small n-muted">Onay vermezseniz konuşmanız yazılmaz.</p>
      </div>}

      {recording && current.youStarted && <div className="n-actions">
        {current.status === 'recording'
          ? <button disabled={busy} onClick={() => void control('pause')}>Duraklat</button>
          : <button disabled={busy} onClick={() => void control('resume')}>Devam et</button>}
        <button className="n-stop" disabled={busy} onClick={() => void control('stop')}>Kaydı bitir</button>
      </div>}
      {current.status === 'processing' && <p className="n-small n-muted">Son konuşmalar yazıya çevriliyor. Kayıt birazdan hazır olur.</p>}
      {current.lagMs > LAG_WARN_MS && <p className="n-small n-muted" role="status">Metin yaklaşık {Math.round(current.lagMs / 1000)} saniye geriden geliyor.</p>}

      {teamsSound === 'off' && <div>
        <h3>Onay verenler ({current.participants.filter((p) => !p.leftAt).length})</h3>
        <div className="n-people">{current.participants.map((p) => <Who key={p.name + p.consentedAt} name={p.name} index={names.indexOf(p.name)} left={Boolean(p.leftAt)} />)}</div>
        {recording && current.youJoined && !current.youStarted && <button className="n-text" disabled={busy} onClick={() => void run(async () => { await stopMic(); setDetail(await api.leave(current.id)); })}>Onayımı geri çek</button>}
      </div>}
    </section>
    <LiveText session={current} />
  </div>;
}

/** Follows the newest line unless the reader has scrolled up. */
function LiveText({ session }: { session: Session }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const count = session.segments?.length ?? 0;
  useEffect(() => { if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [count, session.pendingChunks]);
  return <div className="n-live-text" ref={box} role="log" aria-label="Canlı transkript" tabIndex={0}
    onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
    {count ? <Transcript session={session} /> : <p className="n-muted">Konuşulanlar birkaç saniye sonra burada görünür.</p>}
    {session.pendingChunks > 0 && <p className="n-small n-muted">Yazıya çevriliyor…</p>}
  </div>;
}

const SOURCE_KEY = 'notes-source';
/** Pressing the button is the starter's own consent and their word that the others were told. */
function Start({ title, busy, summaries, canStream, onStart }: { title?: string; busy: boolean; summaries: boolean; canStream: boolean; onStart: (teamsSound: boolean) => void }) {
  const [chosen, setChosen] = useState(() => { try { return localStorage.getItem(SOURCE_KEY) === 'teams'; } catch { return false; } });
  const choose = (teams: boolean) => { setChosen(teams); try { localStorage.setItem(SOURCE_KEY, teams ? 'teams' : 'mic'); } catch { /* not remembered */ } };
  const teams = canStream && chosen;
  return <section className="n-start">
    {title && <h2>{title}</h2>}
    {canStream && <fieldset className="n-choice">
      <legend>Ses kaynağı</legend>
      <label><input type="radio" name="source" checked={!teams} onChange={() => choose(false)} /><span><b>Mikrofonlar</b><br /><span className="n-small n-muted">Onay verenlerin konuşması, adlarıyla yazılır.</span></span></label>
      <label><input type="radio" name="source" checked={teams} onChange={() => choose(true)} /><span><b>Teams sesi</b><br /><span className="n-small n-muted">Toplantıda duyulan her konuşma, adlar olmadan yazılır. Toplantıyı düzenleyen başlatır.</span></span></label>
    </fieldset>}
    {teams
      ? <p>Mikrofonu açık olan herkesin konuşması yazıya çevrilir{summaries && ' ve toplantı bitince özetlenir'}. Paneli açmayanlar da yazılır, bu yüzden başlatmadan önce herkesin onayını alın.</p>
      : <p>Onay verenlerin konuşması yazıya çevrilir{summaries && ' ve toplantı bitince özetlenir'}. Başlatmadan önce katılımcılara haber verin. Başlattığınızda kendi sesiniz için onay vermiş olursunuz.</p>}
    <button className="n-primary" disabled={busy} onClick={() => onStart(teams)}>Kaydı başlat</button>
    <details><summary>Kayıt nasıl çalışır?</summary><div className="n-more n-small">
      {teams ? <>
        <p>Teams, toplantının sesini kayıt boyunca şirket içindeki sunucuya gönderir. Başlatırken size izin sorar ve toplantıdaki herkese yayın yapıldığını bildirir.</p>
        <p>Bu seste yalnızca mikrofonu açık olanlar vardır. Kimin konuştuğu bilinmez. Sizin mikrofonunuz ayrıca dinlenmez.</p>
        <p>Ses saklanmaz. Metni, kayıt sırasında bu paneli açan herkes okuyabilir. Kaydı başlatan silebilir.</p>
        {summaries && <p>Kayıt bitince metin, özetlenmesi için şirket dışındaki Claude hizmetine (Anthropic) gönderilir. Ses gönderilmez.</p>}
        <p>Kimsenin paneli açık kalmazsa ve konuşma olmazsa kayıt iki dakika sonra kendiliğinden biter.</p>
      </> : <>
        <p>Yalnızca onay verenlerin kendi mikrofonu yazıya çevrilir. Her katılımcı onayını kendi panelinden verir.</p>
        <p>Ses şirket içindeki sunucuda yazıya çevrilir ve saklanmaz. Metni, kayıt sırasında bu paneli açan herkes okuyabilir; onay vermemiş olsa bile. Kaydı başlatan silebilir.</p>
        {summaries && <p>Kayıt bitince metin ve konuşanların adları, özetlenmesi için şirket dışındaki Claude hizmetine (Anthropic) gönderilir. Ses gönderilmez.</p>}
        <p>Teams'te mikrofonunuz kapalıyken konuşmanız yazılmaz. Ancak o sırada başka biri konuşuyorsa sizin sesiniz de yazıya geçebilir.</p>
        <p>Toplantı boyunca bu paneli açık tutun. Panel kapanırsa mikrofonunuz dinlenmez. Onay veren kimsenin paneli açık kalmazsa kayıt iki dakika sonra kendiliğinden biter.</p>
      </>}
    </div></details>
  </section>;
}
