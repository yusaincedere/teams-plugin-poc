// Asks Teams to send this meeting's sound to our server. Only the organizer can, from the meeting panel: Teams shows them
// a question first and tells everyone in the meeting that it's being streamed.
import { liveStreaming } from '../teams/session';
import { logSignal } from './signalLog';

interface TeamsError { errorCode?: number; message?: string }

export class StreamError extends Error {
  code?: number;
  constructor(error: TeamsError) { super(error.message ?? ''); this.code = error.errorCode; }
}

const ask = (what: string, call: (done: (error: TeamsError | null) => void) => void) => new Promise<void>((resolve, reject) => {
  call((error) => {
    logSignal(`STREAM ${what} ${error ? `${error.errorCode} ${error.message ?? ''}` : 'ok'}`);
    if (error) reject(new StreamError(error)); else resolve();
  });
});

export const startStream = ({ url, key }: { url: string; key: string }) => ask('start', (done) => liveStreaming().start(done, url, key));
export const stopStream = () => ask('stop', (done) => liveStreaming().stop(done));

export function streamErrorText(error: unknown) {
  const code = error instanceof StreamError && error.code ? ` (Teams kodu: ${error.code})` : '';
  return `Teams sesi başlatılamadı${code}. Bunu yalnızca toplantıyı düzenleyen kişi, Teams'in sorusuna izin vererek başlatabilir. Ses gelmeden hiçbir konuşma yazılmaz.`;
}
