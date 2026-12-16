const publicFields = {
  'app.host.name': /^(Teams|TeamsModern|Office|Outlook|OutlookWin32|Orange|Places)$/,
  'app.host.clientType': /^(desktop|web|macos|android|ios|ipados|visionOS|rigel|surfaceHub|teamsRoomsWindows|teamsRoomsAndroid|teamsPhones|teamsDisplays)$/,
  'app.locale': /^[a-z]{2,3}(?:-[a-z\d]{2,8}){0,3}$/i,
  'app.theme': /^(default|dark|contrast|glass)$/,
  'page.frameContext': /^(settings|content|authentication|remove|task|sidePanel|stage|meetingStage)$/,
} as const;

const privateFields = ['meeting.id', 'chat.id', 'user.id', 'user.displayName', 'user.loginHint', 'user.userPrincipalName', 'user.tenant.id', 'team.id', 'channel.id', 'page.id', 'app.sessionId'] as const;
export type Field = { state: 'missing' | 'null' } | { state: 'returned'; value: string | number | boolean };
export type SafeContext = Record<string, Field>;

export function fieldAt(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) =>
    value !== null && typeof value === 'object' && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined, source);
}

export function safeContext(source: unknown): SafeContext {
  const allowlist = new Map<string, RegExp | null>(Object.entries(publicFields));
  for (const key of privateFields) allowlist.set(key, null);
  return Object.fromEntries([...allowlist].map(([key, pattern]) => {
    const value = fieldAt(source, key);
    const safe: Field = value === undefined ? { state: 'missing' }
      : value === null ? { state: 'null' }
      : { state: 'returned', value: typeof value === 'string' && pattern?.test(value) ? value : '[redacted]' };
    return [key, safe];
  }));
}

export async function compareContextIds(source: unknown, salt: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const comparison: Record<string, string> = {};
  for (const field of ['meeting.id', 'chat.id']) {
    const value = fieldAt(source, field);
    if (typeof value !== 'string' || !value) continue;
    const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify([field, value])));
    comparison[field] = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return comparison;
}
