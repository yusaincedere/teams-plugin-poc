// Why Teams didn't start the stream, in words. Teams answers 501 for nearly everything, so its own explanation is shown too.

export interface TeamsError { errorCode?: number; message?: string }
/** What Teams says about streaming in this meeting (getLiveStreamState). */
export interface StreamState { isStreaming: boolean; error?: { code?: string; message?: string } }

/** Reasons that Teams gives as a code. */
const REASONS: Record<string, string> = {
  DisabledByPolicy: 'Kuruluşunuzun Teams ayarları bu hesap için canlı yayına izin vermiyor.',
  UnsupportedUserMeetingRole: 'Teams sizi bu toplantının düzenleyicisi olarak görmüyor. Yalnızca toplantıyı oluşturan kişi başlatabilir.',
  DisabledDueToViewOnlyAttendeesInMeeting: 'Toplantıda yalnızca izleyen katılımcılar varken Teams buna izin vermiyor.',
  OutdatedClient: 'Teams uygulamanız eski. Güncelleyip yeniden deneyin.',
  UnsupportedPlatform: "Bu cihazdaki Teams buna izin vermiyor. Bilgisayardaki Teams'i kullanın.",
  FeatureDisabled: 'Canlı yayın bu Teams hesabında kapalı.',
};
const PERMISSION_DENIED = 1000;

export class StreamError extends Error {
  code?: number;
  state?: StreamState;
  constructor(error: TeamsError, state?: StreamState) { super(error.message ?? ''); this.code = error.errorCode; this.state = state; }
}

export function streamErrorText(error: unknown) {
  const end = 'Ses gelmeden hiçbir konuşma yazılmaz.';
  if (!(error instanceof StreamError)) return `Teams sesi başlatılamadı. ${end}`;
  if (error.code === PERMISSION_DENIED) return `Teams sesi başlatılmadı, çünkü Teams'in sorusuna izin verilmedi. ${end}`;
  const { code, message } = error.state?.error ?? {};
  const known = code && REASONS[code];
  if (known) return `Teams sesi başlatılamadı. ${known} ${end}`;
  const said = [error.code, code, error.message, message].filter((part, i, all) => part && all.indexOf(part) === i).join(', ').slice(0, 400);
  return `Teams sesi başlatılamadı. ${end}${said ? ` Teams'in açıklaması: ${said}` : ''}`;
}
