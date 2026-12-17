import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StreamError, streamErrorText } from '../src/notes/streamError.ts';

test('a reason Teams gives as a code is explained', () => {
  const text = streamErrorText(new StreamError({ errorCode: 501, message: 'startLiveStreaming failed' }, { isStreaming: false, error: { code: 'UnsupportedUserMeetingRole', message: 'Live streaming not supported' } }));
  assert.match(text, /düzenleyicisi olarak görmüyor/);
  assert.doesNotMatch(text, /501|startLiveStreaming/);
});

test("an unknown reason shows Teams' own words once", () => {
  const text = streamErrorText(new StreamError({ errorCode: 501, message: 'Bad url' }, { isStreaming: false, error: { code: 'IngestionFailure', message: 'Bad url' } }));
  assert.match(text, /Teams'in açıklaması: 501, IngestionFailure, Bad url$/);
});

test('saying no to the question, and other failures', () => {
  assert.match(streamErrorText(new StreamError({ errorCode: 1000, message: 'Permission denied by user' })), /izin verilmedi/);
  assert.match(streamErrorText(new StreamError({ errorCode: 501 })), /açıklaması: 501$/);
  assert.doesNotMatch(streamErrorText(new TypeError('fetch failed')), /fetch/);
});
