import type {
  AuditProviderId,
  CurationAuditReport,
  CurationJobStatus,
  CurationJobSummary,
} from '@prism/shared';
import type { AppDatabase } from './database.js';

interface RawCurationJobRow {
  id: string;
  dataset_id: string | null;
  status: CurationJobStatus;
  provider_used: AuditProviderId;
  model_used: string;
  attempts: number;
  files_processed_json: string;
  output_files_json: string;
  metrics_json: string;
  warnings_json: string;
  audit_report_json: string | null;
  generated_script_path: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export class CurationRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapSummary(row: RawCurationJobRow): CurationJobSummary {
    return {
      job_id: row.id,
      dataset_id: row.dataset_id,
      status: row.status,
      provider_used: row.provider_used,
      model_used: row.model_used,
      attempts: Number(row.attempts),
      files_processed: JSON.parse(row.files_processed_json) as string[],
      output_files: JSON.parse(row.output_files_json) as string[],
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  public createJob(input: {
    jobId: string;
    providerUsed: AuditProviderId;
    modelUsed: string;
    filesProcessed: string[];
  }): void {
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT OR IGNORE INTO curation_jobs (
          id, dataset_id, status, provider_used, model_used, attempts,
          files_processed_json, output_files_json, metrics_json, warnings_json,
          audit_report_json, generated_script_path, error_message, created_at, updated_at
        ) VALUES (?, NULL, 'pending', ?, ?, 0, ?, '[]', '{}', '[]', NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        input.jobId,
        input.providerUsed,
        input.modelUsed,
        JSON.stringify(input.filesProcessed),
        now,
        now,
      );
  }

  public getJobSummary(jobId: string): CurationJobSummary | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM curation_jobs WHERE id = ?')
      .get(jobId) as unknown as RawCurationJobRow | undefined;
    return row ? this.mapSummary(row) : null;
  }

  public updateStatus(jobId: string, status: CurationJobStatus, attempts?: number): void {
    const now = new Date().toISOString();
    if (typeof attempts === 'number') {
      this.appDb.db
        .prepare('UPDATE curation_jobs SET status = ?, attempts = ?, updated_at = ? WHERE id = ?')
        .run(status, attempts, now, jobId);
    } else {
      this.appDb.db
        .prepare('UPDATE curation_jobs SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, now, jobId);
    }
  }

  public saveAuditReport(
    report: CurationAuditReport,
    datasetId?: string | null,
    errorMessage?: string | null,
  ): void {
    const now = new Date().toISOString();
    const enriched: CurationAuditReport = {
      ...report,
      dataset_id: datasetId ?? report.dataset_id ?? null,
      created_at: report.created_at ?? now,
    };

    this.appDb.db
      .prepare(
        `UPDATE curation_jobs
         SET dataset_id = ?,
             status = ?,
             attempts = ?,
             files_processed_json = ?,
             output_files_json = ?,
             metrics_json = ?,
             warnings_json = ?,
             audit_report_json = ?,
             generated_script_path = ?,
             error_message = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        enriched.dataset_id ?? null,
        enriched.status,
        enriched.attempts,
        JSON.stringify(enriched.files_processed),
        JSON.stringify(enriched.output_files),
        JSON.stringify(enriched.metrics),
        JSON.stringify(enriched.warnings),
        JSON.stringify(enriched),
        enriched.generated_script_path,
        errorMessage ?? enriched.error_summary ?? null,
        now,
        enriched.job_id,
      );
  }

  public getAuditReport(jobId: string): CurationAuditReport | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM curation_jobs WHERE id = ?')
      .get(jobId) as unknown as RawCurationJobRow | undefined;
    if (!row || !row.audit_report_json) return null;
    return JSON.parse(row.audit_report_json) as CurationAuditReport;
  }

  public getLatestAuditForDataset(datasetId: string): CurationAuditReport | null {
    const row = this.appDb.db
      .prepare(
        'SELECT * FROM curation_jobs WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(datasetId) as unknown as RawCurationJobRow | undefined;
    if (!row || !row.audit_report_json) return null;
    return JSON.parse(row.audit_report_json) as CurationAuditReport;
  }

  public listJobs(datasetId?: string): CurationJobSummary[] {
    const rows = (
      datasetId
        ? this.appDb.db
            .prepare('SELECT * FROM curation_jobs WHERE dataset_id = ? ORDER BY created_at DESC')
            .all(datasetId)
        : this.appDb.db.prepare('SELECT * FROM curation_jobs ORDER BY created_at DESC LIMIT 50').all()
    ) as unknown as RawCurationJobRow[];
    return rows.map((r) => this.mapSummary(r));
  }
}
