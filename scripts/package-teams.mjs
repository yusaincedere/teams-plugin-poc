import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

const project = new URL('../', import.meta.url);
const path = (relative) => new URL(relative, project);
const read = (name) => readFileSync(path(name));
const json = (name) => JSON.parse(read(name).toString());
const template = json('appPackage/manifest.template.json');
const ids = json('appPackage/ids.json');
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const schemaValidate = ajv.compile(json('appPackage/MicrosoftTeams.schema.json'));

function httpsOrigin(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS origin with no credentials, path, query or fragment.');
  }
  return url;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildManifest(origin = 'https://localhost:5173', variant = 'baseline', { entraClientId } = {}) {
  assert.ok(variant === 'baseline' || variant === 'media', 'Unknown package variant');
  const base = httpsOrigin(origin);
  const manifest = structuredClone(template);
  manifest.version = json('package.json').version;
  manifest.id = ids[variant];
  manifest.validDomains = [base.hostname];
  for (const [key, value] of Object.entries(manifest.developer)) {
    if (key.endsWith('Url')) manifest.developer[key] = new URL(new URL(value).pathname, base).href;
  }
  const personal = new URL('/teams/personal', base);
  if (variant === 'media') {
    manifest.name.short = 'Teams Lab Media';
    manifest.name.full = 'Teams Tab Feasibility Lab Media Experiment';
    manifest.description.full += ' Experimental device media declaration. Runtime uses the microphone only for the microphone probe.';
    manifest.devicePermissions = ['media'];
    // Lets the panel ask Teams whether someone is speaking (yes/no only, never audio).
    manifest.authorization = { permissions: { resourceSpecific: [
      { name: 'OnlineMeetingIncomingAudio.Detect.Chat', type: 'Delegated' }, // whether someone is speaking
      { name: 'OnlineMeeting.ReadBasic.Chat', type: 'Delegated' }, // the meeting's title
    ] } };
    // Lets the panel ask Teams to stream the meeting's sound to our server; the organizer confirms it every time.
    manifest.meetingExtensionDefinition = { supportsStreaming: true };
    const notes = new URL('/teams/notes', base);
    notes.searchParams.set('variant', 'media');
    // App setup policies can't add custom apps with configurable tabs, so the notes panel is a
    // static meeting tab: no setup dialog, and an admin can pin it for meetings.
    delete manifest.configurableTabs;
    const tab = { name: 'Toplantı Notları', contentUrl: notes.href, websiteUrl: notes.href };
    manifest.staticTabs = [
      { entityId: 'toplanti-notlari-kisisel', ...tab, scopes: ['personal'] },
      { entityId: 'toplanti-notlari', ...tab, scopes: ['groupChat'], context: ['meetingChatTab', 'meetingDetailsTab', 'meetingSidePanel'] },
    ];
  } else {
    manifest.staticTabs[0].contentUrl = personal.href;
    manifest.staticTabs[0].websiteUrl = personal.href;
    manifest.configurableTabs[0].configurationUrl = new URL('/teams/configure', base).href;
  }
  if (entraClientId !== undefined) {
    assert.ok(GUID.test(entraClientId), 'The Entra client id must be a GUID.');
    // Teams SSO: the tab can request a token for this app registration.
    manifest.webApplicationInfo = { id: entraClientId, resource: `api://${base.host}/${entraClientId}` };
  }
  return manifest;
}

