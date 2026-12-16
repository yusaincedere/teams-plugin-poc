import { useEffect, useRef, useState, type RefObject } from 'react';
import { micErrorText } from './mic';
import { logSignal } from './signalLog';
import { rmsOf } from './chunker';
import { measurePhase, type PhaseStats, type Sample } from './signalStats';

const STEP_MS = 50;
const PHASE_MS = 12_000;
const VOICE_LEVEL = 0.015;
const PHASES = ['AÇIK', 'KAPALI', 'AÇIK', 'KAPALI'] as const;
interface Result extends PhaseStats { samples: Sample[]; trackMuted: boolean; changes: number }

const seconds = (ms?: number) => (ms === undefined ? '—' : `${(ms / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn`);

function Strip({ samples }: { samples: Sample[] }) {
  const row = (key: keyof Sample, y: number) => samples.map((s, i) => (s[key] ? <rect key={`${key}${i}`} x={i} y={y} width={1.1} height={8} fill={key === 'voice' ? '#4caf50' : '#8b8cf8'} /> : null));
  return <svg viewBox={`0 0 ${PHASE_MS / STEP_MS} 18`} preserveAspectRatio="none" width="100%" height="28" role="img" aria-label="Üstte sesiniz, altta Teams sinyali">{row('voice', 0)}{row('teams', 10)}</svg>;
}

/** Test sign-in only: the person speaks with the Teams mic on, then off; compares what the panel hears with what Teams reports. Audio is only measured, never kept or sent. */
export function MuteCheck({ speaking, changes }: { speaking: RefObject<boolean>; changes: RefObject<number> }) {
  const [results, setResults] = useState<Result[]>([]);
  const [left, setLeft] = useState(0);
  const [error, setError] = useState('');
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);
  const phase = PHASES[results.length];

  async function run() {
    setError('');
    setLeft(PHASE_MS);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const audio = new AudioContext();
      const analyser = audio.createAnalyser();
      audio.createMediaStreamSource(stream).connect(analyser);
      await audio.resume();
      const [track] = stream.getAudioTracks();
      const data = new Float32Array(analyser.fftSize);
      const samples: Sample[] = [];
      const changesBefore = changes.current;
      let trackMuted = track.muted;
      track.onmute = () => { trackMuted = true; };
      const end = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); void audio.close(); stop.current = undefined; };
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        samples.push({ voice: rmsOf(data) > VOICE_LEVEL, teams: speaking.current });
        setLeft(PHASE_MS - samples.length * STEP_MS);
        if (samples.length * STEP_MS < PHASE_MS) return;
        end();
        const result = { ...measurePhase(samples, STEP_MS), samples, trackMuted, changes: changes.current - changesBefore };
        logSignal(`TEST ${results.length + 1} ${phase} voice=${result.voiceMs}ms coverage=${result.coverage.toFixed(2)} delay=${result.delayMs} longest=${result.longestMs} trackMuted=${trackMuted} changes=${result.changes}`);
        setResults((list) => [...list, result]);
      }, STEP_MS);
      stop.current = end;
    } catch (e) {
      setLeft(0);
      setError(micErrorText(e));
    }
  }

  return (
    <section className="n-tools">
      <h3>Mikrofon açık / kapalı testi</h3>
      {phase ? <>
        <p>Adım {results.length + 1}/{PHASES.length}: Teams'te mikrofonu <b>{phase}</b> yapın, başlatın ve <b>{PHASE_MS / 1000} saniye durmadan konuşun</b>.</p>
        <div className="n-actions"><button className="n-primary" disabled={left > 0} onClick={() => void run()}>{left > 0 ? `Konuşun… ${Math.ceil(left / 1000)}` : `Mikrofon ${phase}, başlat`}</button></div>
      </> : <div className="n-actions"><b>Test bitti.</b><button onClick={() => setResults([])}>Yeniden yap</button></div>}
      {error && <p className="n-alert">{error}</p>}
      {results.map((r, i) => <div key={i}>
        <p><b>{i + 1}. Mikrofon {PHASES[i]}</b>: Teams sesinizin <b>%{Math.round(r.coverage * 100)}</b>'ini bildirdi</p>
        <Strip samples={r.samples} />
        <p className="n-muted n-small">Panelin duyduğu ses: {seconds(r.voiceMs)} · Teams gecikmesi: {seconds(r.delayMs)} · en uzun sinyal: {seconds(r.longestMs)} · ses kanalı kapandı mı: {r.trackMuted ? 'evet' : 'hayır'} · diğer değişiklik: {r.changes}</p>
      </div>)}
      {results.length > 0 && <p className="n-muted n-small">Yeşil: sizin sesiniz. Mor: Teams'in "konuşma var" sinyali. Ses kaydedilmez ve gönderilmez.</p>}
    </section>
  );
}
