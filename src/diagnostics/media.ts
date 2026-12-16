import { errorDetails, errorStatus, type Status } from './evidence.ts';

type Source = 'microphone' | 'display';
type Policy = { allowsFeature: (feature: string) => boolean; features?: () => string[] };

export const audioTypes = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
export const captureLimitMs = 60_000;
export const sampleLimitMs = 8_000;

export function policyFor(feature: 'microphone' | 'display-capture', doc = globalThis.document) {
  const policies = doc as Document & { permissionsPolicy?: Policy; featurePolicy?: Policy };
  const policy = policies?.permissionsPolicy ?? policies?.featurePolicy;
  try {
    // Some engines return false for feature names they do not recognize.
    if (!policy?.features?.().includes(feature)) return 'unknown';
    return policy.allowsFeature(feature) ? 'allowed' : 'blocked';
  } catch { return 'unknown'; }
}

export function recorderTypes() {
  return typeof MediaRecorder !== 'undefined'
    ? audioTypes.filter((type) => MediaRecorder.isTypeSupported(type))
    : [];
}

export async function passiveProbe() {
  const devices = navigator.mediaDevices;
  const result = {
    secureContext: isSecureContext,
    mediaDevices: Boolean(devices),
    getUserMedia: typeof devices?.getUserMedia === 'function',
    getDisplayMedia: typeof devices?.getDisplayMedia === 'function',
    mediaRecorder: typeof MediaRecorder !== 'undefined',
    audioTypes: recorderTypes(),
    webAudio: typeof AudioContext !== 'undefined',
    microphonePolicy: policyFor('microphone'),
    displayPolicy: policyFor('display-capture'),
    permissionQueries: {} as Record<string, unknown>,
  };
  await Promise.all(['microphone', 'display-capture'].map(async (name) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      result.permissionQueries[name] = navigator.permissions?.query
        ? (await Promise.race([
          navigator.permissions.query({ name: name as PermissionName }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new DOMException('Permission query timed out.', 'TimeoutError')), 2_000);
          }),
        ])).state
        : 'Query API unavailable';
    } catch (error) {
      result.permissionQueries[name] = errorDetails(error, true);
    } finally {
      clearTimeout(timer);
    }
  }));
  return result;
}

type TrackSummary = {
  state: MediaStreamTrackState;
  muted: boolean;
  sampleRate?: number;
  channelCount?: number;
  echoCancellation?: boolean | string;
  noiseSuppression?: boolean;
};
export type MediaSnapshot = {
  phase: 'idle' | 'requesting' | 'active';
  source?: Source;
  elapsedMs: number;
  rms: number;
  peak: number;
  maxRms: number;
  maxPeak: number;
  audioTracks: TrackSummary[];
  videoLive: number;
  displaySurface?: string;
  meter?: string;
  sample: 'none' | 'recording' | 'ready';
};

type MediaOutcome = {
  status: Status; observation: string; apiAvailable: boolean; permission: string;
  error?: { name: string; message: string };
};

export const idleMedia: MediaSnapshot = {
  phase: 'idle', elapsedMs: 0, rms: 0, peak: 0, maxRms: 0, maxPeak: 0,
  audioTracks: [], videoLive: 0, sample: 'none',
};

export function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    if (track.readyState !== 'ended') track.stop();
  }
}

function summarizeAudio(track: MediaStreamTrack): TrackSummary {
  const { sampleRate, channelCount, echoCancellation, noiseSuppression } = track.getSettings();
  return { state: track.readyState, muted: track.muted, sampleRate, channelCount, echoCancellation, noiseSuppression };
}

/**
 * Owns every source track as soon as a picker resolves. Generation checks dispose
 * late streams after cancellation. The analyser and recorder get audio tracks only.
 */
export class Capture {
  private generation = 0;
  private state = idleMedia;
  private stream?: MediaStream;
  private audio?: MediaStream;
  private context?: AudioContext;
  private removeTrackListeners: (() => void)[] = [];
  private tick?: ReturnType<typeof setInterval>;
  private limit?: ReturnType<typeof setTimeout>;
  private sampleTimer?: ReturnType<typeof setTimeout>;
  private recorder?: MediaRecorder;
  private sample?: Blob;
  private started = 0;

