// Finds the sentences in a meeting's own sound, as Teams streams it. Everyone is in it together and nobody is named.
// Only finished sentences leave; silence is dropped, also because the speech engine makes up text for it.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { FRAME, Segmenter } from './segmenter.ts';
import { createVad, type Vad } from './vad.ts';

/** How long after it was said Teams' sound arrives (measured 2026-12-17: 2.4 s). */
const LATE_MS = 2400;
/** The delay isn't exact. Around a pause this much is left out, so nothing said during it is written. */
const MARGIN_MS = 500;

/** Longer than for a microphone: on real Teams sound, phrases cut apart sooner were misheard. */
const PAUSE_MS = 900;

let model: Uint8Array | undefined;
/** The same detector as in the tab, from the same package. */
export function serverVad(): Promise<Vad> {
  model ??= readFileSync(join(dirname(createRequire(import.meta.url).resolve('@ricky0123/vad-web')), 'silero_vad_v5.onnx'));
  return createVad({ model });
}

/** `onSentence` also gets when the sentence ended, on this server's clock. */
export function createListener(vad: Promise<Vad>, open: boolean, onSentence: (pcm: Int16Array, endedAt: number) => void, onError: (error: Error) => void = () => undefined) {
  let arrivedAt = 0;
  const segmenter = new Segmenter((pcm, _rms, behindMs) => onSentence(pcm, arrivedAt - behindMs - LATE_MS), { redemptionMs: PAUSE_MS });
  let frame = new Float32Array(FRAME);
  let filled = 0;
  /** When listening starts or stops, in the order it was asked for. */
  const switches = [{ at: -Infinity, open }];
  let broken = false;
  let chain: Promise<unknown> = vad.then(() => undefined, (error: Error) => { broken = true; onError(error); });

  const take = (ready: Float32Array, at: number) => {
    chain = chain.then(async () => {
      if (broken) return;
      while (switches.length > 1 && switches[1].at <= at) switches.shift();
      if (!switches[0].open) { segmenter.flush(); return; }
      const prob = await (await vad).prob(ready);
      arrivedAt = at;
      segmenter.push(ready, prob);
    }).catch((error: Error) => { if (!broken) { broken = true; onError(error); } });
  };

  return {
    /** 16 kHz samples, and when they arrived. */
    push(pcm: Int16Array, at = Date.now()) {
      for (let i = 0; i < pcm.length;) {
        const n = Math.min(FRAME - filled, pcm.length - i);
        for (let k = 0; k < n; k++) frame[filled + k] = pcm[i + k] / 32768;
        filled += n;
        i += n;
        if (filled === FRAME) { take(frame, at - ((pcm.length - i) / 16)); frame = new Float32Array(FRAME); filled = 0; }
      }
    },
    /** The recording was paused, resumed or ended just now. */
    setOpen(next: boolean, at = Date.now()) {
      switches.push({ at: at + LATE_MS + (next ? MARGIN_MS : -MARGIN_MS), open: next });
    },
    /** Hands over the last sentence. */
    async close() {
      chain = chain.then(() => segmenter.flush());
      await chain;
      await vad.then((v) => v.close()).catch(() => undefined);
    },
  };
}
export type Listener = ReturnType<typeof createListener>;
