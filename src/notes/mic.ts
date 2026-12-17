// Streams this participant's own microphone: Silero VAD in the tab finds speech, and only
// finished utterances are sent. If the VAD cannot load, a loudness-based chunker takes over.
// Inside a live meeting, speech Teams does not report (the person is muted) is replaced by silence first, and each
// sentence is checked against the meeting's mic map (micMap.ts) before it leaves the tab. While Teams streams the meeting's
// sound to the server, the server checks it against that instead (server/meetingSound.ts).
import { Chunker, RATE, rmsOf } from './chunker';
import { judgeWith, MicMap, type Exchange } from './micMap';
import { FRAME, Segmenter } from './segmenter';
import { logSignal } from './signalLog';
import { meterLevel, SpeakingGate, type SpeakingSignal } from './speaking';
import { createVad } from './vad';

export type MicPhase = 'off' | 'starting' | 'live' | 'error';
export type DetectMode = 'vad' | 'fallback';
/** Enough to count as this person talking: a speech probability, or loudness when the speech detector is missing. */
const TALKING = { prob: 0.4, rms: 0.01 };
/** This much speech while muted counts as one thing said; the pause that ends it. */
const MUTED = { minMs: 400, pauseMs: 700 };

export class MicStreamer {
  private stream?: MediaStream;
  private context?: AudioContext;
  private segmenter?: Segmenter;
  private chunker?: Chunker;
  private pending = new Float32Array(FRAME);
  private filled = 0;
  private chain: Promise<void> = Promise.resolve();
  private onUtterance: (pcm: Int16Array, endedAt: number, serverChecks: boolean) => void;
  private onLevel: (level: number) => void;
  private speaking?: SpeakingSignal;
  private gate?: SpeakingGate<{ frame: Float32Array; prob: number; at: number }>;
  private exchange?: Exchange;
  private check?: ReturnType<typeof judgeWith>;
  private checks = new Set<Promise<void>>();
  /** When the audio now being cut into sentences was recorded. */
  private heardAt = 0;
  /** The server has the meeting's sound and checks every sentence itself. */
  serverChecks = false;
  /** Speech dropped here because Teams didn't report any. */
  onMuted?: () => void;
  private muted = { ms: 0, lastAt: -Infinity };
  map?: MicMap;
  private unsubscribe?: () => void;
  private stopped = false;
  paused = false;
  mode: DetectMode = 'vad';

  constructor(onUtterance: (pcm: Int16Array, endedAt: number, serverChecks: boolean) => void, onLevel: (level: number) => void, speaking?: SpeakingSignal, exchange?: Exchange) {
    this.onUtterance = onUtterance;
    this.onLevel = onLevel;
    this.speaking = speaking;
    this.exchange = exchange;
  }

