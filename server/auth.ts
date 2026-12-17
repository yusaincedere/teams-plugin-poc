// Identity from Teams single sign-on: the tab sends the token Teams issues for this app,
// and we verify it against Microsoft Entra ID. The client can no longer name its own user.
import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { clean, NotesError } from './notesCore.ts';

export interface Identity { userKey: string; name: string; admin: boolean; /** Where mail drafts can go, when the sign-in says. */ email?: string }
export interface AuthOptions {
  tenantId?: string;
  /** Accepted token audiences: the app's client id and its api:// resource URI. */
  audiences: string[];
  admins?: string[];
  devAuth?: boolean;
  production?: boolean;
  jwks?: JWTVerifyGetKey;
}

/** A plain address only: it ends up in mailto links. */
const address = (...claims: unknown[]) => claims.map((c) => clean(c, 200).toLowerCase()).find((c) => /^[\w.+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(c));
const hashKey = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

export function createAuth({ tenantId, audiences, admins = [], devAuth = false, production = false, jwks }: AuthOptions) {
  if (devAuth && production) throw new Error('NOTES_DEV_AUTH must not be enabled in production.');
  if (!devAuth && (!tenantId || audiences.length === 0)) throw new Error('Set ENTRA_TENANT_ID and ENTRA_CLIENT_ID (or NOTES_DEV_AUTH=1 for local development).');
  const keys = tenantId ? jwks ?? createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`)) : undefined;
  const issuers = tenantId ? [`https://login.microsoftonline.com/${tenantId}/v2.0`, `https://sts.windows.net/${tenantId}/`] : [];
  const adminSet = new Set(admins);

  return async function authenticate(req: { headers: IncomingHttpHeaders }): Promise<Identity> {
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ') && keys) {
      try {
        const { payload } = await jwtVerify(header.slice(7), keys, { issuer: issuers, audience: audiences, clockTolerance: 60 });
        if (payload.tid !== tenantId || typeof payload.oid !== 'string') throw new Error('wrong tenant');
        const name = clean(payload.name, 80) || clean(payload.preferred_username, 80).split('@')[0] || 'Kullanıcı';
        return { userKey: hashKey(`${tenantId}:${payload.oid}`), name, admin: adminSet.has(payload.oid), email: address(payload.email, payload.preferred_username, payload.upn, payload.unique_name) };
      } catch {
        throw new NotesError(401, 'Sign-in token is not valid.');
      }
    }
    const devUser = req.headers['x-dev-user'];
    if (devAuth && typeof devUser === 'string' && /^[\w-]{8,128}$/.test(devUser)) {
      const rawName = req.headers['x-dev-name'];
      let name = '';
      try { name = clean(decodeURIComponent(typeof rawName === 'string' ? rawName : ''), 80); } catch { /* bad encoding */ }
      return { userKey: hashKey(`dev:${devUser}`), name: name || 'Tarayıcı', admin: adminSet.has(devUser), email: address(req.headers['x-dev-email']) };
    }
    throw new NotesError(401, 'Sign-in required.');
  };
}
export type Authenticate = ReturnType<typeof createAuth>;
