// End-to-end check against a running local stack (see docs/deployment.md, "Local development").
// Two browser participants share one test meeting; both fake microphones play the same
// speech file, so every sentence reaches two laptops and duplicate removal must keep one copy.
//   node scripts/e2e-notes.mjs /path/to/speech.wav [seconds]
import { chromium } from '@playwright/test';

const [audio, seconds = '40'] = process.argv.slice(2);
if (!audio) throw new Error('Usage: node scripts/e2e-notes.mjs speech.wav [seconds]');
const base = process.env.NOTES_E2E_URL ?? 'http://localhost:5173';
const browser = await chromium.launch({
  executablePath: process.env.POC_CHROME_PATH,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${audio}`],
});
const meeting = `e2e-${Date.now()}`;
const open = async (name) => {
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log(`[${name} ${m.type()}] ${m.text()}`); });
  await page.goto(`${base}/teams/notes?meeting=${meeting}&as=${encodeURIComponent(name)}`);
  return page;
};

const host = await open('Ayşe');
await host.getByLabel('Toplantıya özel terimler (isteğe bağlı)').fill('Kafka, Ödeme Servisi');
await host.getByText('Katılımcıları seslerinin').click();
await host.getByRole('button', { name: 'Yetkilendir ve başlat' }).click();
await host.getByText('Dinleniyor').waitFor({ timeout: 15_000 });

const guest = await open('Mehmet');
await guest.getByText('Bu toplantı belgeleniyor').waitFor();
await guest.getByText('Sesimin bu toplantı için').click();
await guest.getByRole('button', { name: 'Onayla ve katıl' }).click();
await guest.getByText('Dinleniyor').waitFor({ timeout: 15_000 });
const fallback = await host.getByText('Konuşma algılayıcı yüklenemedi').count();
console.log(`speech detection: ${fallback ? 'FALLBACK (loudness)' : 'Silero VAD'}`);

await host.waitForTimeout(Number(seconds) * 1000);
await host.getByRole('button', { name: '■ Kaydı bitir' }).click();
await host.getByRole('tab', { name: 'Transkript' }).click();
await host.waitForTimeout(3000);
const lines = await host.locator('.notes-transcript li').allInnerTexts();
console.log('--- transcript ---');
for (const line of lines) if (line.trim()) console.log(line.replace(/\n+/g, ' | '));
await browser.close();
