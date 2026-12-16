// Who is using the panel and which of its three places it is open in.
import { getAuthToken, initializeTab, meetingDetails, notifyReady } from '../teams/session';
import { ApiError, hashKey, type Health } from './api';
import { devTokenSource, ssoWithTestFallback, type AuthHeaders, type TokenSource } from './auth';
import { meetingTitle } from './meetingTitle';
import { describePlace, field, notesScope, type Place } from './scope';

export interface Identity {
  mode: 'teams' | 'browser';
  place: Place;
  meetingKey: string;
  /** The meeting's own title, or '' when Teams doesn't give one. */
  title: () => Promise<string>;
  tokens: TokenSource;
  signIn: () => Promise<{ headers: AuthHeaders; test: boolean }>;
  theme: string;
  context?: unknown;
}

export async function teamsIdentity(): Promise<Identity> {
  const { context } = await initializeTab();
  void notifyReady().catch(() => undefined);
  const tenant = String(field(context, 'user.tenant.id') ?? '');
  const userId = String(field(context, 'user.id') ?? '');
  const login = String(field(context, 'user.loginHint') ?? field(context, 'user.userPrincipalName') ?? '');
  const name = String(field(context, 'user.displayName') ?? '') || nameFromLogin(login) || 'Teams kullanıcısı';
  const testAllowed = () => fetch('/api/health').then((r) => r.json() as Promise<Health>).then((h) => h.testSignIn === true);
  const auth = ssoWithTestFallback(getAuthToken, { id: await hashKey(`${tenant}:${userId}`), name }, testAllowed);
  return {
    mode: 'teams', place: describePlace(context), meetingKey: await hashKey(notesScope(context).key),
    title: () => meetingTitle(meetingDetails),
    tokens: auth.tokens, signIn: auth.resolve, theme: String(field(context, 'app.theme') ?? 'default'), context,
  };
}

function nameFromLogin(login: string) {
  const local = login.split('@')[0] ?? '';
  return local ? local.replace(/[._-]+/g, ' ').replace(/\b\p{L}/gu, (c) => c.toLocaleUpperCase('tr')) : '';
}

/**
 * Outside Teams (local development): ?meeting=…&as=… lets two browser tabs act as two participants, and
 * ?title=… names the meeting. ?place=sidebar or ?place=meeting-tab shows the other two places. ?theme=default is the light theme.
 */
export async function browserIdentity(): Promise<Identity> {
  const query = new URLSearchParams(location.search);
  const as = query.get('as') ?? 'Tarayıcı';
  const stored = query.get('user') ?? sessionStorage.getItem(`notes-user-${as}`) ?? `dev-${crypto.randomUUID()}`;
  sessionStorage.setItem(`notes-user-${as}`, stored);
  const tokens = devTokenSource(stored, as);
  const place = (['sidebar', 'meeting-tab', 'chat'] as const).find((p) => p === query.get('place')) ?? 'live';
  return {
    mode: 'browser', place, meetingKey: await hashKey(`browser:${query.get('meeting') ?? 'test'}`),
    title: async () => query.get('title') ?? '',
    tokens, signIn: async () => ({ headers: await tokens(), test: true }), theme: query.get('theme') ?? 'dark',
  };
}

export function signInError(e: unknown) {
  if (e instanceof ApiError && e.status === 401) return 'Oturum doğrulanamadı. Teams tek oturum açma (Entra uygulama kaydı) yapılandırılmamış olabilir.';
  if (e instanceof Error && !(e instanceof ApiError) && !(e instanceof TypeError)) return 'Teams oturumu açılamadı. Paneli kapatıp yeniden açın.';
  return '';
}
