import fs from 'node:fs';
import path from 'node:path';
import type {
  StorageCleanupResult,
  StorageUsageReport,
  WorkspaceBackupBundle,
  WorkspaceRestoreResult,
  WorkspaceSettings,
  WorkspaceSettingsUpdateInput,
} from '@prism/shared';
import type { AppDatabase } from './database.js';
import type { AnalyticsRepository } from './repository.js';

const SINGLETON_ID = 'default';

export function defaultWorkspaceSettings(): WorkspaceSettings {
  return {
    locale: 'en-US',
    defaultCurrency: '$',
    compactNumbers: true,
    decimalPrecision: 2,
    dateFormat: 'iso',
    timezone: 'UTC',
    fiscalYearStartMonth: 1,
    defaultPalette: 'indigo',
    defaultTopNLimit: 25,
    defaultShowLabels: false,
    defaultShowGridlines: true,
    defaultSmoothLine: true,
    globalCurationRules: '',
    retentionDays: 30,
    updatedAt: new Date().toISOString(),
  };
}

function getDirBytes(targetPath: string): number {
  if (!fs.existsSync(targetPath)) return 0;
  let total = 0;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(targetPath);
  } catch {
    return 0;
  }
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirBytes(full);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // Ignore transient files
      }
    }
  }
  return total;
}

export class WorkspaceSettingsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  public getSettings(): WorkspaceSettings {
    const row = this.appDb.db
      .prepare('SELECT settings_json, updated_at FROM workspace_settings WHERE id = ?')
      .get(SINGLETON_ID) as { settings_json: string; updated_at: string } | undefined;

    const defaults = defaultWorkspaceSettings();
    if (!row) return defaults;

