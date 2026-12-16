// The few Microsoft Graph calls this demo needs, made as the signed-in user.
export class GraphError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export interface Meeting { subject: string; start: string; organizer: string; joinUrl: string }
export interface Transcript { id: string; createdDateTime: string }

interface GraphEvent { subject?: string; start: { dateTime: string }; organizer?: { emailAddress?: { name?: string } }; onlineMeeting?: { joinUrl?: string } | null }
const DAY = 86_400_000;
const params = (values: Record<string, string>) => new URLSearchParams(values).toString().replaceAll('+', '%20');

export class Graph {
  private token: string;
  private base: string;
  private http: typeof fetch;
  constructor(token: string, base: string, http: typeof fetch = fetch) { this.token = token; this.base = base; this.http = http; }

  /** Teams meetings in the user's calendar from the last 30 days. */
  async meetings(now = new Date()): Promise<Meeting[]> {
    const query = params({
      startDateTime: new Date(now.getTime() - 30 * DAY).toISOString(), endDateTime: new Date(now.getTime() + DAY).toISOString(),
      $select: 'subject,start,organizer,onlineMeeting', $orderby: 'start/dateTime desc', $top: '100',
    });
    const { value } = await this.json<{ value: GraphEvent[] }>(`/me/calendarView?${query}`);
    const byLink = new Map<string, Meeting>();
    for (const e of value) {
      const joinUrl = e.onlineMeeting?.joinUrl;
      // Every meeting of a recurring series has the same link and shares its transcripts.
      if (!joinUrl || byLink.has(joinUrl)) continue;
      // calendarView answers in UTC, without saying so in the value.
      byLink.set(joinUrl, { subject: e.subject || 'Adsız toplantı', start: new Date(`${e.start.dateTime.replace(/Z$/, '')}Z`).toISOString(), organizer: e.organizer?.emailAddress?.name ?? '', joinUrl });
    }
    return [...byLink.values()];
  }

  async meetingId(joinUrl: string) {
    const short = /\/meet\/(\d+)/.exec(joinUrl)?.[1];
    const filter = short ? `joinMeetingIdSettings/joinMeetingId eq '${short}'` : `JoinWebUrl eq '${joinUrl.replaceAll("'", "''")}'`;
    const { value } = await this.json<{ value: Array<{ id: string }> }>(`/me/onlineMeetings?${params({ $filter: filter })}`);
    if (!value.length) throw new GraphError(404, 'Bu toplantı hesabınızda bulunamadı. Toplantıyı düzenleyen hesapla giriş yapın.');
    return value[0].id;
  }

  async transcripts(meetingId: string): Promise<Transcript[]> {
    const { value } = await this.json<{ value: Transcript[] }>(`/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts`);
    return value.map(({ id, createdDateTime }) => ({ id, createdDateTime })).sort((a, b) => b.createdDateTime.localeCompare(a.createdDateTime));
  }

  async transcriptText(meetingId: string, transcriptId: string) {
    const path = `/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts/${encodeURIComponent(transcriptId)}/content`;
    const named = await this.get(path, 'text/vtt');
    if (named.ok) return { text: await named.text(), speakers: true };
    const error = await failure(named);
    if (error.code !== 'SpeakerAttributionNotAllowed') throw error.shown;
    const plain = await this.get(path, 'application/vnd.microsoft.graph.transcript+text');
    if (!plain.ok) throw (await failure(plain)).shown;
    return { text: await plain.text(), speakers: false };
  }

  private async json<T>(path: string): Promise<T> {
    const response = await this.get(path, 'application/json');
    if (!response.ok) throw (await failure(response)).shown;
    return await response.json() as T;
  }

  private get(path: string, accept: string) {
    return this.http(`${this.base}${path}`, { headers: { Authorization: `Bearer ${this.token}`, Accept: accept }, signal: AbortSignal.timeout(30_000) });
  }
}

interface ErrorBody { code?: string; message?: string; innerError?: ErrorBody; innererror?: ErrorBody }

async function failure(response: Response) {
  const body = await response.json().catch(() => ({})) as { error?: ErrorBody };
  const codes: string[] = [];
  for (let e = body.error; e; e = e.innerError ?? e.innererror) if (e.code) codes.push(e.code);
  const code = codes.find((c) => c === 'SpeakerAttributionNotAllowed' || c === 'GraphAccessToTranscriptsDisabled') ?? codes[0] ?? '';
  const detail = `Microsoft yanıtı: ${response.status} ${code} ${body.error?.message ?? ''}`.trim();
  const reason = code === 'GraphAccessToTranscriptsDisabled' ? 'Teams yöneticisi transkriptlere Graph ile erişimi kapatmış. Teams yönetim merkezinden açılmalı.'
    : response.status === 401 ? 'Oturum süresi doldu. Yeniden giriş yapın.'
    : response.status === 403 ? 'Bu bilgiye erişim izni yok. Uygulama izinlerini ve toplantıyı düzenleyen hesabı kontrol edin.'
    : response.status === 404 ? 'Toplantı ya da transkript bulunamadı.'
    : response.status === 429 ? 'Microsoft çok fazla istek aldı. Biraz bekleyip yeniden deneyin.'
    : 'Microsoft Graph isteği başarısız oldu.';
  return { code, shown: new GraphError(response.status, `${reason} (${detail})`) };
}
