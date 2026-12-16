// Past recordings, for reading only. In the sidebar: every meeting this person attended. In a meeting's
// chat tab: that meeting's. Nothing here can start a recording or use the microphone.
import { useCallback, useEffect, useState } from 'react';
import { searchTerms } from '../../server/search.ts';
import type { Api, LibraryItem, Me } from './api';
import { groupByDay } from './format';
import { signInError } from './identity';
import { Reader } from './Reader';
import { Row } from './ui';

const PAGE = 50;

export function Library({ api, me, meeting }: { api: Api; me?: Me; meeting?: string }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [loaded, setLoaded] = useState<{ query: string; items: LibraryItem[] }>();
  const items = loaded?.items;
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<string>();
  const [version, setVersion] = useState(0);
  const terms = searchTerms(loaded?.query ?? '');

  useEffect(() => { const timer = setTimeout(() => setQuery(text.trim()), 250); return () => clearTimeout(timer); }, [text]);

  const reload = useCallback(() => setVersion((n) => n + 1), []);
  useEffect(() => {
    let stale = false;
    api.library({ meeting, query }).then((list) => {
      if (stale) return;
      // A refresh of the same list keeps the older pages already opened.
      const oldest = list.at(-1)?.startedAt ?? '';
      setLoaded((old) => ({ query, items: old?.query === query && list.length === PAGE ? [...list, ...old.items.filter((o) => o.startedAt < oldest)] : list }));
      setMore(list.length === PAGE);
      setError('');
    }, (e: unknown) => { if (!stale) setError(signInError(e) || 'Toplantılar alınamadı. Sunucuya ulaşılamıyor.'); });
    return () => { stale = true; };
  }, [api, meeting, query, version]);

  // New recordings appear on their own while the page is open.
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 30_000);
    return () => clearInterval(timer);
  }, [reload]);

  const older = () => void api.library({ meeting, query, before: items!.at(-1)!.startedAt }).then((list) => { setLoaded({ query, items: [...items!, ...list] }); setMore(list.length === PAGE); }, () => setError('Daha eski toplantılar alınamadı.'));
  const shown = items?.some((i) => i.id === picked) ? picked : items?.[0]?.id;

  return <div className={`n-library ${picked && shown === picked ? 'n-reading' : ''}`}>
    <aside className="n-list" aria-label="Toplantılar">
      <div className="n-search"><input type="search" aria-label="Toplantılarda ara" placeholder="Başlık veya içerikte ara" value={text} onChange={(e) => { setText(e.target.value); setPicked(undefined); }} /></div>
      <div className="n-scroll">
        {error && <p className="n-alert">{error}</p>}
        {!items && !error && <p className="n-empty">Getiriliyor…</p>}
        {items?.length === 0 && (query
          ? <div className="n-empty"><b>“{query}” bulunamadı</b><p>Daha kısa veya başka bir kelime deneyin.</p></div>
          : <div className="n-empty"><b>Henüz toplantı yok</b><p>{meeting ? 'Bu toplantı için kayıt yapılmadı.' : 'Kayıt sırasında Toplantı Notları panelini açtığınız toplantılar burada görünür.'} Kaydı, görüşme sırasında toplantının içindeki Toplantı Notları panelinden başlatabilirsiniz.</p></div>)}
        {items && groupByDay(items).map(([day, group]) => <section key={day} aria-label={day}>
          <h3 className="n-day">{day}</h3>
          {group.map((item) => <Row key={item.id} item={item} terms={terms} current={item.id === shown} onOpen={() => setPicked(item.id)} />)}
        </section>)}
        {more && <button className="n-text" onClick={older}>Daha eski toplantıları göster</button>}
      </div>
    </aside>
    {shown
      ? <Reader key={`${shown} ${loaded?.query}`} api={api} me={me} id={shown} terms={terms} version={version} onBack={() => setPicked(undefined)} onChanged={reload} onRemoved={() => { setPicked(undefined); reload(); }} />
      : <div className="n-reader" />}
  </div>;
}
