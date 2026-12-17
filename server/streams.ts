// Receives meetings that Teams streams to this server (requestStartLiveStreaming in the panel) and hands over the sentences
// said in them. The sound is everyone who is unmuted, mixed, without names; it stays in memory and is never saved.
// Streams live in this process, so a meeting's panels must reach the instance that has its stream.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { createSecureContext, TLSSocket } from 'node:tls';
import type { Redis } from 'ioredis';
import { createListener, serverVad, type Listener } from './listener.ts';
import { receive, type Sink } from './rtmp.ts';
import type { Vad } from './vad.ts';

/** Until when a recording's key works, at most. */
const KEY_MS = 12 * 3600_000;
/** No sound for this long means the stream is gone, whatever the connection says. */
const STALE_MS = 20_000;
/** The last words arrive a moment after the recording ends. */
const LINGER_MS = 10_000;
const MAX_CONNECTIONS = 30;

export interface Decoder { write: (adts: Buffer) => void; end: () => void }
export type Decode = (onPcm: (pcm: Int16Array) => void, onEnd: () => void) => Decoder;

/** ffmpeg turns Teams' AAC into 16 kHz samples, in memory. */
export const ffmpeg: Decode = (onPcm, onEnd) => {
  const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0',
    '-f', 'aac', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 's16le', '-flush_packets', '1', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env.PATH } });
  let odd: Buffer = Buffer.alloc(0);
  child.stdout.on('data', (bytes: Buffer) => {
    const all = odd.length ? Buffer.concat([odd, bytes]) : bytes;
    const even = all.length - (all.length % 2);
    odd = all.subarray(even);
    if (even) onPcm(new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + even)));
  });
  child.on('error', (error) => { console.error('ffmpeg:', error.message); onEnd(); });
  child.on('close', onEnd);
  child.stdin.on('error', () => undefined);
  return { write: (adts) => { if (child.stdin.writable) child.stdin.write(adts); }, end: () => { child.stdin.end(); setTimeout(() => child.kill('SIGKILL'), 2000).unref(); } };
};

interface Live { listener: Listener; hangUp: () => void; heardAt: number }

export interface StreamOptions {
  redis: Redis; keyPrefix: string;
  /** Where Teams sends the meeting, e.g. rtmps://notes.example.com:1935/live. */
  url: string;
  /** Whether this recording still wants its meeting's sound; `endedAt` while its last words arrive. */
  wanted: (sessionId: string) => Promise<{ wanted: boolean; paused?: boolean; endedAt?: number }>;
  /** Something said in the meeting, and when it ended. */
  onSentence: (sessionId: string, pcm: Int16Array, endedAt: number) => void;
  /** Sound started or stopped arriving for this recording. */
  onChange: (sessionId: string) => void;
  decode?: Decode;
  detect?: () => Promise<Vad>;
  /** PEM files; with them the same port also accepts encrypted connections. */
  tls?: { cert: string; key: string };
}

export function createStreams({ redis, keyPrefix, url, wanted, onSentence, onChange, decode = ffmpeg, detect = serverVad, tls }: StreamOptions) {
  const live = new Map<string, Live>();
  const log = (event: string, more: object = {}) => { console.log(JSON.stringify({ stream: event, ...more })); };
  const keyName = (key: string) => `${keyPrefix}stream:${key}`;

  const accept = async (key: string): Promise<Sink | undefined> => {
    if (!/^[\w-]{32}$/.test(key)) return undefined;
    const id = await redis.get(keyName(key));
    if (!id) return undefined;
    const state = await wanted(id);
    if (!state.wanted || state.endedAt) return undefined;
    live.get(id)?.hangUp(); // Teams connected again
    const listener = createListener(detect(), !state.paused, (pcm, endedAt) => onSentence(id, pcm, endedAt), (error) => { log('speech detector failed', { reason: error.message }); entry.hangUp(); });
    const entry: Live = { listener, hangUp: () => undefined, heardAt: 0 };
    const decoder = decode((pcm) => {
      const first = !entry.heardAt;
      entry.heardAt = Date.now();
      listener.push(pcm);
      if (first) { log('sound arriving', { recording: id.slice(0, 8) }); onChange(id); }
    }, () => { entry.hangUp(); void listener.close(); });
    live.set(id, entry);
    log('connected', { recording: id.slice(0, 8) });
    return {
      opened: (hangUp) => { entry.hangUp = hangUp; },
      sound: (adts) => decoder.write(adts),
      closed: () => {
        decoder.end();
        log('ended', { recording: id.slice(0, 8) });
        if (live.get(id) === entry) { live.delete(id); onChange(id); }
      },
    };
  };

  const server = createServer((socket: Socket) => {
    socket.setTimeout(60_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    const silent = setTimeout(() => socket.destroy(), 15_000);
    socket.on('close', () => clearTimeout(silent));
    // The first byte tells RTMP (3) from an encrypted connection (22), so one open port serves both.
    socket.once('readable', () => {
      const first = socket.read(1) as Buffer | null;
      if (!first) return;
      clearTimeout(silent);
      socket.unshift(first);
      const publisher = { accept, log };
      if (first[0] === 3) receive(socket, publisher);
      else if (first[0] === 22 && tls) {
        // Read for every connection, so a renewed certificate is used without a restart.
        try { receive(new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ cert: readFileSync(tls.cert), key: readFileSync(tls.key) }) }), publisher); } catch (error) {
          log('certificate problem', { reason: (error as NodeJS.ErrnoException).code ?? 'unreadable' });
          socket.destroy();
        }
      } else socket.destroy();
    });
  });
  server.maxConnections = MAX_CONNECTIONS;

  const tidy = setInterval(() => {
    for (const [id, entry] of live) {
      void wanted(id).then((s) => { if (!s.wanted || (s.endedAt && Date.now() - s.endedAt > LINGER_MS)) entry.hangUp(); }, () => undefined);
    }
  }, 5000);

  return {
    server,
    /** The address and key for Teams; asking again gives the same key. */
    async credentials(sessionId: string) {
      const name = `${keyPrefix}streamkey:${sessionId}`;
      await redis.set(name, randomBytes(24).toString('base64url'), 'PX', KEY_MS, 'NX');
      const key = (await redis.get(name))!;
      await redis.set(keyName(key), sessionId, 'PX', KEY_MS);
      return { url, key };
    },
    /** Whether Teams is sending this meeting's sound right now. */
    live: (sessionId: string) => Date.now() - (live.get(sessionId)?.heardAt ?? 0) < STALE_MS,
    /** The recording was paused, resumed or ended. */
    setOpen(sessionId: string, open: boolean) { live.get(sessionId)?.listener.setOpen(open); },
    close() {
      clearInterval(tidy);
      for (const entry of live.values()) entry.hangUp();
      server.close();
    },
  };
}
export type Streams = ReturnType<typeof createStreams>;
