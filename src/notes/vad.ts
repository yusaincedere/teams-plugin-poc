// Silero VAD v5 running in the tab (onnxruntime-web, single-threaded WASM). It only
// decides whether a 32 ms frame contains speech; transcription stays on the server.
import * as ort from 'onnxruntime-web/wasm';
import { FRAME } from './segmenter';

export interface Vad { prob(frame: Float32Array): Promise<number> }

const CONTEXT = 64; // v5 expects the last 64 samples of the previous frame in front of each frame

export async function createVad(): Promise<Vad> {
  ort.env.wasm.numThreads = 1; // Teams frames are not cross-origin isolated, so no SharedArrayBuffer
  ort.env.wasm.wasmPaths = '/ort/';
  const session = await ort.InferenceSession.create('/vad/silero_vad_v5.onnx', { executionProviders: ['wasm'] });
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
  };
}
