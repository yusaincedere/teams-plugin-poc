import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    labCalls: number;
    labStops: string[];
    resolveLabPicker: () => void;
  }
}

test('narrow panel renders with CSP, export, and mock separation', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => { if (message.text().includes('Content Security Policy')) pageErrors.push(message.text()); });
  await page.setViewportSize({ width: 300, height: 680 });
  const response = await page.goto('/teams/personal');
  expect(response?.headers()['content-security-policy']).toContain('https://*.cloud.microsoft');
  expect(response?.headers()['x-frame-options']).toBeUndefined();
  await expect(page.getByRole('heading', { name: 'Teams Tab Lab' })).toBeVisible();
  await expect(page.getByText('NOT RUN IN TEAMS', { exact: true })).toBeVisible();
  expect(await page.locator('main').evaluate((element) => getComputedStyle(element).paddingLeft)).toBe('10px');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(300);
  await expect(page.getByRole('button', { name: 'Test display audio' })).toBeDisabled();
  await page.getByRole('button', { name: 'Run passive probe' }).click();
  await expect(page.getByText('API and permission observations')).toBeVisible();
  const [report] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download JSON' }).click()]);
  expect(report.suggestedFilename()).toBe('teams-lab-evidence.json');
  await page.goto('/teams/meeting?mock=1');
  await expect(page.getByText('SYNTHETIC MOCK · NOT RUN IN TEAMS')).toBeVisible();
  expect(await page.locator('pre').textContent()).toContain('[redacted]');
  expect(await page.locator('pre').textContent()).not.toContain('synthetic-meeting');
  await page.getByText('Everyone involved agreed').click();
  await expect(page.getByRole('button', { name: 'Test display audio' })).toBeDisabled();
  expect(pageErrors).toEqual([]);
});

test('meeting setup route requires a Teams configuration frame', async ({ page }) => {
  await page.goto('/teams/configure?variant=media');
  await expect(page.getByRole('heading', { name: 'Meeting configuration' })).toBeVisible();
  await expect(page.getByText('Open this route from Add app in a Teams meeting to configure the tab.')).toBeVisible();
  await expect(page.getByText('Package variant: media')).toBeVisible();
});

test('browser preview records denied and cancelled capture with no fabricated success', async ({ page }) => {
  await page.addInitScript(() => {
    window.labCalls = 0;
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: () => {
      window.labCalls++;
      return Promise.reject(new DOMException('Synthetic permission denied', 'NotAllowedError'));
    } });
  });
  await page.goto('/teams/meeting');
  expect(await page.evaluate(() => window.labCalls)).toBe(0);
  await page.getByText('Everyone involved agreed').click();
  await page.getByRole('button', { name: 'Test display audio' }).click();
  await expect(page.getByText('NotAllowedError: Synthetic permission denied')).toBeVisible();
  await expect(page.getByRole('row', { name: /B03/ })).toContainText('DENIED');
  await expect(page.getByRole('button', { name: 'Stop capture' })).toBeDisabled();
  expect(await page.evaluate(() => window.labCalls)).toBe(1);
});

test('display picker returns audio and video, releases video, then stops remaining audio', async ({ page }) => {
  await page.addInitScript(() => {
    window.labStops = [];
    class Track extends EventTarget {
      readyState = 'live';
      muted = false;
      constructor(readonly kind: 'audio' | 'video') { super(); }
      getSettings() { return this.kind === 'video' ? { displaySurface: 'window' } : { channelCount: 2 }; }
      stop() { this.readyState = 'ended'; window.labStops.push(this.kind); }
    }
    class FakeStream {
      constructor(private readonly tracks: Track[] = []) {}
      getTracks() { return this.tracks; }
      getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
      getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
    }
    Object.defineProperty(window, 'MediaStream', { value: FakeStream });
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: () => new Promise((resolve) => {
      window.resolveLabPicker = () => resolve(new FakeStream([new Track('audio'), new Track('video')]));
    }) });
  });
  await page.goto('/teams/meeting');
  await page.getByText('Everyone involved agreed').click();
  await page.getByRole('button', { name: 'Test display audio' }).click();
  await page.evaluate(() => window.resolveLabPicker());
  await expect(page.getByRole('row', { name: /B03/ })).toContainText('INCONCLUSIVE');
  expect(await page.evaluate(() => window.labStops)).toEqual(['video']);
  await expect(page.getByText('1 live audio · 0 live display')).toBeVisible();
  await page.getByRole('button', { name: 'Stop and clear test data' }).click();
  expect(await page.evaluate(() => window.labStops)).toEqual(['video', 'audio']);
  await expect(page.getByRole('button', { name: 'Test display audio' })).toBeDisabled();
  await expect(page.getByRole('row', { name: /B03/ })).toContainText('NOT_RUN');
});
