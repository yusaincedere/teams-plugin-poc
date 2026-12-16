// Who is calling the notes API. In Teams: the SSO token Teams issues for this app.
// Outside Teams (local development only): headers the server accepts when NOTES_DEV_AUTH=1.
export type AuthHeaders = Record<string, string>;
export type TokenSource = () => Promise<AuthHeaders>;

function expiry(token: string) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return (payload.exp ?? 0) * 1000;
  } catch {
    return 0;
  }
}

/** Caches the Teams token until five minutes before it expires. */
export function teamsTokenSource(getAuthToken: () => Promise<string>): TokenSource {
  let cached: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;
  return async () => {
    if (!cached || Date.now() > cached.until) {
      pending ??= getAuthToken().finally(() => { pending = undefined; });
      const token = await pending;
      cached = { token, until: expiry(token) - 5 * 60_000 };
    }
    return { Authorization: `Bearer ${cached.token}` };
  };
}

/**
 * Teams SSO, or, only when the server says test sign-in is enabled (never in production),
 * the user id and name from the Teams context. Lets the app be tested in Teams before the
 * Entra app registration exists.
 */
export function ssoWithTestFallback(getAuthToken: () => Promise<string>, context: { id: string; name: string }, testAllowed: () => Promise<boolean>) {
  const sso = teamsTokenSource(getAuthToken);
  const test = devTokenSource(context.id, context.name);
  let mode: Promise<'sso' | 'test'> | undefined;
  async function resolve(): Promise<{ headers: AuthHeaders; test: boolean }> {
    mode ??= sso().then(() => 'sso' as const, async (error: unknown) => {
      if (await testAllowed().catch(() => false)) return 'test' as const;
      mode = undefined; // try SSO again next time
      throw error;
    });
    return (await mode) === 'test' ? { headers: await test(), test: true } : { headers: await sso(), test: false };
  }
  return { resolve, tokens: (async () => (await resolve()).headers) as TokenSource };
}

export function devTokenSource(id: string, name: string): TokenSource {
  const headers = { 'X-Dev-User': id, 'X-Dev-Name': encodeURIComponent(name) };
  return async () => headers;
}
