import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Aac, ChunkReader, readAmf, writeAmf, writeMessage } from '../server/rtmp.ts';

test('commands survive writing and reading', () => {
  const values = ['connect', 1, { app: 'live', ok: true, none: null }, null];
  assert.deepEqual(JSON.parse(JSON.stringify(readAmf(writeAmf(...values)))), values);
});

test('messages are put together however the bytes arrive', () => {
  const body = Buffer.from(Array.from({ length: 700 }, (_, i) => i & 255));
  const bytes = Buffer.concat([writeMessage(4, 8, 1, body, 40), writeMessage(5, 9, 1, body.subarray(0, 10), 60)]);
  for (const step of [1, 7, 128, bytes.length]) {
    const reader = new ChunkReader();
    const got = [];
    for (let at = 0; at < bytes.length; at += step) got.push(...reader.push(bytes.subarray(at, at + step)));
    assert.deepEqual(got.map(m => [m.type, m.time, m.body.length]), [[8, 40, 700], [9, 60, 10]]);
    assert.deepEqual(got[0].body, body);
  }
});

test('short headers add to the time, and the chunk size can change', () => {
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  const reader = new ChunkReader();
  const got = reader.push(Buffer.concat([
    writeMessage(2, 1, 0, size),
    writeMessage(4, 8, 1, Buffer.alloc(300), 100, 4096),
    Buffer.from([0x40 | 4, 0, 0, 20, 0, 0, 2, 8]), Buffer.from([1, 2]), // same stream, 20 ms later, 2 bytes
    Buffer.from([0xc0 | 4]), Buffer.from([3, 4]), // same again
  ]));
  assert.deepEqual(got.slice(1).map(m => [m.time, m.body.length]), [[100, 300], [120, 2], [140, 2]]);
});

test('a message that is too large is refused', () => {
  assert.throws(() => new ChunkReader().push(Buffer.from([4, 0, 0, 0, 0xff, 0xff, 0xff, 8, 1, 0, 0, 0])), /too large/);
});

test('AAC gets a header that states its length', () => {
  const aac = new Aac();
  assert.equal(aac.take(Buffer.from([0xaf, 1, 9, 9])), undefined); // no settings yet
  assert.equal(aac.take(Buffer.from([0xaf, 0, 0x11, 0x90])), undefined); // AAC-LC, 48 kHz, stereo
  const frame = aac.take(Buffer.from([0xaf, 1, 1, 2, 3]))!;
  assert.deepEqual([...frame], [0xff, 0xf1, 0x4c, 0x80, 1, 0x5f, 0xfc, 1, 2, 3]);
});
