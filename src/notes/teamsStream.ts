// Asks Teams to send this meeting's sound to our server. Only the organizer can, from the meeting panel: Teams shows them
// a question first and tells everyone in the meeting that it's being streamed.
import { liveStreaming } from '../teams/session';
import { logSignal } from './signalLog';
import { StreamError, type StreamState, type TeamsError } from './streamError';

const STATE_WAIT_MS = 3000;

const ask = (what: string, call: (done: (error: TeamsError | null) => void) => void) => new Promise<void>((resolve, reject) => {
  call((error) => {
    logSignal(`STREAM ${what} ${error ? `${error.errorCode} ${error.message ?? ''}` : 'ok'}`);
    if (error) reject(new StreamError(error)); else resolve();
  });
});

/** Never fails: it only adds detail to another error. */
const state = () => new Promise<StreamState | undefined>((resolve) => {
  setTimeout(() => resolve(undefined), STATE_WAIT_MS);
  try { liveStreaming().state((_error, now) => resolve(now ?? undefined)); } catch { resolve(undefined); }
});

export async function startStream({ url, key }: { url: string; key: string }) {
  try { await ask('start', (done) => liveStreaming().start(done, url, key)); } catch (error) {
    if (error instanceof StreamError) error.state = await state();
    throw error;
  }
}
export const stopStream = () => ask('stop', (done) => liveStreaming().stop(done));