  async start() {
    logSignal(`START gated=${Boolean(this.speaking)} status=${this.speaking?.state.status} speaking=${this.speaking?.state.speaking} ${/Teams\/[\d.]+/.exec(navigator.userAgent)?.[0] ?? ''}`);
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const vad = await createVad().catch((error: unknown) => {
      console.warn('VAD unavailable, using loudness chunker:', error);
      logSignal(`VAD FAILED ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
      return undefined;
    });
    this.mode = vad ? 'vad' : 'fallback';
    if (vad) this.segmenter = new Segmenter((pcm) => this.finished(pcm));
    else this.chunker = new Chunker((pcm) => this.finished(pcm));
    const speaking = this.speaking;
    if (speaking) {
      const gate = new SpeakingGate<{ frame: Float32Array; prob: number; at: number }>(({ frame, prob, at }, reported) => {
        this.heardAt = at;
        // If Teams' report doesn't work at all, the server's check is enough.
        const open = reported || (this.serverChecks && speaking.state.status === 'error');
        this.countMuted(!open && (this.chunker ? rmsOf(frame) >= TALKING.rms : prob >= TALKING.prob), at, (frame.length / RATE) * 1000);
        this.accept(open ? frame : new Float32Array(frame.length), open ? prob : 0);
      });
      const map = this.exchange && new MicMap();
      this.map = map;
      this.check = map && judgeWith(map, this.exchange!);
      const follow = () => { logSignal(`TEAMS ${speaking.state.status} speaking=${speaking.state.speaking} ${speaking.state.error}`); const now = performance.now(); gate.signal(speaking.state.speaking, now); map?.signal(speaking.state.speaking, now); };
      this.gate = gate;
      this.unsubscribe = speaking.subscribe(follow);
      follow();
    }

    this.context = new AudioContext({ sampleRate: RATE });
    await this.context.audioWorklet.addModule('/notes-pcm-worklet.js');
    const source = this.context.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(this.context, 'pcm-forwarder');
    const mute = this.context.createGain();
    mute.gain.value = 0; // keep the graph pulling without playing the mic back
    source.connect(node).connect(mute).connect(this.context.destination);
    let peak = 0;
    let frames = 0;
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      peak = Math.max(peak, rmsOf(data));
      if (frames % 64 === 0) logSignal(`mic=${peak.toFixed(4)} teams=${this.speaking?.state.speaking}`);
      if (++frames % 8 === 0) { this.onLevel(meterLevel(peak, this.paused, this.speaking?.state)); peak = 0; }
      if (this.paused) return;
      const at = performance.now();
      if (this.chunker) { this.take(data, 0, at); return; }
      // Collect 128-sample worklet blocks into 512-sample VAD frames, processed in order.
      let offset = 0;
      while (offset < data.length) {
        const take = Math.min(FRAME - this.filled, data.length - offset);
        this.pending.set(data.subarray(offset, offset + take), this.filled);
        this.filled += take;
        offset += take;
        if (this.filled === FRAME) {
          const frame = this.pending;
          this.pending = new Float32Array(FRAME);
          this.filled = 0;
          this.chain = this.chain.then(async () => {
            const prob = await vad!.prob(frame);
            if (!this.paused) this.take(frame, prob, at);
          }).catch(() => undefined);
        }
      }
    };
    if (this.context.state === 'suspended') await this.context.resume();
    if (this.stopped) await this.stop(); // stopped while starting: don't leave the microphone on
  }

  private take(frame: Float32Array, prob: number, at: number) {
    if (this.map) {
      this.map.hear(this.chunker ? rmsOf(frame) >= TALKING.rms : prob >= TALKING.prob, at);
      void this.check!.share(at);
    }
    if (this.gate) this.gate.push({ frame, prob, at }, at);
    else { this.heardAt = at; this.accept(frame, prob); }
  }

  private countMuted(talking: boolean, at: number, ms: number) {
    if (talking) { this.muted = { ms: this.muted.ms + ms, lastAt: at }; return; }
    if (!this.muted.ms || at - this.muted.lastAt < MUTED.pauseMs) return;
    if (this.muted.ms >= MUTED.minMs) this.onMuted?.();
    this.muted = { ms: 0, lastAt: -Infinity };
  }

  private accept(frame: Float32Array, prob: number) {
    if (this.chunker) this.chunker.push(frame);
    else this.segmenter?.push(frame, prob);
  }

  private finished(pcm: Int16Array) {
    const end = this.heardAt;
    const serverChecks = this.serverChecks;
    const send = () => { logSignal(`SENT ${(pcm.length / RATE).toFixed(1)}s`); this.onUtterance(pcm, end || performance.now(), serverChecks); };
    if (!this.check || serverChecks) { send(); return; }
    const check = this.check.allows({ start: end - (pcm.length / RATE) * 1000, end }).then((ok) => { if (ok) send(); else logSignal(`HELD BACK ${(pcm.length / RATE).toFixed(1)}s`); });
    this.checks.add(check);
    void check.finally(() => this.checks.delete(check));
  }

  setPaused(paused: boolean) {
    if (paused && !this.paused) this.flush();
    this.paused = paused;
  }

  private flush() {
    this.chain = this.chain.then(() => {
      this.gate?.flush();
      this.chunker?.flush();
      this.segmenter?.flush();
    });
  }

  /** Stops the microphone; resolves once the last utterance has been handed over. */
  async stop() {
    this.stopped = true;
    this.flush();
    await this.chain;
    this.unsubscribe?.();
    const checks = Promise.all(this.checks);
    this.stream?.getTracks().forEach((track) => track.stop());
    void this.context?.close().catch(() => undefined);
    this.stream = undefined;
    this.context = undefined;
    this.segmenter = undefined;
    this.chunker = undefined;
    this.gate = undefined;
    await checks;
  }
}

export function micErrorText(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Mikrofon izni verilmedi. Teams içinde medya paketi (mikrofon izni) yüklü olmalı; tarayıcıda site iznini kontrol edin.';
  if (name === 'NotFoundError') return 'Mikrofon bulunamadı.';
  if (name === 'NotReadableError') return 'Mikrofon başka bir uygulama tarafından kullanılamıyor.';
  return 'Mikrofon başlatılamadı.';
}
