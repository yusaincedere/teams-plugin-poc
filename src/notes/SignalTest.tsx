import { useEffect, useRef, useState } from 'react';
import { refreshContext } from '../teams/session';
import { describeContext, describePlace, type Place } from './scope';
import { MuteCheck } from './MuteCheck';
import { logSignal } from './signalLog';
import { teamsSpeaking } from './teamsSpeaking';

const PLACES: Record<Place, string> = {
  live: 'Canlı toplantının içinde',
  'meeting-tab': 'Toplantının sohbet sekmesinde (görüşmenin içinde değil)',
  chat: 'Normal bir sohbette',
  sidebar: 'Teams sol menüsünde (toplantı yok)',
};

/** Test sign-in only: shows what Teams tells the panel, to find out whether its speaking signal follows the Teams mute button. */
export function SignalTest({ context }: { context: unknown }) {
  const place = describePlace(context);
  const speakingNow = useRef(false);
  const changeCount = useRef(0);
  const [speaking, setSpeaking] = useState<boolean>();
  const [error, setError] = useState('');
  const [log, setLog] = useState<string[]>([]);

  useEffect(() => {
    if (place !== 'live') return;
    const note = (text: string) => setLog((lines) => [`${new Date().toLocaleTimeString('tr-TR')} · ${text}`, ...lines].slice(0, 8));
    const follow = () => {
      const { status, speaking: now, error: text } = teamsSpeaking.state;
      speakingNow.current = now;
      setError(text);
      setSpeaking(status === 'ok' ? now : undefined);
      note(status === 'error' ? `hata: ${text}` : status === 'waiting' ? 'dinleyici kaydedildi' : now ? 'konuşma VAR' : 'konuşma yok');
    };
    const unsubscribe = teamsSpeaking.subscribe(follow);
    follow();
    return unsubscribe;
  }, [place]);

  // Anything Teams changes or sends while the user presses its mute button would show up here.
  const [changes, setChanges] = useState<string[]>([]);
  useEffect(() => {
    const note = (text: string, logged = text) => {
      changeCount.current += 1;
      logSignal(`CHANGE ${logged}`);
      setChanges((lines) => [`${new Date().toLocaleTimeString('tr-TR')} · ${text}`, ...lines].slice(0, 12));
    };
    let last = describeContext(context);
    const timer = setInterval(() => {
      refreshContext().then((next) => {
        const now = describeContext(next);
        for (const key of new Set([...Object.keys(last), ...Object.keys(now)])) if (last[key] !== now[key]) note(`context.${key}: ${last[key] ?? '—'} → ${now[key] ?? '—'}`, `context.${key}`); // the log file gets no personal values
        last = now;
      }, () => undefined);
    }, 1000);
    const onMessage = (event: MessageEvent) => {
      const name: unknown = event.data && typeof event.data === 'object' ? (event.data as { func?: unknown }).func : undefined;
      if (typeof name === 'string' && name !== 'meeting.speakingStateChanged') note(`mesaj: ${name} ${JSON.stringify((event.data as { args?: unknown }).args ?? '').slice(0, 200)}`);
    };
    window.addEventListener('message', onMessage);
    // TeamsJS offers Teams' microphone event only together with taking over the meeting's sound, which we must not do.
    // Asking for the event alone is a probe: Teams may well ignore it.
    const teamsOrigin = location.ancestorOrigins?.[0];
    if (place === 'live' && teamsOrigin) {
      window.parent.postMessage({ id: 9_000_001, func: 'registerHandler', args: ['meeting.micStateChanged'], timestamp: Date.now() }, teamsOrigin);
      logSignal(`PROBE micStateChanged requested ${/Teams\/[\d.]+/.exec(navigator.userAgent)?.[0] ?? ''}`);
    }
    return () => { clearInterval(timer); window.removeEventListener('message', onMessage); };
  }, [context, place]);

  return (<>
    {place === 'live' && <MuteCheck speaking={speakingNow} changes={changeCount} />}
    <section className="n-tools">
      <h3>Teams sinyal testi</h3>
      <p>Konum: <b>{PLACES[place]}</b></p>
      {place === 'live' && <>
        <p>Teams'e göre: <b>{error ? 'Sinyal alınamadı' : speaking === undefined ? 'Henüz sinyal yok' : speaking ? 'Konuşma VAR' : 'Konuşma yok'}</b></p>
        {error && <p className="n-alert">{error}</p>}
        <ul className="n-muted n-small">{log.map((line, i) => <li key={`${log.length - i}-${line}`}>{line}</li>)}</ul>
      </>}
      <p><b>Teams'ten gelen diğer değişiklikler</b></p>
      <ul className="n-muted n-small">{changes.length ? changes.map((line, i) => <li key={`${changes.length - i}-${line}`}>{line}</li>) : <li>henüz yok</li>}</ul>
    </section>
  </>);
}