export function validateManifest(manifest, variant = 'baseline') {
  assert.ok(schemaValidate(manifest), ajv.errorsText(schemaValidate.errors));
  assert.ok(variant === 'baseline' || variant === 'media', 'Unknown package variant');
  const allowed = ['$schema', 'manifestVersion', 'version', 'id', 'developer', 'name', 'description', 'icons', 'accentColor', 'staticTabs', 'validDomains'];
  allowed.push(...(variant === 'media' ? ['devicePermissions', 'authorization', 'meetingExtensionDefinition'] : ['configurableTabs']));
  if (manifest.webApplicationInfo) allowed.push('webApplicationInfo');
  assert.deepEqual(Object.keys(manifest).sort(), allowed.sort(), 'Unexpected manifest capability or permission');
  assert.equal(manifest.id, ids[variant]);
  assert.notEqual(ids.baseline, ids.media);
  assert.equal(manifest.manifestVersion, template.manifestVersion);
  assert.equal(manifest.$schema, template.$schema);
  assert.deepEqual(manifest.devicePermissions, variant === 'media' ? ['media'] : undefined);
  assert.deepEqual(manifest.icons, template.icons);
  const [staticTab] = manifest.staticTabs;
  assert.deepEqual(staticTab.scopes, ['personal']);
  const meetingTabs = variant === 'media' ? manifest.staticTabs.slice(1) : manifest.configurableTabs;
  assert.equal(manifest.staticTabs.length, variant === 'media' ? 2 : 1);
  assert.equal(meetingTabs.length, 1);
  assert.deepEqual(meetingTabs[0].scopes, ['groupChat']);
  assert.deepEqual(meetingTabs[0].context, ['meetingChatTab', 'meetingDetailsTab', 'meetingSidePanel']);
  const origin = new URL(staticTab.contentUrl).origin;
  assert.deepEqual(buildManifest(origin, variant, { entraClientId: manifest.webApplicationInfo?.id }), manifest, 'Manifest URLs, domains or tab declarations differ from the generated package');
}

function checkPng(bytes, size) {
  const buffer = Buffer.from(bytes);
  assert.equal(buffer.readBigUInt64BE(0), 0x89504e470d0a1a0an);
  assert.equal(buffer.toString('ascii', 12, 16), 'IHDR');
  assert.equal(buffer.readUInt32BE(16), size);
  assert.equal(buffer.readUInt32BE(20), size);
}

export function validateArchive(archive, variant) {
  const files = unzipSync(archive);
  assert.deepEqual(Object.keys(files).sort(), ['color.png', 'manifest.json', 'outline.png']);
  checkPng(files['color.png'], 192);
  checkPng(files['outline.png'], 32);
  validateManifest(JSON.parse(strFromU8(files['manifest.json'])), variant);
}

export function createArchive(manifest, variant) {
  validateManifest(manifest, variant);
  const files = {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2) + '\n'),
    'color.png': read('appPackage/color.png'),
    'outline.png': read('appPackage/outline.png'),
  };
  const archive = zipSync(files, { mtime: new Date(2026, 0, 1) });
  validateArchive(archive, variant);
  return archive;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let origin;
  let variant = 'baseline';
  let entraClientId = process.env.ENTRA_CLIENT_ID || undefined;
  for (const arg of args) {
    if (arg === '--media') variant = 'media';
    else if (arg.startsWith('--entra-client-id=')) entraClientId = arg.slice('--entra-client-id='.length);
    else if (arg.startsWith('--origin=') && origin === undefined) origin = arg.slice('--origin='.length);
    else throw new Error(`Unknown argument: ${arg}. Use --origin=https://localhost:5173, --media or --entra-client-id=<guid>.`);
  }
  const manifest = buildManifest(origin, variant, { entraClientId });
  const archive = createArchive(manifest, variant);
  const output = `dist/teams-plugin-poc${variant === 'media' ? '-media' : ''}.zip`;
  mkdirSync(path('dist'), { recursive: true });
  writeFileSync(path(output), archive);
  console.log(`Validated Teams manifest ${manifest.manifestVersion} and archive root: ${output}`);
  console.log(`Origin ${new URL(manifest.staticTabs[0].contentUrl).origin} · device permissions: ${manifest.devicePermissions?.join(', ') ?? 'none'} · SSO: ${manifest.webApplicationInfo?.resource ?? 'not configured'}`);
}