    try {
      const parsed = JSON.parse(row.settings_json) as Partial<WorkspaceSettings>;
      return {
        ...defaults,
        ...parsed,
        updatedAt: row.updated_at || parsed.updatedAt || defaults.updatedAt,
      };
    } catch {
      return defaults;
    }
  }

  public updateSettings(patch: WorkspaceSettingsUpdateInput): WorkspaceSettings {
    const current = this.getSettings();
    const now = new Date().toISOString();
    const merged: WorkspaceSettings = {
      ...current,
      ...patch,
      updatedAt: now,
    };

    this.appDb.db
      .prepare(
        `INSERT INTO workspace_settings (id, settings_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           settings_json = excluded.settings_json,
           updated_at = excluded.updated_at`,
      )
      .run(SINGLETON_ID, JSON.stringify(merged), now);

    return merged;
  }

  public getStorageUsage(): StorageUsageReport {
    const dataDir = this.appDb.dataDir;
    let sqliteDbBytes = 0;
    if (this.appDb.dbPath !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) {
        const p = `${this.appDb.dbPath}${suffix}`;
        if (fs.existsSync(p)) {
          try {
            sqliteDbBytes += fs.statSync(p).size;
          } catch {
            // ignore
          }
        }
      }
    }

    const jobsRoot = path.join(dataDir, 'curation', 'jobs');
    const uploadsDir = path.join(dataDir, 'uploads');
    const uploadsBytes = getDirBytes(uploadsDir);

    // Map live job IDs that are still linked to an existing dataset
    const linkedRows = this.appDb.db
      .prepare(
        `SELECT cj.id FROM curation_jobs cj
         INNER JOIN datasets d ON d.id = cj.dataset_id`,
      )
      .all() as Array<{ id: string }>;
    const linkedJobIds = new Set(linkedRows.map((r) => r.id));

    let curationRawBytes = 0;
    let curationCuratedBytes = 0;
    let curationScriptsBytes = 0;
    let curationJobCount = 0;
    let orphanedJobCount = 0;
    let orphanedJobBytes = 0;

    if (fs.existsSync(jobsRoot)) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(jobsRoot, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        curationJobCount++;
        const jobDir = path.join(jobsRoot, entry.name);
        const rawB = getDirBytes(path.join(jobDir, 'raw'));
        const curB = getDirBytes(path.join(jobDir, 'curated'));
        const scrB = getDirBytes(path.join(jobDir, 'scripts'));
        curationRawBytes += rawB;
        curationCuratedBytes += curB;
        curationScriptsBytes += scrB;

        if (!linkedJobIds.has(entry.name)) {
          orphanedJobCount++;
          orphanedJobBytes += getDirBytes(jobDir);
        }
      }
    }

    const totalBytes = getDirBytes(dataDir);

    return {
      dataDir,
      totalBytes,
      sqliteDbBytes,
      curationRawBytes,
      curationCuratedBytes,
      curationScriptsBytes,
      uploadsBytes,
      curationJobCount,
      orphanedJobCount,
      orphanedJobBytes,
    };
  }

  public cleanupStorage(options: {
    purgeOrphanedJobs?: boolean;
    purgeOlderThanDays?: number;
    vacuum?: boolean;
  }): StorageCleanupResult {
    const jobsRoot = path.join(this.appDb.dataDir, 'curation', 'jobs');
    const linkedRows = this.appDb.db
      .prepare(
        `SELECT cj.id FROM curation_jobs cj
         INNER JOIN datasets d ON d.id = cj.dataset_id`,
      )
      .all() as Array<{ id: string }>;
    const linkedJobIds = new Set(linkedRows.map((r) => r.id));

    let deletedJobs = 0;
    let freedBytes = 0;
    const cutoffMs =
      typeof options.purgeOlderThanDays === 'number' && options.purgeOlderThanDays > 0
        ? Date.now() - options.purgeOlderThanDays * 24 * 60 * 60 * 1000
        : null;

    if (fs.existsSync(jobsRoot)) {
      const entries = fs.readdirSync(jobsRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const jobDir = path.join(jobsRoot, entry.name);
        const isOrphan = !linkedJobIds.has(entry.name);
        let statMtime = Date.now();
        try {
          statMtime = fs.statSync(jobDir).mtimeMs;
        } catch {
          // ignore
        }

        const shouldDeleteOrphan = Boolean(options.purgeOrphanedJobs) && isOrphan;
        const shouldDeleteOld = cutoffMs !== null && isOrphan && statMtime < cutoffMs;

        if (shouldDeleteOrphan || shouldDeleteOld) {
          freedBytes += getDirBytes(jobDir);
          fs.rmSync(jobDir, { recursive: true, force: true });
          this.appDb.db
            .prepare('DELETE FROM curation_jobs WHERE id = ? AND dataset_id IS NULL')
            .run(entry.name);
          deletedJobs++;
        }
      }
    }

    let vacuumed = false;
    if (options.vacuum && this.appDb.dbPath !== ':memory:') {
      try {
        this.appDb.db.exec('VACUUM;');
        vacuumed = true;
      } catch {
        vacuumed = false;
      }
    }

    return { deletedJobs, freedBytes, vacuumed };
  }

  public exportBackup(repo: AnalyticsRepository): WorkspaceBackupBundle {
    const settings = this.getSettings();
    const datasetSummaries = repo.listDatasets();
    const dsNameById = new Map(datasetSummaries.map((d) => [d.id, d.name]));

    const dashboardSummaries = repo.listDashboards();
    const dashboards = dashboardSummaries
      .map((s) => repo.getDashboardDetail(s.id))
      .filter((d): d is NonNullable<typeof d> => d !== null)
      .map((d) => ({
        name: d.name,
        description: d.description,
        globalFilters: d.globalFilters,
        widgets: d.widgets.map((w) => ({
          datasetId: w.datasetId,
          datasetName: dsNameById.get(w.datasetId),
          title: w.title,
          subtitle: w.subtitle,
          chartConfig: w.chartConfig,
          layout: w.layout,
        })),
      }));

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      workspaceSettings: settings,
      dashboards,
    };
  }

  public restoreBackup(
    repo: AnalyticsRepository,
    bundle: {
      workspaceSettings?: WorkspaceSettingsUpdateInput;
      dashboards?: WorkspaceBackupBundle['dashboards'];
    },
  ): WorkspaceRestoreResult {
    let settingsRestored = false;
    if (bundle.workspaceSettings) {
      this.updateSettings(bundle.workspaceSettings);
      settingsRestored = true;
    }

    const existingDatasets = repo.listDatasets();
    const dsById = new Set(existingDatasets.map((d) => d.id));
    const dsIdByName = new Map(existingDatasets.map((d) => [d.name.toLowerCase(), d.id]));

    let dashboardsImported = 0;
    let widgetsImported = 0;
    let widgetsSkipped = 0;

    for (const dash of bundle.dashboards ?? []) {
      const created = repo.createDashboard({
        name: dash.name,
        description: dash.description ?? null,
        globalFilters: dash.globalFilters ?? [],
      });
      dashboardsImported++;

      for (const w of dash.widgets ?? []) {
        let targetDatasetId: string | null = null;
        if (dsById.has(w.datasetId)) {
          targetDatasetId = w.datasetId;
        } else if (w.datasetName && dsIdByName.has(w.datasetName.toLowerCase())) {
          targetDatasetId = dsIdByName.get(w.datasetName.toLowerCase())!;
        }

        if (!targetDatasetId) {
          widgetsSkipped++;
          continue;
        }

        repo.addWidget({
          dashboardId: created.id,
          datasetId: targetDatasetId,
          title: w.title,
          subtitle: w.subtitle ?? null,
          chartConfig: w.chartConfig,
          layout: w.layout,
        });
        widgetsImported++;
      }
    }

    return {
      settingsRestored,
      dashboardsImported,
      widgetsImported,
      widgetsSkipped,
    };
  }
}