  private readonly update: (state: MediaSnapshot) => void;
  private readonly result: (source: Source, outcome: MediaOutcome) => void;
  private readonly event: (message: string, detail?: string) => void;

  constructor(update: Capture['update'], result: Capture['result'], event: Capture['event']) {
    this.update = update;
    this.result = result;
    this.event = event;
  }

  get phase() { return this.state.phase; }
  get sampleBlob() { return this.sample; }

  private publish(patch: Partial<MediaSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.update(this.state);
  }

  async start(source: Source, consent: boolean, retainVideo = false) {
    if (!consent || this.phase !== 'idle') return;
    this.clearSample();
    const devices = navigator.mediaDevices;
    const method = source === 'microphone' ? devices?.getUserMedia : devices?.getDisplayMedia;
    if (!isSecureContext || typeof method !== 'function') {
      this.result(source, { status: 'UNSUPPORTED', observation: 'Secure capture API unavailable.', apiAvailable: false, permission: 'Not requested' });
      return;
    }
    const feature = source === 'microphone' ? 'microphone' : 'display-capture';
    if (policyFor(feature) === 'blocked') {
      this.result(source, { status: 'DENIED', observation: 'Permissions Policy blocks this feature in the current document.', apiAvailable: true, permission: 'Blocked by policy' });
      return;
    }

    const generation = ++this.generation;
    this.publish({ ...idleMedia, source, phase: 'requesting' });
    this.event('Capture requested', source);
    try {
      // No await before this invocation. Display capture requires the click's transient activation.
      const stream = await (source === 'microphone'
        ? devices.getUserMedia({ audio: true, video: false })
        : devices.getDisplayMedia({ video: true, audio: true }));
      if (generation !== this.generation) {
        stopTracks(stream);
        return;
      }
      this.stream = stream;
      if (document.visibilityState === 'hidden') {
        this.result(source, { status: 'INCONCLUSIVE', observation: 'Capture returned after the panel became hidden. All tracks released.', apiAvailable: true, permission: 'Stream returned' });
        this.stop('Panel hidden');
        return;
      }
      const audio = stream.getAudioTracks();
      const video = stream.getVideoTracks();
      const surface = video[0]?.getSettings().displaySurface;
      const displaySurface = surface && ['browser', 'window', 'monitor'].includes(surface) ? surface : undefined;
      this.publish({ displaySurface, audioTracks: audio.map(summarizeAudio), videoLive: video.filter((track) => track.readyState === 'live').length });
      if (!audio.some((track) => track.readyState === 'live')) {
        this.result(source, { status: 'UNSUPPORTED', observation: 'The picker returned no live audio tracks. All tracks released.', apiAvailable: true, permission: 'Stream returned without live audio' });
        this.stop('No live audio tracks');
        return;
      }
      this.audio = new MediaStream(audio);
      this.started = performance.now();
      for (const track of stream.getTracks()) {
        for (const type of ['mute', 'unmute', 'ended'] as const) {
          const listener = () => {
            this.event(`Track ${type}`, track.kind);
            if (type === 'ended') this.stop('Source track ended');
            else this.publish({ audioTracks: audio.map(summarizeAudio) });
          };
          track.addEventListener(type, listener);
          this.removeTrackListeners.push(() => track.removeEventListener(type, listener));
        }
      }
      this.publish({ phase: 'active' });
      this.startMeter(this.audio, stream);
      if (source === 'display' && !retainVideo) this.releaseVideo();
      this.limit = setTimeout(() => this.stop('Capture time limit reached'), captureLimitMs);
      this.result(source, {
        status: source === 'microphone' ? 'AVAILABLE' : 'INCONCLUSIVE',
        observation: source === 'microphone'
          ? 'Live local microphone track returned. Observe the meter for the microphone control.'
          : 'Live display-audio track returned. Verify the audio source with the two-person controls.',
        apiAvailable: true, permission: 'Stream returned',
      });
    } catch (error) {
      if (generation !== this.generation) return;
      const status = errorStatus(error);
      this.result(source, {
        status, observation: 'Capture request did not yield an audio session.',
        apiAvailable: true, permission: status === 'DENIED' ? 'Denied or cancelled' : 'Undetermined',
        error: errorDetails(error, true),
      });
      this.stop('Capture failed');
    }
  }

