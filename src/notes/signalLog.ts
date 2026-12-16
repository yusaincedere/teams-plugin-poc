// Dev-server-only, like src/teams/debugDump.ts: writes sound levels and Teams' speaking signal to .debug/signal.log,
// to see why mute was or wasn't followed. Never audio or text. Compiled to a no-op in the build.
declare const __DEBUG_CONTEXT__: boolean;

const enabled = typeof __DEBUG_CONTEXT__ !== 'undefined' && __DEBUG_CONTEXT__;
let rows: string[] = [];

function send() {
  const body = rows.join('\n');
  rows = [];
  void fetch('/__debug/signal', { method: 'POST', body }).catch(() => undefined);
}

export function logSignal(row: string) {
  if (!enabled) return;
  if (!rows.length) setTimeout(send, 1000);
  rows.push(`${new Date().toISOString().slice(11, 23)} ${row}`);
}
