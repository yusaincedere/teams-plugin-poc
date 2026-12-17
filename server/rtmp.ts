// The parts of RTMP (the protocol Teams streams meetings with) needed to receive one published stream:
// chunks, AMF0 commands and AAC audio. Pictures are read past and dropped.
import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';

export interface Message { type: number; stream: number; time: number; body: Buffer }

const MAX_MESSAGE = 8 * 1024 * 1024;

interface Chunk { time: number; delta: number; length: number; type: number; stream: number; extended: boolean; parts: Buffer[]; got: number }

/** Turns the bytes after the handshake into whole messages. */
export class ChunkReader {
  private data: Buffer = Buffer.alloc(0);
  private size = 128;
  private chunks = new Map<number, Chunk>();

  push(bytes: Buffer): Message[] {
    this.data = this.data.length ? Buffer.concat([this.data, bytes]) : bytes;
    const out: Message[] = [];
    for (let used = this.one(out); used > 0; used = this.one(out)) this.data = this.data.subarray(used);
    return out;
  }

  /** Reads one chunk if all of it has arrived; returns how many bytes it took. */
  private one(out: Message[]): number {
    const d = this.data;
    if (d.length < 1) return 0;
    const format = d[0] >> 6;
    let id = d[0] & 63;
    let at = 1;
    if (id === 0) { if (d.length < 2) return 0; id = 64 + d[1]; at = 2; }
    else if (id === 1) { if (d.length < 3) return 0; id = 64 + d[1] + d[2] * 256; at = 3; }
    const header = [11, 7, 3, 0][format];
    if (d.length < at + header) return 0;

    const old = this.chunks.get(id);
    if (!old && format !== 0) throw new Error('Chunk without a first header');
    const chunk: Chunk = old ? { ...old } : { time: 0, delta: 0, length: 0, type: 0, stream: 0, extended: false, parts: [], got: 0 };
    let stamp = chunk.delta;
    if (format < 3) { stamp = d.readUIntBE(at, 3); chunk.extended = stamp === 0xffffff; }
    if (format < 2) { chunk.length = d.readUIntBE(at + 3, 3); chunk.type = d[at + 6]; }
    if (format === 0) chunk.stream = d.readUInt32LE(at + 7);
    at += header;
    if (chunk.extended) {
      if (d.length < at + 4) return 0;
      if (format < 3) stamp = d.readUInt32BE(at);
      at += 4;
    }
    if (chunk.length > MAX_MESSAGE) throw new Error('Message too large');
    const want = Math.min(this.size, chunk.length - chunk.got);
    if (d.length < at + want) return 0;

    if (chunk.got === 0) {
      if (format === 0) { chunk.time = stamp; chunk.delta = 0; }
      else { chunk.delta = stamp; chunk.time = (chunk.time + stamp) >>> 0; }
    }
    chunk.parts = [...chunk.parts, Buffer.from(d.subarray(at, at + want))];
    chunk.got += want;
    if (chunk.got >= chunk.length) {
      const body = Buffer.concat(chunk.parts);
      chunk.parts = [];
      chunk.got = 0;
      if (chunk.type === 1 && body.length >= 4) this.size = Math.max(1, body.readUInt32BE(0) & 0x7fffffff);
      out.push({ type: chunk.type, stream: chunk.stream, time: chunk.time, body });
    }
    this.chunks.set(id, chunk);
    return at + want;
  }
}

/** Writes one message, cut into chunks of `size`. */
export function writeMessage(id: number, type: number, stream: number, body: Buffer, time = 0, size = 128): Buffer {
  const head = Buffer.alloc(12);
  head[0] = id;
  head.writeUIntBE(time, 1, 3);
  head.writeUIntBE(body.length, 4, 3);
  head[7] = type;
  head.writeUInt32LE(stream, 8);
  const parts = [head, body.subarray(0, size)];
  for (let at = size; at < body.length; at += size) parts.push(Buffer.from([0xc0 | id]), body.subarray(at, at + size));
  return Buffer.concat(parts);
}

