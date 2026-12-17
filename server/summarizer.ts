// Writes the summaries of finished recordings, one at a time per server. Jobs are rows in the summaries table,
// so any number of servers can share them. Nothing is sent unless its highest possible cost fits under the monthly cap.
import { setTimeout as sleep } from 'node:timers/promises';
import { SummaryError, type SummaryWriter } from './claude.ts';
import type { Repo } from './db.ts';
import { summaryText } from './summaryCore.ts';
import type { Words } from './words.ts';

const MAX_TRIES = 3;

export interface SummarizerOptions { repo: Repo; words: Words; writer: SummaryWriter; capUsd: number; onChange: (meetingKey: string, sessionId: string) => Promise<unknown>; idleMs?: number; retryMs?: number }

export function startSummarizer({ repo, words, writer, capUsd, onChange, idleMs = 2000, retryMs = 30_000 }: SummarizerOptions) {
  const abort = new AbortController();
  const changed = (meetingKey: string, id: string) => onChange(meetingKey, id).catch(() => undefined);

  /** Returns false when there was nothing to do. */
  async function next() {
    const job = await repo.claimSummary();
    if (!job) return false;
    const { session, tries } = job;
    if (tries > MAX_TRIES) { await repo.failSummary(session.id); await changed(session.meetingKey, session.id); return true; } // the server stopped during every try
    const [said, old, glossary] = await Promise.all([words.text(session.id), repo.oldSummary(session.id), repo.glossary()]);
    // The words are only in memory, so after a restart or a long wait for budget there may be nothing left.
    if (!said && !old) { await repo.failSummary(session.id); await changed(session.meetingKey, session.id); return true; }
    const source = said ? { source: 'speech' as const, text: said } : { source: 'summary' as const, text: summaryText(session.title, old!) };
    const input = { title: session.title, startedAt: session.startedAt, terms: [...new Set([...session.terms, ...glossary])], ...source };
    const spend = await repo.reserveSpend({ sessionId: session.id, model: writer.model, usd: writer.worstCaseUsd(input), capUsd });
    if (!spend) {
      await repo.postponeSummary(session.id, retryMs, 'budget');
      await changed(session.meetingKey, session.id);
      return true;
    }
    await changed(session.meetingKey, session.id);
    try {
      const { content, ...cost } = await writer.write(input, abort.signal);
      await repo.settleSpend(spend, cost);
      await repo.finishSummary(session.id, writer.model, content);
      await words.forget(session.id);
    } catch (error) {
      const known = error instanceof SummaryError ? error : new SummaryError((error as Error).message, { retry: false });
      console.error('Summary failed:', known.message);
      if (known.usd !== undefined) await repo.settleSpend(spend, { usd: known.usd });
      if (known.retry && tries < MAX_TRIES) await repo.postponeSummary(session.id, retryMs * 2 ** (tries - 1));
      else await repo.failSummary(session.id);
    }
    await changed(session.meetingKey, session.id);
    return true;
  }

  const loop = (async () => {
    while (!abort.signal.aborted) {
      const busy = await next().catch((error: Error) => { console.error('Summaries are stuck:', error.message); return false; });
      if (!busy) await sleep(idleMs, undefined, { signal: abort.signal }).catch(() => undefined);
    }
  })();

  return { async stop() { abort.abort(); await loop; } };
}
