type Ask = (done: (error: unknown, details: { details?: object } | null) => void) => void;

/**
 * The meeting's title as Teams shows it, or '' when Teams doesn't say: the installed package lacks the
 * OnlineMeeting.ReadBasic.Chat permission, it's a call without a title, or no answer comes.
 */
export function meetingTitle(ask: Ask, timeoutMs = 4000) {
  return new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve(''), timeoutMs);
    const done = (title = '') => { clearTimeout(timer); resolve(title.trim()); };
    try { ask((error, result) => done(error ? '' : (result?.details as { title?: string } | undefined)?.title)); } catch { done(); }
  });
}
