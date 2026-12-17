// What the meeting came to: the overview, then decisions and what is to be done, then the details. Never who said what.
import type { Session } from './api';
import { Marked } from './ui';

interface Props { session: Session; /** The server can write summaries. */ available?: boolean; terms: string[]; onRequest: () => Promise<unknown> }

export function Summary({ session, available, terms, onRequest }: Props) {
  const { summary, canSummarize } = session;
  if (!summary?.content) {
    const note = (title: string, text: string, ask?: string) => <div className="n-nosummary" role="status">
      <b>{title}</b><p>{text}</p>{ask && canSummarize && session.youStarted && <button className="n-primary" onClick={() => void onRequest()}>{ask}</button>}
    </div>;
    if (session.status !== 'done') return note('Özet, kayıt bitince yazılır', 'Kayıt bitip son konuşmalar yazıya çevrildiğinde özet burada görünür.');
    if (summary?.waiting === 'budget') return note('Özet sırada bekliyor', 'Bu ayın özet bütçesi doldu. Konuşulanlar en fazla 24 saat bellekte tutulur; bütçe o zamana kadar açılmazsa özet yazılamaz.');
    if (summary?.status === 'queued' || summary?.status === 'writing') return note('Özet yazılıyor', 'Genellikle bir dakikadan kısa sürer. Sayfayı kapatabilirsiniz.');
    if (summary?.status === 'failed') return canSummarize
      ? note('Özet yazılamadı', session.youStarted ? 'Yeniden deneyebilirsiniz.' : 'Kaydı başlatan kişi yeniden deneyebilir.', available ? 'Yeniden dene' : undefined)
      : note('Özet yazılamadı', 'Konuşulanlar saklanmadığı için artık yazılamaz.');
    if (canSummarize && available) return note('Bu toplantının özeti yok', 'Özet için konuşulanların metni Claude hizmetine (Anthropic) gönderilir.', 'Özet oluştur');
    return note('Bu toplantının özeti yok', 'Bu kayıtta özetlenecek kadar konuşma yazıya geçmedi veya özet özelliği kapalıydı.');
  }

  const { overview, decisions, actions, topics, questions } = summary.content;
  const text = (value: string) => <Marked text={value} terms={terms} />;
  const section = (title: string, lines: string[]) => lines.length > 0 && <section key={title}><h3>{text(title)}</h3><ul>{lines.map((line, i) => <li key={i}>{text(line)}</li>)}</ul></section>;
  return <div className="n-summary">
    <p className="n-overview">{text(overview)}</p>
    {section('Kararlar', decisions)}
    {actions.length > 0 && <section><h3>Yapılacaklar</h3><ul className="n-todo">{actions.map(({ task, due }, i) => <li key={i}>
      <span>{text(task)}</span>{due && <span className="n-muted">{text(due)}</span>}
    </li>)}</ul></section>}
    {topics.map((topic) => section(topic.title, topic.points))}
    {section('Açık sorular', questions)}
    <p className="n-muted n-small">Yapay zekâ yazdı, hata yapabilir. Kişi adı veya kişisel bilgi görürseniz paylaşmadan önce kaydı başlatana bildirin.</p>
  </div>;
}
