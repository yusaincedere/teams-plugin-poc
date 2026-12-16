import type { Session } from './api';

export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

export function dayLabel(iso: string, now = new Date()) {
  const day = new Date(iso);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const age = Math.round((midnight(now) - midnight(day)) / 86_400_000);
  if (age === 0) return 'Bugün';
  if (age === 1) return 'Dün';
  const date = day.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', ...(day.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return `${date} ${day.toLocaleDateString('tr-TR', { weekday: 'long' })}`;
}

/** Keeps the given order; each run of the same day becomes one group. */
export function groupByDay<T extends { startedAt: string }>(items: T[], now = new Date()) {
  const groups: Array<[string, T[]]> = [];
  for (const item of items) {
    const label = dayLabel(item.startedAt, now);
    if (groups.at(-1)?.[0] === label) groups.at(-1)![1].push(item);
    else groups.push([label, [item]]);
  }
  return groups;
}

/** Recorded time without pauses. */
export function elapsed(session: Pick<Session, 'startedAt' | 'endedAt' | 'pausedAt' | 'pausedMs'>, now: number) {
  const end = session.endedAt ? Date.parse(session.endedAt) : session.pausedAt ? Date.parse(session.pausedAt) : now;
  return end - Date.parse(session.startedAt) - session.pausedMs;
}

/** "45 sn", "12 dk", "1 sa 5 dk" */
export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} sn`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`;
}
