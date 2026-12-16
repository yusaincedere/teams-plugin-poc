// Client for any OpenAI-style transcription engine: faster-whisper (speaches) on Linux
// GPU servers, or whisper.cpp's server started with --inference-path /v1/audio/transcriptions.
import { encodeWav } from './notesCore.ts';
import type { EngineResult } from './quality.ts';

interface VerboseSegment { avg_logprob?: number; no_speech_prob?: number; compression_ratio?: number }

const mean = (values: Array<number | undefined>) => {
  const known = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : undefined;
};

export async function transcribe(engineUrl: string, { pcm, prompt, language, model }: { pcm: Int16Array; prompt: string; language: string; model: string }, timeoutMs = 60_000): Promise<EngineResult> {
  const form = new FormData();
  form.append('file', new Blob([encodeWav(pcm)], { type: 'audio/wav' }), 'utterance.wav');
  form.append('model', model);
  form.append('language', language);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (prompt) form.append('prompt', prompt);
  const response = await fetch(`${engineUrl.replace(/\/$/, '')}/v1/audio/transcriptions`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`engine ${response.status}`);
  const body = await response.json() as { text?: string; segments?: VerboseSegment[] };
  const segments = body.segments ?? [];
  return {
    // whisper.cpp ends segments with a newline, even inside a word; new words carry their own space.
    text: (body.text ?? '').replace(/\r?\n/g, '').replace(/\s+/g, ' ').trim(),
    avgLogprob: mean(segments.map((s) => s.avg_logprob)),
    noSpeechProb: mean(segments.map((s) => s.no_speech_prob)),
    compressionRatio: mean(segments.map((s) => s.compression_ratio)),
  };
}
