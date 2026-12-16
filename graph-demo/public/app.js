const $ = (id) => document.getElementById(id);
const el = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
const when = (iso) => new Date(iso).toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const clock = (ms) => (ms === undefined ? '' : new Date(ms).toISOString().slice(ms >= 3_600_000 ? 11 : 14, 19));

async function api(path) {
  const response = await fetch(path);
  const body = await response.json();
  if (response.status === 401) { location.reload(); return new Promise(() => {}); }
  if (!response.ok) throw new Error(body.error);
  return body;
}

// Only the latest selection may write to the page.
let turn = 0;
let retry;
function begin(title) {
  clearTimeout(retry);
  $('reader').replaceChildren(el('h2', title), el('p', 'Getiriliyor…', 'muted'));
  return ++turn;
}
function show(ticket, title, ...nodes) {
  if (ticket === turn) $('reader').replaceChildren(el('h2', title), ...nodes);
}

async function openMeeting(title, joinUrl) {
  const ticket = begin(title);
  try {
    const { meetingId, transcripts } = await api(`/api/transcripts?join=${encodeURIComponent(joinUrl)}`);
    if (ticket !== turn) return;
    if (!transcripts.length) {
      show(ticket, title, el('p', 'Bu toplantının transkripti yok. Toplantı yeni bittiyse Microsoft birkaç dakika içinde hazırlar; bu sayfa 15 saniyede bir yeniden bakıyor.', 'muted'));
      retry = setTimeout(() => void openMeeting(title, joinUrl), 15_000);
      return;
    }
    await openText(title, meetingId, transcripts, transcripts[0].id, ticket);
  } catch (e) { show(ticket, title, el('p', e.message, 'error')); }
}

async function openText(title, meetingId, transcripts, id, ticket) {
  const { turns, speakers } = await api(`/api/text?meeting=${encodeURIComponent(meetingId)}&transcript=${encodeURIComponent(id)}`);
  const nodes = [];
  if (transcripts.length > 1) {
    const label = el('label', 'Transkript: ');
    const select = el('select');
    for (const t of transcripts) select.append(Object.assign(el('option', when(t.createdDateTime)), { value: t.id, selected: t.id === id }));
    select.onchange = () => {
      const next = begin(title);
      openText(title, meetingId, transcripts, select.value, next).catch((e) => show(next, title, el('p', e.message, 'error')));
    };
    label.append(select);
    nodes.push(label);
  } else nodes.push(el('p', when(transcripts[0].createdDateTime), 'muted'));
  if (!speakers) nodes.push(el('p', 'Kuruluş ayarı konuşmacı adlarını gizliyor.', 'muted'));
  if (!turns.length) nodes.push(el('p', 'Transkript boş.', 'muted'));
  const names = [...new Set(turns.map((t) => t.speaker))];
  for (const t of turns) {
    const row = el('article');
    const side = el('div');
    if (t.speaker) side.append(el('b', t.speaker, `s${names.indexOf(t.speaker) % 6}`));
    side.append(el('time', clock(t.startMs)));
    row.append(side, el('p', t.text));
    nodes.push(row);
  }
  show(ticket, title, ...nodes);
}

async function listMeetings() {
  const list = $('meetings');
  list.replaceChildren(el('li', 'Getiriliyor…', 'muted'));
  try {
    const meetings = await api('/api/meetings');
    list.replaceChildren(...meetings.map((m) => {
      const item = el('li');
      const button = el('button');
      button.append(el('b', m.subject), el('span', `${when(m.start)}${m.organizer ? ` · ${m.organizer}` : ''}`));
      button.onclick = () => {
        list.querySelector('[aria-current]')?.removeAttribute('aria-current');
        button.setAttribute('aria-current', 'true');
        void openMeeting(m.subject, m.joinUrl);
      };
      item.append(button);
      return item;
    }));
    if (!meetings.length) list.replaceChildren(el('li', 'Takvimde Teams toplantısı yok.', 'muted'));
  } catch (e) { list.replaceChildren(el('li', e.message, 'error')); }
}

const me = await api('/api/me');
if (me.name) {
  $('app').hidden = false;
  $('name').textContent = me.name;
  $('reader').replaceChildren(el('p', 'Metnini görmek için bir toplantı seçin.', 'muted'));
  $('paste').onsubmit = (event) => {
    event.preventDefault();
    $('meetings').querySelector('[aria-current]')?.removeAttribute('aria-current');
    void openMeeting('Bağlantıdan açılan toplantı', $('join').value);
  };
  $('logout').onclick = async () => { await fetch('/auth/logout', { method: 'POST' }); location.reload(); };
  void listMeetings();
} else {
  $('welcome').hidden = false;
  $('login').hidden = !me.configured;
  $('welcome-text').textContent = me.configured
    ? 'Toplantıyı düzenleyen hesapla giriş yapın. Metin doğrudan Microsoft Graph\'tan okunur; burada saklanmaz.'
    : 'Uygulama henüz ayarlanmadı. README.md dosyasındaki Microsoft kurulumunu yapın.';
}
