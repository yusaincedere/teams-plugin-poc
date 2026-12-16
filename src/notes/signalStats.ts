export interface Sample { voice: boolean; teams: boolean }
export interface PhaseStats { voiceMs: number; coverage: number; delayMs?: number; longestMs: number }

/** How much of this person's speech Teams reported as speaking (0–1), how late it reacted, and its longest unbroken report. */
export function measurePhase(samples: Sample[], stepMs: number): PhaseStats {
  const spoken = samples.filter((s) => s.voice);
  const firstVoice = samples.findIndex((s) => s.voice);
  const firstTeams = firstVoice < 0 ? -1 : samples.findIndex((s, i) => i >= firstVoice && s.teams);
  let run = 0;
  let longest = 0;
  for (const s of samples) { run = s.teams ? run + 1 : 0; longest = Math.max(longest, run); }
  return {
    voiceMs: spoken.length * stepMs,
    coverage: spoken.length ? spoken.filter((s) => s.teams).length / spoken.length : 0,
    delayMs: firstTeams < 0 ? undefined : (firstTeams - firstVoice) * stepMs,
    longestMs: longest * stepMs,
  };
}
