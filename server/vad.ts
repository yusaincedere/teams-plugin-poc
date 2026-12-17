// Silero VAD v5 (onnxruntime-web, single-threaded WASM), in the tab for a microphone and on the server for a meeting's
// sound. It only decides whether a 32 ms frame contains speech.
import * as ort from 'onnxruntime-web/wasm';
import { FRAME } from './segmenter.ts';

export interface Vad { prob(frame: Float32Array): Promise<number>; close(): Promise<void> }

const CONTEXT = 64; // v5 expects the last 64 samples of the previous frame in front of each frame

/** Each one follows a single sound. `model`: its address or its bytes; `wasmPaths`: where the tab gets the runtime from. */
export async function createVad({ model, wasmPaths }: { model: string | Uint8Array; wasmPaths?: string }): Promise<Vad> {
  ort.env.wasm.numThreads = 1; // Teams frames are not cross-origin isolated, so no SharedArrayBuffer
  if (wasmPaths) ort.env.wasm.wasmPaths = wasmPaths;
  const options = { executionProviders: ['wasm'] };
  const session = await (typeof model === 'string' ? ort.InferenceSession.create(model, options) : ort.InferenceSession.create(model, options));
  const sr = new ort.Tensor('int64', BigInt64Array.from([16_000n]), []);
  let state: ort.Tensor = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  let context = new Float32Array(CONTEXT);
  return {
    async prob(frame: Float32Array) {
      if (frame.length !== FRAME) throw new Error(`VAD frame must be ${FRAME} samples`);
      const data = new Float32Array(CONTEXT + FRAME);
      data.set(context);
      data.set(frame, CONTEXT);
      const out = await session.run({ input: new ort.Tensor('float32', data, [1, CONTEXT + FRAME]), state, sr });
      state = out.stateN;
      context = frame.slice(-CONTEXT);
      return (out.output.data as Float32Array)[0];
    },
    close: () => session.release(),
  };
}
