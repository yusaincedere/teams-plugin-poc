export type SessionMode = 'preview' | 'mock' | 'connecting';

export function selectMode(embedded: boolean, mock: boolean): SessionMode {
  if (embedded) return 'connecting';
  return mock ? 'mock' : 'preview';
}

export async function bounded<T>(operation: () => Promise<T>, ms = 5_000): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new DOMException('The operation timed out.', 'TimeoutError')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function initializeHost<T>(
  initialize: () => Promise<void>,
  getContext: () => Promise<T>,
  timeoutMs = 5_000,
) {
  const start = performance.now();
  await bounded(initialize, timeoutMs);
  const durationMs = Math.round(performance.now() - start);
  const context = await bounded(getContext, timeoutMs);
  return { context, durationMs };
}

