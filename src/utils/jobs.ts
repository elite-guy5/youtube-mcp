import { createHash } from 'node:crypto';
import type { ToolResult } from '../types.js';

type Job = { status: 'running' } | { status: 'done'; result: ToolResult };

export const textResult = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });
export const errorResult = (text: string): ToolResult => ({ ...textResult(text), isError: true });

/** Same fields give the same key, whatever their order. */
export function jobKey(fields: Record<string, string>): string {
  const sorted = Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

/** Runs slow work without blocking the tool call. State is in memory and is lost on restart. */
export class JobTracker {
  private jobs = new Map<string, Job>();

  get(key: string): Job | undefined {
    return this.jobs.get(key);
  }

  /**
   * Returns the result if work finishes within earlyReturnMs, otherwise a job key to poll.
   * A key that is already running is never started twice. The signal aborts at hardTimeoutMs.
   */
  async run(
    options: { key: string; earlyReturnMs: number; hardTimeoutMs: number; note?: () => string },
    work: (signal: AbortSignal) => Promise<ToolResult>
  ): Promise<ToolResult> {
    const { key, earlyReturnMs, hardTimeoutMs } = options;
    if (this.jobs.get(key)?.status === 'running') return this.runningResult(key);
    this.jobs.set(key, { status: 'running' });

    const controller = new AbortController();
    const hardTimer = setTimeout(() => controller.abort(), hardTimeoutMs);
    // Never rejects, so a failure after the early return cannot crash the server.
    const finished = (async () => {
      let result: ToolResult;
      try {
        result = await work(controller.signal);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        result = errorResult(controller.signal.aborted
          ? `Error: stopped after the ${hardTimeoutMs / 1000}s time limit: ${reason}`
          : `Error: ${reason}`);
      } finally {
        clearTimeout(hardTimer);
      }
      this.jobs.set(key, { status: 'done', result });
      return result;
    })();

    let earlyTimer: NodeJS.Timeout | undefined;
    const early = new Promise<ToolResult>(resolve => {
      earlyTimer = setTimeout(() => resolve(this.runningResult(key, options.note?.())), earlyReturnMs);
    });
    try {
      return await Promise.race([finished, early]);
    } finally {
      clearTimeout(earlyTimer);
    }
  }

  private runningResult(key: string, note = 'Job is still running.'): ToolResult {
    return textResult(JSON.stringify({
      status: 'running',
      job_key: key,
      message: `${note} Call check_job_status later with this job_key.`
    }));
  }
}

/** Shared, so check_job_status can report on any tool's job. */
export const jobs = new JobTracker();
