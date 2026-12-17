// The summary as an A4 PDF.
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { SummaryContent } from './summaryCore.ts';

const font = (name: string) => fileURLToPath(import.meta.resolve(`dejavu-fonts-ttf/ttf/${name}.ttf`)); // the built-in PDF fonts lack ğ, ş and ı
const REGULAR = font('DejaVuSans');
const BOLD = font('DejaVuSans-Bold');
const INK = '#17212b', MUTED = '#5a6772', ACCENT = '#0b6478', LINE = '#dce2e6';
const MARGIN = 56;

export async function summaryPdf({ title, startedAt, minutes }: { title: string; startedAt: string; minutes: number }, s: SummaryContent): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: 72 }, bufferPages: true, font: REGULAR, lang: 'tr-TR', info: { Title: `${title} toplantı özeti` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('data', (c: Buffer) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const width = doc.page.width - 2 * MARGIN;
  const room = (height: number) => { if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage(); };

  const date = new Date(startedAt).toLocaleString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });
  doc.font(BOLD).fontSize(18).fillColor(INK).text(title, { lineGap: 2 });
  doc.font(REGULAR).fontSize(9.5).fillColor(MUTED).text(minutes > 0 ? `${date}, ${minutes} dakika` : date, { paragraphGap: 14 });
  doc.fontSize(11.5).fillColor(INK).text(s.overview, { lineGap: 4 });

  function section(heading: string, lines: Array<{ text: string; note?: string }>) {
    if (!lines.length) return;
    doc.y += 18;
    doc.font(BOLD).fontSize(11.5);
    room(60); // a heading never stands alone at the bottom of a page
    doc.fillColor(ACCENT).text(heading, MARGIN, doc.y, { width, paragraphGap: 5 });
    for (const { text, note } of lines) {
      const whole = note ? `${text} (${note})` : text;
      doc.font(REGULAR).fontSize(10.5);
      room(Math.min(200, doc.heightOfString(whole, { width: width - 14, lineGap: 3 })));
      doc.circle(MARGIN + 3, doc.y + 6.5, 1.7).fill(MUTED);
      doc.fillColor(INK).text(whole, MARGIN + 14, doc.y, { width: width - 14, lineGap: 3, paragraphGap: 4 });
    }
    doc.x = MARGIN;
  }
  section('Kararlar', s.decisions.map((text) => ({ text })));
  section('Yapılacaklar', s.actions.map(({ task, due }) => ({ text: task, note: due })));
  for (const topic of s.topics) section(topic.title, topic.points.map((text) => ({ text })));
  section('Açık sorular', s.questions.map((text) => ({ text })));

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // writing in the margin must not start a new page
    const y = doc.page.height - 50;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.font(REGULAR).fontSize(8).fillColor(MUTED).text('Yapay zekâ yazdı, hata yapabilir.', MARGIN, y + 8, { width, lineBreak: false });
    if (count > 1) doc.text(`${i + 1} / ${count}`, MARGIN, y + 8, { width, align: 'right' });
  }
  doc.end();
  return done;
}