export type Amf = number | boolean | string | null | { [key: string]: Amf };

export function readAmf(d: Buffer): Amf[] {
  let at = 0;
  let depth = 0;
  const text = (): string => { const n = d.readUInt16BE(at); at += 2 + n; return d.toString('utf8', at - n, at); };
  const fields = (): { [key: string]: Amf } => {
    const out: { [key: string]: Amf } = Object.create(null) as { [key: string]: Amf };
    for (;;) {
      const key = text();
      if (key === '' && d[at] === 9) { at++; return out; }
      out[key] = value();
    }
  };
  const value = (): Amf => {
    const kind = d.readUInt8(at++);
    if (kind === 0) { at += 8; return d.readDoubleBE(at - 8); }
    if (kind === 1) return d.readUInt8(at++) !== 0;
    if (kind === 2) return text();
    if (kind === 3 || kind === 8) {
      if (++depth > 8) throw new Error('AMF nested too deeply');
      if (kind === 8) at += 4;
      const out = fields();
      depth--;
      return out;
    }
    if (kind === 5 || kind === 6) return null;
    throw new Error(`Unknown AMF kind ${kind}`);
  };
  const out: Amf[] = [];
  while (at < d.length) out.push(value());
  return out;
}

export function writeAmf(...values: Amf[]): Buffer {
  const text = (s: string): Buffer => { const b = Buffer.from(s); const n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
  const one = (v: Amf): Buffer => {
    if (v === null) return Buffer.from([5]);
    if (typeof v === 'number') { const b = Buffer.alloc(9); b.writeDoubleBE(v, 1); return b; }
    if (typeof v === 'boolean') return Buffer.from([1, v ? 1 : 0]);
    if (typeof v === 'string') return Buffer.concat([Buffer.from([2]), text(v)]);
    return Buffer.concat([Buffer.from([3]), ...Object.entries(v).flatMap(([k, x]) => [text(k), one(x)]), Buffer.from([0, 0, 9])]);
  };
  return Buffer.concat(values.map(one));
}

/** Gives RTMP's AAC messages the header (ADTS) that decoders expect. */
export class Aac {
  private config: { profile: number; rate: number; channels: number } | undefined;

  get sampleRate() { return [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8000][this.config?.rate ?? 3] ?? 48_000; }

  /** One piece of sound with its header, or undefined when the message holds no sound. */
  take(body: Buffer): Buffer | undefined {
    if (body.length < 2 || body[0] >> 4 !== 10) return undefined;
    if (body[1] === 0) {
      if (body.length >= 4) this.config = { profile: body[2] >> 3, rate: ((body[2] & 7) << 1) | (body[3] >> 7), channels: (body[3] >> 3) & 15 };
      return undefined;
    }
    if (!this.config) return undefined;
    const sound = body.subarray(2);
    const { profile, rate, channels } = this.config;
    const n = sound.length + 7;
    return Buffer.concat([Buffer.from([
      0xff, 0xf1, ((profile - 1) << 6) | (rate << 2) | (channels >> 2),
      ((channels & 3) << 6) | (n >> 11), (n >> 3) & 255, ((n & 7) << 5) | 31, 0xfc,
    ]), sound]);
  }
}

export interface Publisher {
  /** Whether this key may stream now; resolves to the receiver of its sound. */
  accept: (key: string) => Promise<Sink | undefined>;
  log?: (event: string, more?: object) => void;
}
export interface Sink {
  sound: (adts: Buffer, streamMs: number, sampleRate: number) => void;
  /** The sender went away. */
  closed: () => void;
  /** Gives the sink a way to hang up. */
  opened?: (hangUp: () => void) => void;
}

/** Strangers who don't show a valid key are dropped after this. */
const KEY_WITHIN_MS = 15_000;

/** Speaks RTMP with one sender, from the first byte until it hangs up. */
export function receive(socket: Duplex, { accept, log = () => undefined }: Publisher) {
  const reader = new ChunkReader();
  const aac = new Aac();
  let before: Buffer = Buffer.alloc(0);
  let stage: 'hello' | 'ack' | 'open' = 'hello';
  let asked = false;
  let sink: Sink | undefined;
  let total = 0;
  let acked = 0;
  const odd = new Set<number>();
  const impatient = setTimeout(() => { if (!sink) socket.destroy(); }, KEY_WITHIN_MS);

  const command = (stream: number, ...values: Amf[]) => { socket.write(writeMessage(3, 20, stream, writeAmf(...values))); };
  const number = (type: number, n: number, ...extra: number[]) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    socket.write(writeMessage(2, type, 0, Buffer.concat([b, Buffer.from(extra)])));
  };

  const publish = async (given: Amf | undefined) => {
    if (asked) return;
    asked = true;
    // Some senders add "?..." after the key.
    const found = typeof given === 'string' ? await accept(given.split('?')[0]).catch(() => undefined) : undefined;
    if (!found) { log('refused'); socket.destroy(); return; }
    if (socket.destroyed) { found.closed(); return; }
    sink = found;
    sink.opened?.(() => { socket.destroy(); });
    socket.write(writeMessage(2, 4, 0, Buffer.from([0, 0, 0, 0, 0, 1])));
    command(1, 'onStatus', 0, null, { level: 'status', code: 'NetStream.Publish.Start', description: 'Publishing' });
  };

  const handle = (m: Message) => {
    if (m.type === 20 || m.type === 17) {
      const [name, id, , first] = readAmf(m.type === 17 ? m.body.subarray(1) : m.body);
      const call = typeof id === 'number' ? id : 0;
      if (name === 'connect') {
        number(5, 2_500_000);
        number(6, 2_500_000, 2);
        command(0, '_result', call, { fmsVer: 'FMS/3,0,1,123', capabilities: 31 }, { level: 'status', code: 'NetConnection.Connect.Success', description: 'Connected', objectEncoding: 0 });
      } else if (name === 'createStream') command(0, '_result', call, null, 1);
      else if (name === 'releaseStream' || name === 'FCPublish') command(0, '_result', call, null, null);
      else if (name === 'publish') void publish(first);
      else if (name === 'deleteStream' && sink) socket.end();
    } else if (m.type === 8 && m.body.length) {
      const bytes = aac.take(m.body); // also before the key is checked: the first message says how the rest is packed
      if (bytes) sink?.sound(bytes, m.time, aac.sampleRate);
      const format = m.body[0] >> 4;
      if (format !== 10 && !odd.has(format)) { odd.add(format); log('unknown sound format', { format }); }
    }
  };

  socket.on('data', (bytes: Buffer) => {
    try {
      total += bytes.length;
      let rest = bytes;
      if (stage !== 'open') {
        before = Buffer.concat([before, bytes]);
        if (stage === 'hello') {
          if (before[0] !== 3) { socket.destroy(); return; }
          if (before.length < 1537) return;
          const mine = randomBytes(1536);
          mine.fill(0, 0, 8);
          socket.write(Buffer.concat([Buffer.from([3]), mine, before.subarray(1, 1537)]));
          before = before.subarray(1537);
          stage = 'ack';
        }
        if (before.length < 1536) return;
        rest = before.subarray(1536);
        before = Buffer.alloc(0);
        stage = 'open';
      }
      for (const m of reader.push(rest)) handle(m);
      if (total - acked > 1_000_000) { acked = total; number(3, total >>> 0); }
    } catch (error) {
      log('bad data', { reason: error instanceof Error ? error.message : 'unknown' });
      socket.destroy();
    }
  });
  socket.on('error', () => socket.destroy());
  socket.on('close', () => { clearTimeout(impatient); sink?.closed(); sink = undefined; });
}
