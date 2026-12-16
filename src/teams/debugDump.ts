// Dev-server-only debugging aid: sends the unredacted Teams context to the local
// Vite dev server, which writes it under .debug/ (gitignored). The build and
// `vite preview` compile this to a no-op because __DEBUG_CONTEXT__ is false there.
declare const __DEBUG_CONTEXT__: boolean;

export function dumpRawContext(route: string, context: unknown) {
  // typeof guard: a dev server started before this define existed leaves it undeclared.
  if (typeof __DEBUG_CONTEXT__ === 'undefined' || !__DEBUG_CONTEXT__) return;
  const frame = (context as { page?: { frameContext?: unknown } } | null)?.page?.frameContext;
  const body = JSON.stringify({ capturedAt: new Date().toISOString(), route, frameContext: frame ?? null, context }, null, 2);
  void fetch('/__debug/context', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => undefined);
}
