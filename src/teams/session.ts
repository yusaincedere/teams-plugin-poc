import { bounded, initializeHost } from './handshake';

type Sdk = typeof import('@microsoft/teams-js');
let sdk: Sdk | undefined;

function teams(): Sdk {
  if (!sdk) throw new Error('Teams SDK session unavailable.');
  return sdk;
}

export async function initializeTab() {
  const client = await bounded(() => import('@microsoft/teams-js'));
  const session = await initializeHost(client.app.initialize, client.app.getContext);
  sdk = client;
  return session;
}

export const refreshContext = () => bounded(teams().app.getContext);

/** Teams SSO token for this app (needs webApplicationInfo in the manifest and an Entra app registration). */
export const getAuthToken = () => teams().authentication.getAuthToken();

export function notifyReady() {
  const { app } = teams();
  app.notifyAppLoaded();
  return app.notifySuccess();
}

export function onThemeChange(handler: (theme: string) => void) {
  teams().app.registerOnThemeChangeHandler(handler);
}

/**
 * The meeting's title and times; needs the OnlineMeeting.ReadBasic.Chat permission in the app package.
 * TeamsJS ships this call but marks it as internal, so callers must cope with it failing.
 */
export function meetingDetails(done: Parameters<Sdk['meeting']['getMeetingDetails']>[0]) {
  teams().meeting.getMeetingDetails(done);
}

/** Reports whether anyone in the meeting is speaking; live meeting panels only, one handler at a time. */
export function onSpeakingChange(handler: Parameters<Sdk['meeting']['registerSpeakingStateChangeHandler']>[0]) {
  teams().meeting.registerSpeakingStateChangeHandler(handler);
}

/** Streaming the meeting's sound and picture to a server; needs supportsStreaming in the app package. Meeting panels only. */
export function liveStreaming() {
  const { meeting } = teams();
  return { start: meeting.requestStartLiveStreaming, stop: meeting.requestStopLiveStreaming, state: meeting.getLiveStreamState };
}

export function supported(check: () => boolean) {
  try { return check(); } catch { return false; }
}

export const pickerSupported = () => supported(() => teams().people.isSupported());
export const sharingSupported = () => supported(() => teams().sharing.isSupported());

export async function openPicker() {
  const selected = await teams().people.selectPeople({ singleSelect: true });
  return selected.map((person) => ({ objectId: Boolean(person.objectId), displayName: Boolean(person.displayName), email: Boolean(person.email) }));
}

export function openShareDialog() {
  return teams().sharing.shareWebContent({ content: [{ type: 'URL', url: 'https://example.com/', preview: false }] });
}

export function configureMeeting(origin: string, variant: string, onError: (error: unknown) => void, target: () => 'lab' | 'notes' = () => 'lab') {
  const { pages } = teams();
  const entityId = crypto.randomUUID();
  pages.config.registerOnSaveHandler((event) => {
    const notes = target() === 'notes';
    const meeting = new URL(notes ? '/teams/notes' : '/teams/meeting', origin);
    if (variant === 'media') meeting.searchParams.set('variant', 'media');
    void bounded(() => pages.config.setConfig({
      entityId, contentUrl: meeting.href, websiteUrl: meeting.href, suggestedDisplayName: notes ? 'Toplantı Notları' : 'Teams Tab Lab',
    })).then(() => event.notifySuccess(), (error: unknown) => {
      onError(error);
      event.notifyFailure('The tab configuration could not be saved.');
    });
  });
  pages.config.setValidityState(true);
}

export const mockContext = {
  app: { host: { name: 'Teams', clientType: 'desktop' }, locale: 'en-US', theme: 'default', sessionId: 'synthetic-session' },
  page: { id: 'synthetic-page', frameContext: 'sidePanel' },
  meeting: { id: 'synthetic-meeting' }, chat: { id: null },
  user: { displayName: 'Synthetic participant', tenant: { id: 'synthetic-tenant' } },
};
