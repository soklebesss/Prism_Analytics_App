import crypto from 'node:crypto';
import type {
  ColumnProfile,
  DatasetMetric,
  DatasetMetricInput,
  NumberFormatHint,
} from '@prism/shared';
import type { AppDatabase } from './database.js';
import { compileFormula } from '../services/formulaCompiler.js';

interface RawMetricRow {
  id: string;
  dataset_id: string;
  name: string;
  label: string;
  expression: string;
  description: string | null;
  number_format: NumberFormatHint;
  currency_symbol: string | null;
  is_aggregate: number;
  created_at: string;
  updated_at: string;
}

export class MetricsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapRow(row: RawMetricRow): DatasetMetric {
    return {
      id: row.id,
      datasetId: row.dataset_id,
      name: row.name,
      label: row.label,
      expression: row.expression,
      description: row.description,
      numberFormat: row.number_format || 'plain',
      currencySymbol: row.currency_symbol,
      isAggregate: Boolean(row.is_aggregate),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public listByDataset(datasetId: string): DatasetMetric[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM dataset_metrics WHERE dataset_id = ? ORDER BY created_at ASC')
      .all(datasetId) as unknown as RawMetricRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public get(datasetId: string, metricId: string): DatasetMetric | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM dataset_metrics WHERE id = ? AND dataset_id = ?')
      .get(metricId, datasetId) as unknown as RawMetricRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public create(
    datasetId: string,
    columns: ColumnProfile[],
    input: DatasetMetricInput,
  ): DatasetMetric {
    const name = input.name.trim();
    if (columns.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Metric name "${name}" conflicts with an existing column in this dataset.`);
    }

    const compiled = compileFormula(input.expression, columns);
    const id = `met_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    try {
      this.appDb.db
        .prepare(
          `INSERT INTO dataset_metrics (
            id, dataset_id, name, label, expression, description,
            number_format, currency_symbol, is_aggregate, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          datasetId,
          name,
          input.label?.trim() || name,
          input.expression.trim(),
          input.description?.trim() || null,
          input.numberFormat ?? 'plain',
          input.currencySymbol?.trim() || null,
          compiled.isAggregate ? 1 : 0,
          now,
          now,
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint')) {
        throw new Error(`A calculated metric named "${name}" already exists on this dataset.`);
      }
      throw err;
    }

    return this.get(datasetId, id)!;
  }

  public update(
    datasetId: string,
    metricId: string,
    columns: ColumnProfile[],
    patch: Partial<DatasetMetricInput>,
  ): DatasetMetric | null {
    const existing = this.get(datasetId, metricId);
    if (!existing) return null;

    const nextName = patch.name?.trim() || existing.name;
    if (
      nextName.toLowerCase() !== existing.name.toLowerCase() &&
      columns.some((c) => c.name.toLowerCase() === nextName.toLowerCase())
    ) {
      throw new Error(`Metric name "${nextName}" conflicts with an existing column.`);
    }

    const nextExpr = patch.expression?.trim() || existing.expression;
    const compiled = compileFormula(nextExpr, columns);
    const now = new Date().toISOString();

    this.appDb.db
      .prepare(
        `UPDATE dataset_metrics
         SET name = ?, label = ?, expression = ?, description = ?,
             number_format = ?, currency_symbol = ?, is_aggregate = ?, updated_at = ?
         WHERE id = ? AND dataset_id = ?`,
      )
      .run(
        nextName,
        patch.label?.trim() || existing.label,
        nextExpr,
        patch.description !== undefined ? (patch.description?.trim() || null) : existing.description,
        patch.numberFormat ?? existing.numberFormat,
        patch.currencySymbol !== undefined
          ? (patch.currencySymbol?.trim() || null)
          : existing.currencySymbol,
        compiled.isAggregate ? 1 : 0,
        now,
        metricId,
        datasetId,
      );

    return this.get(datasetId, metricId);
  }

  public delete(datasetId: string, metricId: string): boolean {
    const res = this.appDb.db
      .prepare('DELETE FROM dataset_metrics WHERE id = ? AND dataset_id = ?')
      .run(metricId, datasetId);
    return Number(res.changes ?? 0) > 0;
  }
}
