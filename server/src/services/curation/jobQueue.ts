import { EventEmitter } from 'node:events';
import type {
  CurationAuditReport,
  CurationJobEvent,
  CurationProgressStage,
} from '@prism/shared';

export class JobCancelledError extends Error {
  constructor(message = 'Curation job cancelled by user.') {
    super(message);
    this.name = 'JobCancelledError';
  }
}

export interface JobRunContext {
  jobId: string;
  signal: AbortSignal;
  emit: (
    stage: CurationProgressStage,
    message: string,
    extra?: {
      attempt?: number;
      max_attempts?: number;
      audit_report?: CurationAuditReport;
      dataset_id?: string | null;
      error?: string | null;
    },
  ) => void;
  throwIfCancelled: () => void;
}

interface QueuedJobEntry {
  jobId: string;
  controller: AbortController;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  events: CurationJobEvent[];
  run: (ctx: JobRunContext) => Promise<{ audit_report: CurationAuditReport; datasetId?: string | null }>;
  onCancelledBeforeStart?: () => void;
}

const TERMINAL_STAGES = new Set<CurationProgressStage>(['done', 'failed', 'cancelled']);

export class CurationJobQueue {
  private readonly emitter = new EventEmitter();
  private readonly jobs = new Map<string, QueuedJobEntry>();
  private readonly pendingIds: string[] = [];
  private activeCount = 0;
  private disposed = false;

  constructor(private readonly maxConcurrency = 2) {
    this.emitter.setMaxListeners(100);
  }

  public enqueue(
    jobId: string,
    run: (ctx: JobRunContext) => Promise<{ audit_report: CurationAuditReport; datasetId?: string | null }>,
    onCancelledBeforeStart?: () => void,
  ): void {
    const entry: QueuedJobEntry = {
      jobId,
      controller: new AbortController(),
      state: 'queued',
      events: [],
      run,
      onCancelledBeforeStart,
    };
    this.jobs.set(jobId, entry);
    this.pushEvent(entry, 'queued', 'Curation job queued for execution.');
    this.pendingIds.push(jobId);
    // Keep bounded in-memory history of completed jobs (max 100)
    if (this.jobs.size > 100) {
      for (const [oldId, oldEntry] of this.jobs.entries()) {
        if (oldEntry.state !== 'queued' && oldEntry.state !== 'running') {
          this.jobs.delete(oldId);
          if (this.jobs.size <= 80) break;
        }
      }
    }
    queueMicrotask(() => this.drain());
  }

  private pushEvent(
    entry: QueuedJobEntry,
    stage: CurationProgressStage,
    message: string,
    extra?: {
      attempt?: number;
      max_attempts?: number;
      audit_report?: CurationAuditReport;
      dataset_id?: string | null;
      error?: string | null;
    },
  ): void {
    const evt: CurationJobEvent = {
      job_id: entry.jobId,
      stage,
      message,
      attempt: extra?.attempt,
      max_attempts: extra?.max_attempts,
      timestamp: new Date().toISOString(),
      audit_report: extra?.audit_report,
      dataset_id: extra?.dataset_id,
      error: extra?.error,
    };
    entry.events.push(evt);
    if (entry.events.length > 60) {
      entry.events.shift();
    }
    this.emitter.emit(`job:${entry.jobId}`, evt);
  }

  private drain(): void {
    if (this.disposed) return;
    while (this.activeCount < this.maxConcurrency && this.pendingIds.length > 0) {
      const nextId = this.pendingIds.shift()!;
      const entry = this.jobs.get(nextId);
      if (!entry || entry.state !== 'queued') continue;
      if (entry.controller.signal.aborted) {
        entry.state = 'cancelled';
        continue;
      }

      entry.state = 'running';
      this.activeCount++;
      void this.executeEntry(entry);
    }
  }

  private async executeEntry(entry: QueuedJobEntry): Promise<void> {
    const ctx: JobRunContext = {
      jobId: entry.jobId,
      signal: entry.controller.signal,
      emit: (stage, message, extra) => {
        if (entry.state === 'cancelled' && stage !== 'cancelled') return;
        this.pushEvent(entry, stage, message, extra);
      },
      throwIfCancelled: () => {
        if (entry.controller.signal.aborted) {
          throw new JobCancelledError();
        }
      },
    };

    try {
      const res = await entry.run(ctx);
      if (entry.controller.signal.aborted || entry.state === 'cancelled') {
        entry.state = 'cancelled';
        if (!entry.events.some((e) => e.stage === 'cancelled')) {
          this.pushEvent(entry, 'cancelled', 'Curation job cancelled by user.');
        }
      } else if (res.audit_report.status === 'failed') {
        entry.state = 'failed';
        this.pushEvent(
          entry,
          'failed',
          res.audit_report.error_summary || 'Curation job failed verification.',
          {
            audit_report: res.audit_report,
            dataset_id: res.datasetId ?? null,
            error: res.audit_report.error_summary ?? 'Verification failed.',
          },
        );
      } else {
        entry.state = 'done';
        this.pushEvent(entry, 'done', 'Curation completed and verified.', {
          audit_report: res.audit_report,
          dataset_id: res.datasetId ?? res.audit_report.dataset_id ?? null,
        });
      }
    } catch (err) {
      if (err instanceof JobCancelledError || entry.controller.signal.aborted) {
        entry.state = 'cancelled';
        if (!entry.events.some((e) => e.stage === 'cancelled')) {
          this.pushEvent(entry, 'cancelled', 'Curation job cancelled by user.');
        }
      } else {
        entry.state = 'failed';
        const msg = err instanceof Error ? err.message : String(err);
        this.pushEvent(entry, 'failed', msg, { error: msg });
      }
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.drain();
    }
  }

  public cancel(jobId: string): { found: boolean; cancelled: boolean; state: string } {
    const entry = this.jobs.get(jobId);
    if (!entry) {
      return { found: false, cancelled: false, state: 'unknown' };
    }
    if (entry.state === 'done' || entry.state === 'failed' || entry.state === 'cancelled') {
      return { found: true, cancelled: entry.state === 'cancelled', state: entry.state };
    }

    const wasQueued = entry.state === 'queued';
    entry.state = 'cancelled';
    entry.controller.abort();

    if (wasQueued) {
      const idx = this.pendingIds.indexOf(jobId);
      if (idx !== -1) this.pendingIds.splice(idx, 1);
      try {
        entry.onCancelledBeforeStart?.();
      } catch {
        // ignore
      }
    }

    this.pushEvent(entry, 'cancelled', 'Curation job cancelled by user.');
    return { found: true, cancelled: true, state: 'cancelled' };
  }

  public getEvents(jobId: string): CurationJobEvent[] {
    return [...(this.jobs.get(jobId)?.events ?? [])];
  }

  public isTerminal(jobId: string): boolean {
    const entry = this.jobs.get(jobId);
    if (!entry) return false;
    return (
      entry.state === 'done' ||
      entry.state === 'failed' ||
      entry.state === 'cancelled' ||
      entry.events.some((e) => TERMINAL_STAGES.has(e.stage))
    );
  }

  public subscribe(jobId: string, listener: (evt: CurationJobEvent) => void): () => void {
    const channel = `job:${jobId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  public shutdown(): void {
    this.disposed = true;
    for (const [jobId, entry] of this.jobs.entries()) {
      if (entry.state === 'queued' || entry.state === 'running') {
        this.cancel(jobId);
      }
    }
    this.pendingIds.length = 0;
  }
}