  private startMeter(audio: MediaStream, source: MediaStream) {
    let analyser: AnalyserNode | undefined;
    let samples: Float32Array<ArrayBuffer> | undefined;
    try {
      this.context = new AudioContext();
      analyser = this.context.createAnalyser();
      samples = new Float32Array(analyser.fftSize);
      this.context.createMediaStreamSource(audio).connect(analyser);
      // No connection to destination. The meter does not play captured audio.
      void this.context.resume().catch(() => {
        if (this.audio === audio) this.publish({ meter: 'Web Audio could not resume' });
      });
    } catch {
      this.publish({ meter: 'Web Audio unavailable' });
    }
    this.tick = setInterval(() => {
      let rms = 0;
      let peak = 0;
      const state = this.context?.state;
      if (analyser && samples && state === 'running') {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          sum += sample * sample;
          peak = Math.max(peak, Math.abs(sample));
        }
        rms = Math.sqrt(sum / samples.length);
      }
      this.publish({
        elapsedMs: Math.round(performance.now() - this.started), rms, peak,
        maxRms: Math.max(rms, this.state.maxRms), maxPeak: Math.max(peak, this.state.maxPeak),
        audioTracks: audio.getAudioTracks().map(summarizeAudio),
        videoLive: source.getVideoTracks().filter((track) => track.readyState === 'live').length,
        meter: state ?? this.state.meter,
      });
    }, 200);
  }

  releaseVideo() {
    const tracks = this.stream?.getVideoTracks().filter((track) => track.readyState === 'live') ?? [];
    if (!tracks.length) return;
    for (const track of tracks) track.stop();
    this.publish({ videoLive: 0 });
    this.event('Display video track released', 'Observe whether audio survives.');
  }

  recordSample() {
    if (this.phase !== 'active' || this.state.source !== 'display' || !this.audio || this.recorder) return;
    const mimeType = recorderTypes()[0];
    if (!mimeType) {
      this.event('No compatible audio recording MIME type');
      return;
    }
    try {
      const recorder = new MediaRecorder(this.audio, { mimeType, audioBitsPerSecond: 64_000 });
      this.sample = undefined;
      this.recorder = recorder;
      const chunks: Blob[] = [];
      let bytes = 0;
      recorder.ondataavailable = (event) => {
        bytes += event.data.size;
        if (bytes <= 2_000_000) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (this.recorder !== recorder) return;
        this.clearSample();
        this.event('Audio sample recording failed');
      };
      recorder.onstop = () => {
        if (this.recorder !== recorder) return;
        clearTimeout(this.sampleTimer);
        this.recorder = undefined;
        if (bytes > 0 && bytes <= 2_000_000) this.sample = new Blob(chunks, { type: mimeType });
        this.publish({ sample: this.sample ? 'ready' : 'none' });
      };
      recorder.start(250);
      this.publish({ sample: 'recording' });
      this.event('Requested audio-only sample', 'Up to eight seconds, held in memory.');
      this.sampleTimer = setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop();
      }, sampleLimitMs);
    } catch {
      this.clearSample();
      this.event('Audio sample could not start');
    }
  }

  clearSample() {
    clearTimeout(this.sampleTimer);
    const recorder = this.recorder;
    this.recorder = undefined;
    this.sample = undefined;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    this.publish({ sample: 'none' });
  }

  stop(reason: string) {
    ++this.generation;
    const wasRunning = this.phase !== 'idle';
    clearInterval(this.tick);
    clearTimeout(this.limit);
    clearTimeout(this.sampleTimer);
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.removeTrackListeners.splice(0).forEach((remove) => remove());
    if (this.stream) stopTracks(this.stream);
    if (this.context) void this.context.close().catch(() => {});
    this.publish({
      phase: 'idle',
      rms: 0, peak: 0,
      audioTracks: this.stream?.getAudioTracks().map(summarizeAudio) ?? this.state.audioTracks,
      videoLive: 0,
      elapsedMs: this.phase === 'active' ? Math.round(performance.now() - this.started) : this.state.elapsedMs,
    });
    this.stream = undefined;
    this.audio = undefined;
    this.context = undefined;
    if (wasRunning) this.event('Capture stopped', reason);
  }

  reset() {
    this.clearSample();
    this.stop('Reset or page exit');
    this.publish(idleMedia);
  }
}
