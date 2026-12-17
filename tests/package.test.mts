import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strToU8, zipSync, unzipSync } from 'fflate';
import { buildManifest, createArchive, validateArchive, validateManifest } from '../scripts/package-teams.mjs';

test('baseline and media both validate with exact permissions and stable distinct IDs', () => {
  const baseline = buildManifest();
  const media = buildManifest(undefined, 'media');
  assert.equal(baseline.id, buildManifest().id);
  assert.notEqual(baseline.id, media.id);
  assert.equal(baseline.permissions, undefined);
  assert.equal(baseline.devicePermissions, undefined);
  assert.deepEqual(media.devicePermissions, ['media']);
  validateManifest(baseline);
  validateManifest(media, 'media');
  assert.throws(() => validateManifest({ ...baseline, permissions: ['identity'] }));
  assert.throws(() => validateManifest({ ...baseline, bots: [] }));
  assert.throws(() => validateManifest({ ...baseline, validDomains: ['other.example.test'] }));
});

test('packager applies HTTPS origin and bare hostname to both tab routes and policies', () => {
  const manifest = buildManifest('https://lab.example.test:9443', 'media');
  assert.deepEqual(manifest.validDomains, ['lab.example.test']);
  assert.equal(manifest.staticTabs[0].contentUrl, 'https://lab.example.test:9443/teams/notes?variant=media');
  assert.equal(manifest.staticTabs[1].contentUrl, 'https://lab.example.test:9443/teams/notes?variant=media');
  assert.equal(buildManifest('https://lab.example.test:9443').configurableTabs[0].configurationUrl, 'https://lab.example.test:9443/teams/configure');
  assert.equal(manifest.developer.privacyUrl, 'https://lab.example.test:9443/privacy.html');
  for (const value of ['http://localhost:5173', 'https://lab.example.test/path', 'https://a:b@lab.example.test', 'https://lab.example.test?x=1']) {
    assert.throws(() => buildManifest(value));
  }
});

test('archive verifies root contents, image dimensions, and packaged manifest schema', () => {
  const archive = createArchive(buildManifest(), 'baseline');
  validateArchive(archive, 'baseline');
  assert.throws(() => validateArchive(archive, 'media'));
  const files = unzipSync(archive);
  assert.throws(() => validateArchive(zipSync({ ...files, 'extra.txt': strToU8('extra') }), 'baseline'));
  assert.throws(() => validateArchive(zipSync({ ...files, 'outline.png': files['color.png'] }), 'baseline'));
});

test('an Entra client id adds Teams SSO (webApplicationInfo) with an api:// resource on the app origin', () => {
  const clientId = '22222222-2222-4222-8222-222222222222';
  const manifest = buildManifest('https://notes.example.test', 'media', { entraClientId: clientId });
  assert.deepEqual(manifest.webApplicationInfo, { id: clientId, resource: `api://notes.example.test/${clientId}` });
  validateManifest(manifest, 'media');
  validateArchive(createArchive(manifest, 'media'), 'media');
  assert.equal(buildManifest('https://notes.example.test', 'media').webApplicationInfo, undefined);
  assert.throws(() => buildManifest('https://notes.example.test', 'media', { entraClientId: 'not-a-guid' }), /GUID/);
});

test('media declares the notes panel as a static meeting tab so an admin policy can add it without a dialog', () => {
  const media = buildManifest(undefined, 'media');
  assert.equal(media.configurableTabs, undefined, 'Setup policies reject custom apps with configurable tabs');
  const notes = media.staticTabs.find((tab: { entityId: string }) => tab.entityId === 'toplanti-notlari');
  assert.equal(notes.name, 'Toplantı Notları');
  assert.deepEqual(notes.scopes, ['groupChat']);
  assert.deepEqual(notes.context, ['meetingChatTab', 'meetingDetailsTab', 'meetingSidePanel']);
  validateManifest(media, 'media');
  assert.equal(buildManifest().staticTabs.length, 1);
  assert.equal(buildManifest().configurableTabs.length, 1);
});

test('the media sidebar tab opens the notes panel; baseline keeps the diagnostics tab', () => {
  const [personal] = buildManifest(undefined, 'media').staticTabs;
  assert.deepEqual(personal.scopes, ['personal']);
  assert.equal(personal.name, 'Toplantı Notları');
  assert.equal(new URL(personal.contentUrl).pathname, '/teams/notes');
  assert.equal(new URL(buildManifest().staticTabs[0].contentUrl).pathname, '/teams/personal');
});

test('media asks only for the speaking signal and the meeting title; baseline asks for nothing', () => {
  const media = buildManifest(undefined, 'media');
  assert.deepEqual(media.authorization, { permissions: { resourceSpecific: [
    { name: 'OnlineMeetingIncomingAudio.Detect.Chat', type: 'Delegated' }, { name: 'OnlineMeeting.ReadBasic.Chat', type: 'Delegated' },
  ] } });
  validateManifest(media, 'media');
  assert.throws(() => validateManifest({ ...media, authorization: { permissions: { resourceSpecific: [{ name: 'ChatMessage.Read.Chat', type: 'Delegated' }] } } }, 'media'));
  assert.equal(buildManifest().authorization, undefined);
  assert.deepEqual(media.meetingExtensionDefinition, { supportsStreaming: true });
  assert.throws(() => validateManifest({ ...media, meetingExtensionDefinition: { supportsStreaming: true, supportsAnonymousGuestUsers: true } }, 'media'));
  assert.equal(buildManifest().meetingExtensionDefinition, undefined);
});
