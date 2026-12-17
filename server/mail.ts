// The summary as a mail draft (.eml) that Outlook opens ready to send, with the PDF attached. No I/O, and nothing is sent from here.
import { createHash } from 'node:crypto';

const base64 = (data: Buffer) => data.toString('base64').replace(/.{76}/g, '$&\r\n').trimEnd();
/** Header text with Turkish letters, split so no line gets too long and no letter is cut in half. */
function encoded(text: string) {
  const parts = [''];
  for (const letter of text) if (Buffer.byteLength(parts.at(-1)! + letter) > 42) parts.push(letter); else parts[parts.length - 1] += letter;
  return parts.map((p) => `=?UTF-8?B?${Buffer.from(p).toString('base64')}?=`).join('\r\n ');
}

export function draftFile({ to, title, pdf }: { to: string[]; title: string; pdf: Buffer }) {
  const people = to.filter((a) => /^[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+$/.test(a));
  const boundary = `notes-${createHash('sha256').update(pdf).digest('hex').slice(0, 32)}`;
  return [
    'X-Unsent: 1', // Outlook: open as a draft, not as a received message
    ...(people.length ? [`To: ${people.join(',\r\n ')}`] : []),
    `Subject: ${encoded(`Toplantı özeti: ${title}`)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(Buffer.from(`Merhaba,\r\n\r\n“${title}” toplantısının özeti ektedir.\r\n`)),
    `--${boundary}`,
    'Content-Type: application/pdf; name="toplanti-ozeti.pdf"',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="toplanti-ozeti.pdf"',
    '',
    base64(pdf),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}
