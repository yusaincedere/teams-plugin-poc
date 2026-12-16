// Which notes a panel shows: the meeting it is open in, or, from the Teams sidebar, the user's own.
export type NotesScope = { kind: 'meeting' | 'personal'; key: string };

export function field(context: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, part) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined), context);
}

export function notesScope(context: unknown): NotesScope {
  const tenant = String(field(context, 'user.tenant.id') ?? '');
  const conversation = String(field(context, 'chat.id') ?? field(context, 'meeting.id') ?? '');
  if (conversation) return { kind: 'meeting', key: `${tenant}:${conversation}` };
  const userId = String(field(context, 'user.id') ?? '');
  // Never a shared fallback: without an id, people would see each other's personal notes.
  if (!userId) throw new Error('Teams gave no meeting and no user id.');
  return { kind: 'personal', key: `${tenant}:personal:${userId}` };
}

/** Teams keeps the old tab address until it picks up package 1.2.0, so the media app's old sidebar page opens the notes too. */
export function opensNotes(pathname: string, search: string, inTeams: boolean) {
  if (pathname.endsWith('/notes')) return true;
  return inTeams && pathname.endsWith('/personal') && new URLSearchParams(search).get('variant') === 'media';
}

export type Place = 'live' | 'meeting-tab' | 'chat' | 'sidebar';

/** meeting.id is also set in a meeting's chat tab when nobody is in the call; only these frames are inside the live call. */
export function describePlace(context: unknown): Place {
  const frame = field(context, 'page.frameContext');
  if (field(context, 'meeting.id')) return frame === 'sidePanel' || frame === 'meetingStage' ? 'live' : 'meeting-tab';
  return field(context, 'chat.id') ? 'chat' : 'sidebar';
}

/** Every field Teams gives, flattened, with its value as JSON. */
export function describeContext(value: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries((value ?? {}) as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (v !== null && typeof v === 'object') Object.assign(out, describeContext(v, path));
    else out[path] = JSON.stringify(v) ?? 'undefined';
  }
  return out;
}
