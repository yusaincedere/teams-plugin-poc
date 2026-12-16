export const cases = {
  A01: 'Personal tab initialization', A02: 'Meeting context and identifiers',
  A03: 'Selected context fields', A04: 'Cross-user and occurrence comparison',
  A05: 'Panel, tab and rejoin lifecycle', A06: 'People Picker', A07: 'Share dialog',
  A08: 'Meeting metadata availability', B01: 'Passive media and permissions probe',
  B02: 'Local microphone', B03: 'Display audio picker', B04: 'Source comparison',
  B05: 'Remote audio controls and sample review', B06: 'Desktop host comparison',
  B07: 'Capture lifecycle and cleanup', B08: 'Call health and performance',
  C01: 'Teams-generated live captions API', C02: 'Native caption toggle observation',
  C03: 'Participant fields and attendance limits',
} as const;

export type TestId = keyof typeof cases;
export const statuses = ['NOT_RUN', 'AVAILABLE', 'UNSUPPORTED', 'DENIED', 'CANCELLED', 'FAILED', 'INCONCLUSIVE', 'PASS', 'NOT_APPLICABLE'] as const;
export type Status = typeof statuses[number];
export type Mode = 'preview' | 'mock' | 'connecting' | 'teams' | 'unverified';
export type Result = { status: Status; time: string; observation: string; error?: { name: string; message: string }; apiAvailable?: boolean; permission?: string };
export type EventEntry = { time: string; elapsedMs: number; event: string; detail?: string };
export const manualCases: TestId[] = ['A04', 'A05', 'A08', 'B04', 'B05', 'B06', 'B07', 'B08', 'C02', 'C03'];

export function sanitize(message: string) {
  return message
    .replace(/(?:Bearer\s+\S+|https?:\/\/\S+|[\w.+%-]+@[\w.-]+|19:[^\s,]+|eyJ[\w.-]+|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:token|secret|password|deviceId|groupId)\s*[:=]\s*\S+)/gi, '[redacted]')
    .slice(0, 500);
}

export function errorDetails(error: unknown, exposeBrowserMessage = false) {
  if (error instanceof Error) {
    return { name: sanitize(error.name), message: exposeBrowserMessage ? sanitize(error.message) : 'Operation failed. Raw host message withheld.' };
  }
  const code = error && typeof error === 'object' && 'errorCode' in error ? error.errorCode : undefined;
  return { name: typeof code === 'number' ? `SDK error ${code}` : 'Error', message: 'Raw host message withheld.' };
}

// TeamsJS ErrorCode.USER_ABORT: the user dismissed a host dialog or picker.
const SDK_USER_ABORT = 8000;

export function errorStatus(error: unknown): Status {
  if (error && typeof error === 'object' && 'errorCode' in error && error.errorCode === SDK_USER_ABORT) return 'CANCELLED';
  if (error instanceof Error && ['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(error.name)) return 'DENIED';
  if (error instanceof Error && error.name === 'NotSupportedError') return 'UNSUPPORTED';
  return 'FAILED';
}

export function resultForMode(mode: Mode, status: Status): Status {
  return status === 'PASS' && mode !== 'teams' ? 'INCONCLUSIVE' : status;
}

export function initialResults(): Partial<Record<TestId, Result>> {
  return { C01: { status: 'UNSUPPORTED', time: '2026-12-10', apiAvailable: false, observation: 'UNAVAILABLE — NO DOCUMENTED API. Documentation and installed public SDK review.' } };
}

function markdownCell(value: string) {
  return value.replace(/[\\|<>&`\r\n]/g, ' ');
}

export function summaryMarkdown(report: { mode: Mode; generatedAt: string; environment: object; results: Partial<Record<TestId, Result>> }) {
  const rows = Object.entries(cases).map(([id, action]) => {
    const result = report.results[id as TestId];
    const detail = [result?.observation, result?.error && `${result.error.name}: ${result.error.message}`].filter(Boolean).join(' ');
    return `| ${id} | ${action} | ${result?.status ?? 'NOT_RUN'} | ${result?.time ?? ''} | ${markdownCell(detail)} |`;
  });
  const environment = Object.entries(report.environment).map(([key, value]) => `- ${key} = ${markdownCell(String(value ?? 'missing'))}`);
  return ['# Teams Tab Lab', '', `Mode: ${report.mode}`, `Exported: ${report.generatedAt}`, '', ...environment, '', '| ID | Action | Status | UTC | Observation |', '|---|---|---|---|---|', ...rows, '', 'A meter reading alone cannot establish audio source.'].join('\n');
}

export function download(name: string, body: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
