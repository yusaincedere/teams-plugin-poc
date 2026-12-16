import { onSpeakingChange } from '../teams/session';
import { logSignal } from './signalLog';
import { onceSettled, SpeakingSignal } from './speaking';

/**
 * When asked, Teams opens its own listener on the microphone. One opened in the second the call was joined, before the
 * mute button had taken effect, went on reporting a muted person for as long as it lived (seen 2026-12-16, Teams 26334;
 * ones opened later all followed mute). So Teams is asked only when a recording needs it, and not right after the panel loads.
 */
const SETTLE_MS = 6000;

/** The panel's one registration for Teams' speaking report (live meeting panels only). */
export const teamsSpeaking = new SpeakingSignal(onceSettled((handler) => {
  logSignal('PANEL listening');
  onSpeakingChange((report) => { logSignal(`RAW speaking=${report.isSpeakingDetected} ${report.error?.errorCode ?? ''}`); handler(report); });
}, () => SETTLE_MS - performance.now()));
