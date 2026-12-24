import fs from 'node:fs';
import type { RefreshSchedule, ScheduleRunLog } from '@prism/shared';
import type { AutomationRepository } from '../db/automationRepository.js';
import type { RecipesRepository } from '../db/recipesRepository.js';
import type { AlertService } from './alertService.js';
import type { CurationService } from './curation/curationService.js';
import type { IngestionService } from './ingestion.js';

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private briefingTickHook?: (now: Date) => Promise<number>;

  constructor(
    private readonly autoRepo: AutomationRepository,
    private readonly ingestion: IngestionService,
    private readonly recipesRepo: RecipesRepository,
    private readonly curationService: CurationService,
    private readonly alertService: AlertService,
  ) {}

  public setBriefingTickHook(fn: (now: Date) => Promise<number>): void {
    this.briefingTickHook = fn;
  }

  public start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(now: Date = new Date()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      const due = this.autoRepo.listDueSchedules(now.toISOString());
      for (const sched of due) {
        await this.runScheduleNow(sched.id);
      }
      const dueBriefings = this.briefingTickHook ? await this.briefingTickHook(now) : 0;
      return due.length + dueBriefings;
    } finally {
      this.ticking = false;
    }
  }

  public async runScheduleNow(
    scheduleId: string,
  ): Promise<{ schedule: RefreshSchedule; run: ScheduleRunLog }> {
    const schedule = this.autoRepo.getSchedule(scheduleId);
    if (!schedule) {
      throw new Error('Refresh schedule not found.');
    }

    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    this.autoRepo.markScheduleRunning(schedule.id);

    let stagedTempPath: string | null = null;
    try {
      const refreshed = await this.ingestion.refreshDataset(schedule.datasetId);
      let recipeDatasetId: string | null = null;

      if (schedule.recipeId) {
        const recipe = this.recipesRepo.get(schedule.recipeId);
        if (recipe) {
          const staged = await this.curationService.stageDatasetSnapshotAsRawFile(refreshed.id);
          stagedTempPath = staged.tempFilePath;
          const recipeRes = await this.curationService.runRecipeOnFiles({
            recipe,
            files: [{ originalName: staged.originalName, filePath: staged.tempFilePath }],
            datasetName: `${refreshed.name} (${recipe.name})`,
            ingestToAnalytics: true,
          });
          if (recipeRes.audit_report.status === 'failed') {
            const errMsg = recipeRes.audit_report.error_summary || 'Chained recipe failed.';
            await this.alertService.evaluateDatasetAlerts(refreshed.id, { driftError: errMsg });
            throw new Error(errMsg);
          }
          recipeDatasetId = recipeRes.dataset?.id ?? null;
        }
      }

      // Evaluate metric alerts after successful refresh
      await this.alertService.evaluateDatasetAlerts(refreshed.id);

      const finishedAt = new Date().toISOString();
      const run = this.autoRepo.recordScheduleRun({
        scheduleId: schedule.id,
        cronExpression: schedule.cronExpression,
        enabled: schedule.enabled,
        status: 'success',
        startedAt,
        finishedAt,
        durationMs: Date.now() - startedMs,
        rowsAfter: refreshed.rowCount,
        recipeDatasetId,
      });

      return { schedule: this.autoRepo.getSchedule(schedule.id)!, run };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await this.alertService.evaluateDatasetAlerts(schedule.datasetId, { driftError: errMsg });
      const finishedAt = new Date().toISOString();
      const run = this.autoRepo.recordScheduleRun({
        scheduleId: schedule.id,
        cronExpression: schedule.cronExpression,
        enabled: schedule.enabled,
        status: 'failed',
        startedAt,
        finishedAt,
        durationMs: Date.now() - startedMs,
        errorMessage: errMsg,
      });
      return { schedule: this.autoRepo.getSchedule(schedule.id)!, run };
    } finally {
      if (stagedTempPath) {
        fs.rmSync(stagedTempPath, { force: true });
      }
    }
  }
}
