import { useEffect, useRef, useState } from 'react';
import { configureMeeting, initializeTab, mockContext, notifyReady, onThemeChange, openPicker, openShareDialog, pickerSupported, refreshContext, sharingSupported } from './teams/session';
import { selectMode } from './teams/handshake';
import { compareContextIds, fieldAt, safeContext } from './teams/context';
import { dumpRawContext } from './teams/debugDump';
import { cases, download, errorDetails, errorStatus, initialResults, manualCases, resultForMode, sanitize, statuses, summaryMarkdown, type EventEntry, type Mode, type Result, type Status, type TestId } from './diagnostics/evidence';
import { Capture, idleMedia, passiveProbe, recorderTypes } from './diagnostics/media';

declare const __APP_VERSION__: string;
declare const __SDK_VERSION__: string;

const query = new URLSearchParams(location.search);
const variant = query.get('variant') === 'media' ? 'media' : 'baseline';
const route = location.pathname.endsWith('/configure') ? 'configure' : location.pathname.endsWith('/meeting') ? 'meeting' : 'personal';
const embedded = window.self !== window.top;
const startMode = selectMode(embedded, query.get('mock') === '1');
const bootAt = performance.now();
const testIds = Object.keys(cases) as TestId[];

function pretty(value: unknown) { return JSON.stringify(value, null, 2); }
function allowedMetadata(value: string) { return /^[\w .()/-]{0,45}$/.test(value) ? value : ''; }
function formatTime(ms: number) { return `${(ms / 1000).toFixed(1)} s`; }

