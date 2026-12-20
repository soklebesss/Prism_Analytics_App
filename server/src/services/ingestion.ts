import {
  generateChartSuggestions,
  type DatasetDetail,
  type SourceSubtype,
  type SourceType,
  type SqlSourceConfig,
  type UrlSourceConfig,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { AnalyticsRepository } from '../db/repository.js';
import { profileAndNormalizeRows } from './profiler.js';
import { fetchUrlData } from './connectors/urlConnector.js';
import { buildSqlSourceSummary, fetchSqlSource } from './connectors/sqlConnector.js';

export interface IngestRowsParams {
  name: string;
  description?: string | null;
  sourceType: SourceType;
  sourceSubtype: SourceSubtype;
  sourceConfig: Record<string, unknown>;
  sourceSummary: string;
  rawRows: Record<string, unknown>[];
}

export class IngestionService {
  constructor(
    private readonly appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
  ) {}

  public createDatasetFromRows(params: IngestRowsParams): DatasetDetail {
    const { columns, normalizedRows } = profileAndNormalizeRows(params.rawRows);
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);

    return this.repo.createDataset({
      name: params.name,
      description: params.description ?? null,
      sourceType: params.sourceType,
      sourceSubtype: params.sourceSubtype,
      sourceConfig: params.sourceConfig,
      sourceSummary: params.sourceSummary,
      columns,
      suggestions,
      rows: normalizedRows,
    });
  }

  public replaceDatasetRows(
    datasetId: string,
    rawRows: Record<string, unknown>[],
    updates: { sourceSummary?: string; sourceConfig?: Record<string, unknown> } = {},
  ): DatasetDetail {
    const { columns, normalizedRows } = profileAndNormalizeRows(rawRows);
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);

    const updated = this.repo.replaceDatasetData(datasetId, {
      columns,
      suggestions,
      rows: normalizedRows,
      sourceSummary: updates.sourceSummary,
      sourceConfig: updates.sourceConfig,
    });

    if (!updated) {
      throw new Error('Dataset not found.');
    }
    return updated;
  }

  public async refreshDataset(datasetId: string): Promise<DatasetDetail> {
    const stored = this.repo.getStoredDataset(datasetId);
    if (!stored) {
      throw new Error('Dataset not found.');
    }

    if (stored.sourceType === 'file') {
      throw new Error(
        'Uploaded file datasets cannot auto-refresh. Upload a replacement file instead.',
      );
    }

    if (stored.sourceType === 'url') {
      const cfg = stored.decryptedSourceConfig as unknown as UrlSourceConfig;
      const fetched = await fetchUrlData(cfg);
      return this.replaceDatasetRows(datasetId, fetched.rows, {
        sourceSummary: fetched.isGoogleSheet
          ? `Google Sheet • ${cfg.url.slice(0, 60)}`
          : `URL (${fetched.detectedFormat.toUpperCase()}) • ${new URL(cfg.url).hostname}`,
        sourceConfig: {
          ...cfg,
          resolvedUrl: fetched.resolvedUrl,
          isGoogleSheet: fetched.isGoogleSheet,
        },
      });
    }

    if (stored.sourceType === 'sql') {
      const cfg = stored.decryptedSourceConfig as unknown as SqlSourceConfig;
      const rows = await fetchSqlSource(cfg, this.appDb.dataDir);
      return this.replaceDatasetRows(datasetId, rows, {
        sourceSummary: buildSqlSourceSummary(cfg),
      });
    }

    throw new Error(`Unsupported source type: ${stored.sourceType}`);
  }
}
