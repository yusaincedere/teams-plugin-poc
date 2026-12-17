// Pieces shared by the sidebar, the meeting panel and the meeting tab.
import { useState, type FormEvent } from 'react';
import { marks } from '../../server/search.ts';
import { turnsOf, type SpokenTurn } from '../../server/summaryCore.ts';
import type { LibraryItem, Session } from './api';
import { clock, duration, elapsed, timeOf } from './format';

export const STATUS_LABEL: Record<Session['status'], string> = { recording: 'Kaydediliyor', paused: 'Duraklatıldı', processing: 'Yazıya çevriliyor', done: 'Tamamlandı' };
export const UNTITLED = 'Adsız toplantı';
const colour = (speaker: number) => `s${Math.max(0, speaker) % 6}`;

const ICONS = {
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  close: 'M6 6l12 12M18 6L6 18',
  edit: 'M5 19l1-4L16 5l3 3L9 18l-4 1zM14 7l3 3',
  back: 'M14 6l-6 6 6 6',
};
export function Icon({ name }: { name: keyof typeof ICONS }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>;
}

export function Marked({ text, terms }: { text: string; terms: string[] }) {
  return <>{marks(text, terms).map(([part, hit], i) => (hit ? <mark key={i}>{part}</mark> : part))}</>;
}

export function Ribbon({ slices, tall }: { slices: number[]; tall?: boolean }) {
  return <svg className={`n-ribbon ${tall ? 'n-tall' : ''}`} viewBox={`0 0 ${slices.length} 1`} preserveAspectRatio="none" aria-hidden="true">
    {slices.map((speaker, i) => {
      if (speaker < 0 || slices[i - 1] === speaker) return null; // one bar per run
      const end = slices.findIndex((s, j) => j > i && s !== speaker);
      return <rect key={i} className={colour(speaker)} x={i} width={(end < 0 ? slices.length : end) - i} height={1} />;
    })}
  </svg>;
}

/** Everyone in the recording, in the order their colours are given out; one nameless entry if it doesn't know who spoke. */
export const speakersOf = (session: Session) => (session.teamsSound !== 'off' ? [''] : [...new Set([...session.participants.map((p) => p.name), ...(session.segments ?? []).map((s) => s.speaker)])]);

export function Who({ name, index, left }: { name: string; index: number; left?: boolean }) {
  return <span className={`n-who ${colour(index)} ${left ? 'n-left' : ''}`}>{name}</span>;
}

function Turns({ session, turns, terms }: { session: Session; turns: SpokenTurn[]; terms: string[] }) {
  const names = speakersOf(session);
  return <ol className="n-transcript">{turns.map(({ speaker, offsetMs, text }) => <li className="n-turn" key={`${offsetMs}-${speaker}`}>
    <div>{speaker && <Who name={speaker} index={names.indexOf(speaker)} />}<time className="n-muted n-small n-num">{clock(offsetMs)}</time></div>
    <p><Marked text={text} terms={terms} /></p>
  </li>)}</ol>;
}

/** What was heard, as it was heard. */
export function Transcript({ session, terms = [] }: { session: Session; terms?: string[] }) {
  return <Turns session={session} terms={terms} turns={turnsOf(session.segments ?? []).map((lines) => ({ ...lines[0], text: lines.map((l) => l.text).join(' ') }))} />;
}

/** The same conversation after the model corrected it. */
export function Conversation({ session, turns, terms }: { session: Session; turns: SpokenTurn[]; terms: string[] }) {
  return <section><h3>Konuşma</h3><p className="n-muted n-small">Yanlış duyulan sözcükler toplantının bütününe göre düzeltildi. Duyulduğu gibi hali Transkript sekmesinde.</p><Turns session={session} turns={turns} terms={terms} /></section>;
}

export function Row({ item, terms = [], current, withDay, onOpen }: { item: LibraryItem; terms?: string[]; current?: boolean; withDay?: string; onOpen: () => void }) {
  const running = item.status !== 'done';
  return <button className="n-row" aria-current={current || undefined} onClick={onOpen}>
    {withDay === undefined && <span className="n-muted n-small n-num">{timeOf(item.startedAt)}</span>}
    <span className="n-row-title">{withDay === undefined ? <Marked text={item.title} terms={terms} /> : `${withDay}, ${timeOf(item.startedAt)}`}</span>
    <span className={running ? 'n-live n-small' : 'n-muted n-small'}>{running ? STATUS_LABEL[item.status] : duration(elapsed(item, 0))}</span>
    <span className="n-preview">{item.preview ? <Marked text={item.preview} terms={terms} /> : 'Yazıya geçen konuşma yok.'}</span>
    <Ribbon slices={item.ribbon} />
  </button>;
}

export function Title({ session, onRename }: { session: Session; onRename: (title: string) => Promise<unknown> }) {
  const [draft, setDraft] = useState<string>();
  const [failed, setFailed] = useState(false);
  if (draft === undefined) return <div className="n-headline">
    <h2>{session.title}</h2>
    {session.youStarted && <button className="n-icon" aria-label="Adı değiştir" title="Adı değiştir" onClick={() => setDraft(session.title === UNTITLED ? '' : session.title)}><Icon name="edit" /></button>}
  </div>;
  const save = (event: FormEvent) => {
    event.preventDefault();
    onRename(draft).then(() => { setDraft(undefined); setFailed(false); }, () => setFailed(true));
  };
  return <div className="n-headline"><form onSubmit={save}>
    <input autoFocus aria-label="Toplantı adı" placeholder="Toplantı adı" maxLength={120} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setDraft(undefined); }} />
    <button className="n-primary" disabled={!draft.trim()}>Kaydet</button>
    <button type="button" onClick={() => setDraft(undefined)}>Vazgeç</button>
    {failed && <p className="n-alert">Ad kaydedilemedi. Yeniden deneyin.</p>}
  </form></div>;
}