export function App() {
  const [mode, setMode] = useState<Mode>(startMode);
  const [rawContext, setContext] = useState<unknown>(startMode === 'mock' ? mockContext : undefined);
  const [init, setInit] = useState<{ durationMs?: number; error?: Result['error'] }>({});
  const [theme, setTheme] = useState('default');
  const [results, setResults] = useState(initialResults);
  const [events, setEvents] = useState<EventEntry[]>([]);
  const [media, setMedia] = useState(idleMedia);
  const [probe, setProbe] = useState<Awaited<ReturnType<typeof passiveProbe>>>();
  const [consent, setConsent] = useState(false);
  const [retainVideo, setRetainVideo] = useState(false);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [sharingBusy, setSharingBusy] = useState(false);
  const [config, setConfig] = useState('Waiting for Teams.');
  const [tabTarget, setTabTarget] = useState<'lab' | 'notes'>('notes');
  const tabTargetRef = useRef(tabTarget);
  tabTargetRef.current = tabTarget;
  const [notice, setNotice] = useState('');
  const [os, setOs] = useState('');
  const [clientBuild, setClientBuild] = useState('');
  const [surface, setSurface] = useState('');
  const [scenario, setScenario] = useState('');
  const [salt, setSalt] = useState('');
  const [manualCase, setManualCase] = useState<TestId>('A04');
  const [manualStatus, setManualStatus] = useState<Status>('INCONCLUSIVE');
  const [observation, setObservation] = useState('');
  const [remoteConfirmed, setRemoteConfirmed] = useState(false);
  const epoch = useRef(0);
  const refreshSequence = useRef(0);
  const sampleDownloaded = useRef(false);
  const capture = useRef<Capture | null>(null);

  function result(id: TestId, status: Status, observation: string, extra: Partial<Omit<Result, 'status' | 'observation' | 'time'>> = {}, sourceMode = mode) {
    setResults((previous) => ({
      ...previous, [id]: { ...extra, time: new Date().toISOString(), status: resultForMode(sourceMode, status), observation },
    }));
  }

  function log(event: string, detail?: string) {
    const entry = { time: new Date().toISOString(), elapsedMs: Math.round(performance.now() - bootAt), event, detail };
    setEvents((previous) => [...previous.slice(-299), entry]);
  }

  function observeContext(context: unknown) {
    const inMeetingRoute = route === 'meeting';
    const projected = safeContext(context);
    dumpRawContext(route, context);
    setContext(context);
    const themeField = projected['app.theme'];
    setTheme(themeField.state === 'returned' ? String(themeField.value) : 'default');
    if (inMeetingRoute) {
      const meeting = projected['meeting.id'].state;
      const chat = projected['chat.id'].state;
      result('A02', meeting === 'returned' && chat === 'returned' ? 'PASS' : 'INCONCLUSIVE', `Meeting ID ${meeting}. Chat ID ${chat}.`, { apiAvailable: true }, 'teams');
    }
    result('A03', 'PASS', 'Selected context fields are available below with sensitive values redacted.', { apiAvailable: true }, 'teams');
    log('Context read', inMeetingRoute ? 'Meeting route' : route);
  }

  useEffect(() => {
    const controller = new Capture(
      setMedia,
      (source, outcome) => {
        const { status, observation, ...extra } = outcome;
        result(source === 'display' ? 'B03' : 'B02', status, observation, extra, startMode);
      },
      log,
    );
    capture.current = controller;
    log('Panel mounted', document.visibilityState);
    let last = performance.now();
    const heartbeat = window.setInterval(() => {
      const now = performance.now();
      const gap = Math.round(now - last);
      log(gap > 7_500 ? 'Heartbeat gap' : 'Heartbeat', `${gap} ms · ${document.visibilityState} · capture ${controller.phase}`);
      last = now;
    }, 5_000);
    const visibility = () => {
      log('Visibility changed', document.visibilityState);
      if (document.hidden && controller.phase === 'active') controller.stop('Document hidden');
    };
    const blur = () => log('Window blurred');
    const focus = () => log('Window focused');
    const show = () => log('Page shown');
    const hide = () => { log('Page hidden'); controller.reset(); setConsent(false); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    window.addEventListener('pageshow', show);
    window.addEventListener('pagehide', hide);
    return () => {
      capture.current = null;
      controller.reset();
      clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('pagehide', hide);
    };
    // One controller and panel lifecycle per document.
  }, []);

  useEffect(() => {
    if (startMode !== 'connecting') return;
    let active = true;
    const started = performance.now();
    void initializeTab().then(({ context, durationMs }) => {
      if (!active) return;
      const host = fieldAt(context, 'app.host.name');
      if (host !== 'Teams' && host !== 'TeamsModern') {
        setMode('unverified');
        setInit({ durationMs, error: { name: 'UnexpectedHost', message: 'SDK responded from a different host.' } });
        return;
      }
      setInit({ durationMs });
      setMode('teams');
      observeContext(context);
      if (route === 'personal') result('A01', 'PASS', `Teams SDK initialized in ${durationMs} ms and returned context.`, { apiAvailable: true }, 'teams');
      try {
        void notifyReady().catch((error: unknown) => log('Host readiness notification failed', errorDetails(error).name));
        onThemeChange((value) => {
          if (active && ['default', 'dark', 'contrast', 'glass'].includes(value)) setTheme(value);
        });
      } catch (error) {
        log('Optional host notification failed', errorDetails(error).name);
      }
      if (route === 'configure') {
        try {
          configureMeeting(location.origin, variant, (error) => setConfig(`Save failed (${errorDetails(error).name}).`), () => tabTargetRef.current);
          setConfig('Select Save in Teams to add the lab to this meeting.');
        } catch (error) {
          setConfig(`Configuration unavailable (${errorDetails(error).name}).`);
        }
      }
      updateHostSupport();
    }, (error: unknown) => {
      if (!active) return;
      const detail = errorDetails(error, error instanceof DOMException && error.name === 'TimeoutError');
      const durationMs = Math.round(performance.now() - started);
      setMode('unverified');
      setInit({ error: detail, durationMs });
      setConfig('The Teams configuration session could not be established.');
      if (route !== 'configure') result(route === 'meeting' ? 'A02' : 'A01', 'FAILED', 'SDK initialization or context request failed.', { error: detail }, 'unverified');
    });
    return () => { active = false; };
    // The SDK handshake runs once in this frame.
  }, []);

  function updateHostSupport() {
    const pickerAvailable = pickerSupported();
    const shareAvailable = sharingSupported();
    result('A06', pickerAvailable ? 'AVAILABLE' : 'UNSUPPORTED', 'People Picker host support check. Selection requires a separate click.', { apiAvailable: pickerAvailable }, 'teams');
    result('A07', shareAvailable ? 'AVAILABLE' : 'UNSUPPORTED', 'Share dialog host support check. Opening the dialog requires a separate click.', { apiAvailable: shareAvailable }, 'teams');
  }

  async function refresh() {
    const ticket = ++refreshSequence.current;
    try {
      const context = await refreshContext();
      if (ticket === refreshSequence.current) observeContext(context);
    } catch (error) {
      if (ticket === refreshSequence.current) result('A03', 'FAILED', 'Context refresh failed.', { error: errorDetails(error) });
    }
  }

  async function runProbe() {
    const ticket = epoch.current;
    try {
      const data = await passiveProbe();
      if (ticket !== epoch.current) return;
      setProbe(data);
      result('B01', 'AVAILABLE', 'Passive capability probe complete. See the media section for API and policy details.', { apiAvailable: data.mediaDevices, permission: 'Passive query only' });
    } catch (error) {
      if (ticket === epoch.current) result('B01', 'FAILED', 'Passive probe failed.', { error: errorDetails(error, true) });
    }
  }

  async function picker() {
    if (mode !== 'teams' || !pickerSupported()) return;
    const ticket = epoch.current;
    setPickerBusy(true);
    try {
      const selected = await openPicker();
      if (ticket !== epoch.current) return;
      const fields = selected.map(({ objectId, displayName, email }) => `ID ${objectId ? 'returned' : 'absent'}, display name ${displayName ? 'returned' : 'absent'}, email ${email ? 'returned' : 'absent'}`);
      result('A06', selected.length ? 'PASS' : 'INCONCLUSIVE', selected.length ? `Selected ${selected.length}. ${fields.join('; ')}.` : 'No selection returned. The dialog may have been cancelled.', { apiAvailable: true });
    } catch (error) {
      if (ticket === epoch.current) result('A06', errorStatus(error), errorStatus(error) === 'CANCELLED' ? 'Picker opened and the user cancelled it (SDK user abort).' : 'Picker closed or failed. See the SDK status.', { apiAvailable: true, error: errorDetails(error) });
    } finally { setPickerBusy(false); }
  }

  async function share() {
    if (mode !== 'teams' || !sharingSupported()) return;
    const ticket = epoch.current;
    setSharingBusy(true);
    try {
      await openShareDialog();
      if (ticket === epoch.current) result('A07', 'INCONCLUSIVE', 'The SDK request resolved. Observe whether the dialog opened and cancel from the host.', { apiAvailable: true });
    } catch (error) {
      if (ticket === epoch.current) result('A07', errorStatus(error), errorStatus(error) === 'CANCELLED' ? 'Share dialog opened and the user closed it without sending (SDK user abort).' : 'The dialog closed or failed. See the SDK status.', { apiAvailable: true, error: errorDetails(error) });
    } finally { setSharingBusy(false); }
  }

  const context = rawContext === undefined ? undefined : safeContext(rawContext);
  const value = (field: string) => {
    const entry = context?.[field];
    return entry?.state === 'returned' ? entry.value : entry?.state;
  };
  const environment = {
    appVersion: __APP_VERSION__, sdkVersion: __SDK_VERSION__, manifestVariant: variant, host: value('app.host.name'),
    clientType: value('app.host.clientType'), hostFrame: value('page.frameContext'),
    secureContext: isSecureContext, embedded, route, observedSurface: surface || undefined,
    os: os || undefined, clientBuild: clientBuild || undefined, meetingScenario: scenario || undefined,
    sdkInitMs: init.durationMs, sdkState: mode,
  };

  function evidence() {
    return {
      generatedAt: new Date().toISOString(), mode, environment, context, initialization: init, media,
      passiveProbe: probe, results: Object.fromEntries(testIds.map((id) => [id, {
        testId: id, action: cases[id], ...(results[id] ?? { status: 'NOT_RUN' }),
      }])), events,
      limitations: ['Context provides hints. It cannot establish identity or attendance.', 'Browser and mock tests cannot establish Teams behavior. An audio track or meter cannot establish its source.', 'Manual observations are operator reports.'],
    };
  }

  async function exportComparison() {
    try {
      const ticket = epoch.current;
      const comparison = await compareContextIds(rawContext, salt.trim());
      if (ticket !== epoch.current) return;
      download('teams-context-comparison.json', pretty({ environment, comparison }), 'application/json');
      setSalt('');
      setNotice('Comparison fingerprints downloaded.');
    } catch { setNotice('Could not compute comparison fingerprints.'); }
  }

  async function copyContext() {
    try {
      await navigator.clipboard.writeText(pretty(context));
      setNotice('Redacted context copied.');
    } catch {
      setNotice('Clipboard unavailable in this host. Use the JSON download.');
    }
  }

  function reset() {
    epoch.current++;
    refreshSequence.current++;
    capture.current?.reset();
    setResults(initialResults());
    setContext(mode === 'mock' ? mockContext : undefined);
    setEvents([]);
    setProbe(undefined);
    setConsent(false);
    setSalt('');
    setNotice('Local test data cleared. Refresh context to start a new run.');
    setObservation('');
    setRemoteConfirmed(false);
    setRetainVideo(false);
    setOs('');
    setClientBuild('');
    setSurface('');
    setScenario('');
    sampleDownloaded.current = false;
  }

  function recordManual() {
    if (!observation.trim()) return;
    if (manualCase === 'B05' && manualStatus === 'PASS' && (!remoteConfirmed || !sampleDownloaded.current)) {
      setNotice('Download a local sample and confirm the remote positive and negative controls before recording B05 as passed.');
      return;
    }
    result(manualCase, manualStatus, `Operator observation: ${sanitize(observation.trim())}`, results[manualCase]?.apiAvailable === undefined
      ? {} : { apiAvailable: results[manualCase]?.apiAvailable, permission: results[manualCase]?.permission, error: results[manualCase]?.error });
    setObservation('');
    setRemoteConfirmed(false);
    setNotice(`${manualCase} observation saved.`);
  }

  function startCapture(source: 'display' | 'microphone') {
    if (mode !== 'teams' && mode !== 'preview') return;
    if (source === 'microphone' && variant !== 'media') return;
    sampleDownloaded.current = false;
    setRemoteConfirmed(false);
    void capture.current?.start(source, consent, retainVideo);
  }

  function saveSample() {
    const sample = capture.current?.sampleBlob;
    if (!sample) return;
    const ext = sample.type.includes('mp4') ? 'm4a' : sample.type.includes('ogg') ? 'ogg' : 'webm';
    download(`synthetic-display-audio.${ext}`, sample, sample.type);
    sampleDownloaded.current = true;
    setNotice('Audio-only sample downloaded. Listen locally for the control phrase.');
  }

  const canCapture = consent && media.phase === 'idle' && (mode === 'teams' || mode === 'preview');
  const banner = mode === 'teams' ? (value('app.host.clientType') === 'web' ? 'TEAMS WEB · COMPARISON HOST' : 'TEAMS HOST CONNECTED')
    : mode === 'mock' ? 'SYNTHETIC MOCK · NOT RUN IN TEAMS' : mode === 'connecting' ? 'CONNECTING TO TEAMS' : 'NOT RUN IN TEAMS';

  return <main data-theme={theme}>
    <header>
      <p className="banner">{banner}</p>
      <h1>Teams Tab Lab</h1>
      <p>Inspect context, permissions and audio tracks in a consenting synthetic test.</p>
    </header>
    {route === 'configure' ? <section aria-label="Meeting configuration">
      <h2>Meeting configuration</h2>
      <p>{mode === 'preview' || mode === 'mock' ? 'Open this route from Add app in a Teams meeting to configure the tab.' : config}</p>
      <p>Package variant: {variant}</p>
      <fieldset className="check"><legend>Tab to add</legend>
        <label className="check"><input type="radio" name="target" checked={tabTarget === 'notes'} onChange={() => setTabTarget('notes')} /> Toplantı Notları (internal transcription)</label>
        <label className="check"><input type="radio" name="target" checked={tabTarget === 'lab'} onChange={() => setTabTarget('lab')} /> Teams Tab Lab (diagnostics)</label>
      </fieldset>
      {init.error && <p role="alert">{init.error.name}: {init.error.message}</p>}
    </section> : <>
      <section aria-labelledby="environment">
        <h2 id="environment">Environment</h2>
        <dl className="environment">{Object.entries(environment).map(([key, detail]) =>
          <div key={key}><dt>{key}</dt><dd>{String(detail ?? 'missing')}</dd></div>)}</dl>
        {init.error && <p role="alert">{init.error.name}: {init.error.message}</p>}
        <div className="fields">
          <label>OS / version<input value={os} onChange={(event) => setOs(allowedMetadata(event.target.value))} placeholder="macOS 27.0.1" /></label>
          <label>Teams client build<input value={clientBuild} onChange={(event) => setClientBuild(allowedMetadata(event.target.value))} placeholder="From Teams About" /></label>
          <label>Observed surface<select value={surface} onChange={(event) => setSurface(event.target.value)}>
            <option value="">Unspecified</option>{['Personal tab', 'Meeting side panel', 'Meeting chat', 'Meeting details', 'Browser preview'].map((item) => <option key={item}>{item}</option>)}
          </select></label>
          <label>Meeting scenario<select value={scenario} onChange={(event) => setScenario(event.target.value)}>
            <option value="">Unspecified</option>{['Scheduled synthetic', 'Recurring synthetic', 'Synthetic rejoin', 'Synthetic channel meeting', 'Browser control', 'Windows VM'].map((item) => <option key={item}>{item}</option>)}
          </select></label>
        </div>
      </section>

      <section aria-labelledby="context">
        <h2 id="context">Context</h2>
        <div className="actions">
          <button disabled={mode !== 'teams'} onClick={() => void refresh()}>Refresh context</button>
          <button disabled={!context} onClick={() => void copyContext()}>Copy redacted JSON</button>
        </div>
        {context ? <details><summary>Selected fields</summary><pre>{pretty(context)}</pre></details> : <p>No context available.</p>}
        {mode === 'teams' && <details>
          <summary>Compare meeting and chat fingerprints</summary>
          <p>Share a random test-only passphrase offline with the second participant. Keep the passphrase out of evidence.</p>
          <label>Comparison passphrase<input type="password" autoComplete="off" minLength={16} value={salt} onChange={(event) => setSalt(event.target.value)} /></label>
          <button disabled={!context || salt.trim().length < 16} onClick={() => void exportComparison()}>Download comparison</button>
        </details>}
      </section>

      <section aria-labelledby="media">
        <h2 id="media">Media experiments</h2>
        <div className="actions"><button onClick={() => void runProbe()}>Run passive probe</button></div>
        {probe && <details open><summary>API and permission observations</summary><pre>{pretty(probe)}</pre></details>}
        <p>Use only consenting test accounts and synthetic content. The host chooses the source and asks permission. Stop if unrelated audio could be included.</p>
        <label className="check"><input type="checkbox" checked={consent} onChange={(event) => {
          setConsent(event.target.checked);
          if (!event.target.checked) capture.current?.reset();
        }} /> Everyone involved agreed to this synthetic capture test.</label>
        <label className="check"><input type="checkbox" checked={retainVideo} disabled={media.phase !== 'idle'} onChange={(event) => setRetainVideo(event.target.checked)} /> Retain the unused display track because an earlier test showed audio depends on it.</label>
        <div className="actions">
          <button disabled={!canCapture || variant !== 'media'} onClick={() => startCapture('microphone')}>Test microphone</button>
          <button disabled={!canCapture} onClick={() => startCapture('display')}>Test display audio</button>
          <button disabled={media.phase === 'idle'} onClick={() => capture.current?.stop('Operator stopped capture')}>Stop capture</button>
          {media.videoLive > 0 && <button onClick={() => capture.current?.releaseVideo()}>Release display track</button>}
        </div>
        {variant === 'baseline' && <p>Microphone requires the separate media package. Display capture depends on this host’s Web API policy.</p>}
        {variant === 'media' && <p>The media declaration covers microphone and camera. This lab requests microphone only. In Teams web, check App permissions and browser permissions. Desktop meeting tabs may block device permissions.</p>}
        <p className="readout">{media.phase === 'requesting' ? 'Waiting for the host picker' : `${media.phase} · ${formatTime(media.elapsedMs)}`} · {media.audioTracks.filter((track) => track.state === 'live').length} live audio · {media.videoLive} live display</p>
        <label className="meter">RMS <meter min={0} max={1} value={Math.min(1, media.rms)} />{media.rms.toFixed(5)}</label>
        <label className="meter">Peak <meter min={0} max={1} value={Math.min(1, media.peak)} />{media.peak.toFixed(5)}</label>
        <p>Maximum RMS {media.maxRms.toFixed(5)} · maximum peak {media.maxPeak.toFixed(5)}{media.meter ? ` · meter ${media.meter}` : ''}</p>
        {media.source && <details><summary>Track settings</summary><pre>{pretty({ source: media.source, displaySurface: media.displaySurface ?? 'unknown', audio: media.audioTracks })}</pre></details>}
        <div className="actions">
          <button disabled={!consent || media.source !== 'display' || media.phase !== 'active' || media.sample === 'recording' || !recorderTypes().length} onClick={() => capture.current?.recordSample()}>Record 8-second audio sample</button>
          <button disabled={!consent || media.sample !== 'ready'} onClick={saveSample}>Download audio sample</button>
          <button disabled={media.sample === 'none'} onClick={() => capture.current?.clearSample()}>Discard sample</button>
        </div>
        {media.sample === 'recording' && <p role="status">Recording an audio-only sample in local memory.</p>}
      </section>

      <section aria-labelledby="people">
        <h2 id="people">People and sharing</h2>
        <p>Choose one consenting account in the picker, or open the sample-link share dialog and cancel. The picker cannot establish attendance.</p>
        <div className="actions">
          <button disabled={mode !== 'teams' || !pickerSupported() || pickerBusy} onClick={() => void picker()}>Open People Picker</button>
          <button disabled={mode !== 'teams' || !sharingSupported() || sharingBusy} onClick={() => void share()}>Open sample share dialog</button>
        </div>
      </section>

      <section aria-labelledby="lifecycle">
        <h2 id="lifecycle">Lifecycle</h2>
        <p>Heartbeat every five seconds while the frame runs. Hiding the document stops active capture. Closing the frame can prevent its final events from being recorded.</p>
        <details><summary>Recent events ({events.length})</summary><ol className="event-log">{events.slice(-20).reverse().map((entry, index) =>
          <li key={index}><time>{entry.time}</time> · {entry.event}{entry.detail && ` · ${entry.detail}`}</li>)}</ol></details>
      </section>

      <section aria-labelledby="matrix">
        <h2 id="matrix">Capability matrix</h2>
        <div className="table-scroll" tabIndex={0} aria-label="Capability matrix results"><table><thead><tr><th scope="col">Test</th><th scope="col">Result</th></tr></thead>
          <tbody>{testIds.map((id) => {
            const entry = results[id];
            return <tr key={id}><th scope="row">{id} · {cases[id]}</th><td>
              <strong>{entry?.status ?? 'NOT_RUN'}</strong>
              {entry && <><span>{entry.observation}</span><time>{entry.time}</time></>}
              {entry?.error && <span>{entry.error.name}: {entry.error.message}</span>}
            </td></tr>;
          })}</tbody>
        </table></div>
        <details><summary>Record an operator observation</summary>
          <div className="fields">
            <label>Test<select value={manualCase} onChange={(event) => {
              setManualCase(event.target.value as TestId); setRemoteConfirmed(false);
            }}>{[...manualCases, 'A07', 'B02'].map((id) => <option key={id} value={id}>{id} · {cases[id as TestId]}</option>)}</select></label>
            <label>Status<select value={manualStatus} onChange={(event) => setManualStatus(event.target.value as Status)}>
              {statuses.map((status) => <option key={status}>{status}</option>)}
            </select></label>
          </div>
          <label>Observation<textarea value={observation} maxLength={500} onChange={(event) => setObservation(event.target.value)} placeholder="Use synthetic labels. Omit names, account and device IDs, and credentials." /></label>
          {manualCase === 'B05' && manualStatus === 'PASS' && <label className="check"><input type="checkbox" checked={remoteConfirmed} onChange={(event) => setRemoteConfirmed(event.target.checked)} /> The downloaded sample contained B’s control phrase. A’s local speech and silence controls excluded a local or ambient source.</label>}
          <button disabled={!observation.trim()} onClick={recordManual}>Save observation</button>
        </details>
      </section>

      <section aria-labelledby="evidence">
        <h2 id="evidence">Evidence</h2>
        <p>Results stay in this frame until downloaded. Review exports locally before sharing.</p>
        <div className="actions">
          <button onClick={() => download('teams-lab-evidence.json', pretty(evidence()), 'application/json')}>Download JSON</button>
          <button onClick={() => download('teams-lab-summary.md', summaryMarkdown(evidence()), 'text/markdown')}>Download Markdown</button>
          <button onClick={() => download('teams-lab-events.jsonl', events.map((entry) => JSON.stringify(entry)).join('\n'), 'text/plain')}>Download event log</button>
          <button onClick={reset}>Stop and clear test data</button>
        </div>
        {notice && <p role="status">{notice}</p>}
      </section>
    </>}
  </main>;
}
