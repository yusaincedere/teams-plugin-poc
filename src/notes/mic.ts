// Streams this participant's own microphone: Silero VAD in the tab finds speech, and only
// finished utterances are sent. If the VAD cannot load, a loudness-based chunker takes over.
// Inside a live meeting, speech Teams does not report (the person is muted) is replaced by silence first.
import { Chunker, RATE, rmsOf } from './chunker';
import { FRAME, Segmenter } from './segmenter';
import { logSignal } from './signalLog';
import { meterLevel, SpeakingGate, type SpeakingSignal } from './speaking';
import { createVad } from './vad';

export type MicPhase = 'off' | 'starting' | 'live' | 'error';
export type DetectMode = 'vad' | 'fallback';

export class MicStreamer {
  private stream?: MediaStream;
  private context?: AudioContext;
  private segmenter?: Segmenter;
  private chunker?: Chunker;
  private pending = new Float32Array(FRAME);
  private filled = 0;
  private chain: Promise<void> = Promise.resolve();
  private onUtterance: (pcm: Int16Array) => void;
  private onLevel: (level: number) => void;
  private speaking?: SpeakingSignal;
  private gate?: SpeakingGate<{ frame: Float32Array; prob: number }>;
  private unsubscribe?: () => void;
  private stopped = false;
  paused = false;
  mode: DetectMode = 'vad';

  constructor(onUtterance: (pcm: Int16Array) => void, onLevel: (level: number) => void, speaking?: SpeakingSignal) {
    this.onUtterance = onUtterance;
    this.onLevel = onLevel;
    this.speaking = speaking;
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
    if (vad) this.segmenter = new Segmenter((pcm) => { logSignal(`SENT ${(pcm.length / RATE).toFixed(1)}s`); this.onUtterance(pcm); });
    else this.chunker = new Chunker((pcm) => { logSignal(`SENT ${(pcm.length / RATE).toFixed(1)}s`); this.onUtterance(pcm); });
    const speaking = this.speaking;
    if (speaking) {
      const gate = new SpeakingGate<{ frame: Float32Array; prob: number }>(({ frame, prob }, open) => this.accept(open ? frame : new Float32Array(frame.length), open ? prob : 0));
      const follow = () => { logSignal(`TEAMS ${speaking.state.status} speaking=${speaking.state.speaking} ${speaking.state.error}`); gate.signal(speaking.state.speaking, performance.now()); };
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
    if (this.gate) this.gate.push({ frame, prob }, at);
    else this.accept(frame, prob);
  }

  private accept(frame: Float32Array, prob: number) {
    if (this.chunker) this.chunker.push(frame);
    else this.segmenter?.push(frame, prob);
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
    this.stream?.getTracks().forEach((track) => track.stop());
    void this.context?.close().catch(() => undefined);
    this.stream = undefined;
    this.context = undefined;
    this.segmenter = undefined;
    this.chunker = undefined;
    this.gate = undefined;
  }
}

export function micErrorText(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Mikrofon izni verilmedi. Teams içinde medya paketi (mikrofon izni) yüklü olmalı; tarayıcıda site iznini kontrol edin.';
  if (name === 'NotFoundError') return 'Mikrofon bulunamadı.';
  if (name === 'NotReadableError') return 'Mikrofon başka bir uygulama tarafından kullanılamıyor.';
  return 'Mikrofon başlatılamadı.';
}
