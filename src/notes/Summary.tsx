// What the meeting came to: the overview, then decisions and who does what, then the details.
import type { Session } from './api';
import { Conversation, Marked, speakersOf, Who } from './ui';

interface Props { session: Session; /** The server can write summaries. */ available?: boolean; /** Enough was said. */ enough: boolean; terms: string[]; onRequest: () => Promise<unknown> }

export function Summary({ session, available, enough, terms, onRequest }: Props) {
  const { summary } = session;
  if (!summary?.content) {
    const note = (title: string, text: string, ask?: string) => <div className="n-nosummary" role="status">
      <b>{title}</b><p>{text}</p>{ask && session.youStarted && <button className="n-primary" onClick={() => void onRequest()}>{ask}</button>}
    </div>;
    if (session.status !== 'done') return note('Özet, kayıt bitince yazılır', 'Kayıt bitip son konuşmalar yazıya çevrildiğinde özet burada görünür.');
    if (summary?.waiting === 'budget') return note('Özet sırada bekliyor', 'Bu ayın özet bütçesi doldu. Bütçe açılınca özet kendiliğinden yazılır.');
    if (summary?.status === 'queued' || summary?.status === 'writing') return note('Özet yazılıyor', 'Genellikle bir dakikadan kısa sürer. Sayfayı kapatabilirsiniz.');
    if (!enough) return note('Özetlenecek kadar konuşma yok', 'Bu kayıtta çok az konuşma yazıya geçti.');
    if (summary?.status === 'failed') return note('Özet yazılamadı', 'Transkript duruyor.', available ? 'Yeniden dene' : undefined);
    return available
      ? note('Bu toplantının özeti yok', session.youStarted ? 'Özet için metin, Claude hizmetine (Anthropic) gönderilir.' : 'Özeti, kaydı başlatan kişi isteyebilir.', 'Özet oluştur')
      : note('Bu toplantının özeti yok', 'Sunucuda özet özelliği açık değil.');
  }

  const { overview, decisions, actions, topics, questions, conversation } = summary.content;
  const names = speakersOf(session);
  const text = (value: string) => <Marked text={value} terms={terms} />;
  const section = (title: string, lines: string[]) => lines.length > 0 && <section key={title}><h3>{text(title)}</h3><ul>{lines.map((line, i) => <li key={i}>{text(line)}</li>)}</ul></section>;
  return <div className="n-summary">
    <p className="n-overview">{text(overview)}</p>
    {section('Kararlar', decisions)}
    {actions.length > 0 && <section><h3>Yapılacaklar</h3><ul className="n-todo">{actions.map(({ task, owner, due }, i) => <li key={i}>
      <span>{text(task)}</span>
      {(owner || due) && <span>{names.includes(owner) ? <Who name={owner} index={names.indexOf(owner)} /> : owner && <span>{owner}</span>}{due && <span className="n-muted">{due}</span>}</span>}
    </li>)}</ul></section>}
    {topics.map((topic) => section(topic.title, topic.points))}
    {section('Açık sorular', questions)}
    {conversation && conversation.length > 0 && <Conversation session={session} turns={conversation} terms={terms} />}
    <p className="n-muted n-small">Yapay zekâ yazdı, hata yapabilir. Emin olmak için transkripte bakın.</p>
  </div>;
}
