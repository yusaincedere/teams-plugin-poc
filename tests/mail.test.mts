import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftFile } from '../server/mail.ts';
import { summaryPdf } from '../server/pdf.ts';
import type { SummaryContent } from '../server/summaryCore.ts';

const content: SummaryContent = {
  overview: 'Ödeme servisinin geçişi ığüşöçİ konuşuldu.', decisions: ['Geçiş ayın yirmisinden sonra.'],
  actions: [{ task: 'Destek ekibine haber vermek', due: 'perşembe' }], topics: [{ title: 'Riskler', points: ['İade kayıtları ayrı.'] }], questions: ['Ne zaman?'],
};
const meeting = { title: 'Ödeme Planı', startedAt: '2026-12-16T09:00:00.000Z', minutes: 42 };

test('the summary becomes a PDF, as many pages as it needs', async () => {
  const pages = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type \/Page\b/g)!.length;
  const short = await summaryPdf(meeting, content);
  assert.equal(short.subarray(0, 5).toString(), '%PDF-');
  assert.equal(pages(short), 1);
  assert.ok(pages(await summaryPdf(meeting, { ...content, topics: Array.from({ length: 40 }, () => content.topics[0]) })) > 1);
});

test('the mail draft opens ready to send, with the attendees and the PDF', () => {
  const pdf = Buffer.from('%PDF-1.7 örnek');
  const draft = draftFile({ to: ['a@x.test', 'b@x.test'], title: 'Ödeme Planı '.repeat(8).trim(), pdf });
  const [head, body] = [draft.slice(0, draft.indexOf('\r\n\r\n')), draft.slice(draft.indexOf('\r\n\r\n'))];
  assert.match(head, /^X-Unsent: 1$/m);
  assert.match(head, /^To: a@x\.test,\r\n b@x\.test$/m);
  const subject = [...head.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((m) => Buffer.from(m[1], 'base64').toString()).join('');
  assert.equal(subject, `Toplantı özeti: ${'Ödeme Planı '.repeat(8).trim()}`);
  assert.match(body, /Content-Type: application\/pdf/);
  const attached = body.split('Content-Disposition: attachment')[1].split('\r\n\r\n')[1].split('\r\n--')[0];
  assert.deepEqual(Buffer.from(attached, 'base64'), pdf);
  assert.ok(draft.split('\r\n').every((l) => l.length <= 998 && !l.includes('\n')));
  assert.ok([...draft].every((c) => c.charCodeAt(0) < 128), 'plain ASCII on the wire');
});

test('an address cannot add headers to the draft, and without attendees it has no recipient', () => {
  const draft = draftFile({ to: ['a@x.test\r\nBcc: evil@x.test', 'ok@x.test', 'not an address'], title: 'A', pdf: Buffer.from('x') });
  assert.doesNotMatch(draft, /Bcc|not an address/);
  assert.match(draft, /^To: ok@x\.test$/m);
  assert.doesNotMatch(draftFile({ to: [], title: 'A', pdf: Buffer.from('x') }), /^To:/m);
});
