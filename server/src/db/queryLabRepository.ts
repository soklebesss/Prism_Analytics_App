import crypto from 'node:crypto';
import type {
  DatasetRelationship,
  DatasetRelationshipInput,
  JoinType,
  SavedQuery,
  SavedQueryInput,
} from '@prism/shared';
import type { AppDatabase } from './database.js';

interface RawSavedQueryRow {
  id: string;
  name: string;
  description: string | null;
  sql: string;
  created_at: string;
  updated_at: string;
}

interface RawRelationshipRow {
  id: string;
  name: string | null;
  left_dataset_id: string;
  left_column: string;
  right_dataset_id: string;
  right_column: string;
  join_type: JoinType;
  created_at: string;
  updated_at: string;
}

export class QueryLabRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapQuery(row: RawSavedQueryRow): SavedQuery {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      sql: row.sql,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapRelationship(row: RawRelationshipRow): DatasetRelationship {
    return {
      id: row.id,
      name: row.name,
      leftDatasetId: row.left_dataset_id,
      leftColumn: row.left_column,
      rightDatasetId: row.right_dataset_id,
      rightColumn: row.right_column,
      joinType: row.join_type === 'inner' ? 'inner' : 'left',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ---- Saved Queries ----

  public listSavedQueries(): SavedQuery[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM saved_queries ORDER BY updated_at DESC')
      .all() as unknown as RawSavedQueryRow[];
    return rows.map((r) => this.mapQuery(r));
  }

  public getSavedQuery(id: string): SavedQuery | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM saved_queries WHERE id = ?')
      .get(id) as unknown as RawSavedQueryRow | undefined;
    return row ? this.mapQuery(row) : null;
  }

  public createSavedQuery(input: SavedQueryInput): SavedQuery {
    const id = `qry_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT INTO saved_queries (id, name, description, sql, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name.trim(), input.description?.trim() || null, input.sql.trim(), now, now);
    return this.getSavedQuery(id)!;
  }

  public updateSavedQuery(id: string, patch: Partial<SavedQueryInput>): SavedQuery | null {
    const existing = this.getSavedQuery(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `UPDATE saved_queries
         SET name = ?, description = ?, sql = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || existing.name,
        patch.description !== undefined
          ? patch.description?.trim() || null
          : existing.description,
        patch.sql?.trim() || existing.sql,
        now,
        id,
      );
    return this.getSavedQuery(id);
  }

  public deleteSavedQuery(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM saved_queries WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---- Semantic Relationships ----

  public listRelationships(): DatasetRelationship[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM dataset_relationships ORDER BY created_at ASC')
      .all() as unknown as RawRelationshipRow[];
    return rows.map((r) => this.mapRelationship(r));
  }

  public getRelationship(id: string): DatasetRelationship | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM dataset_relationships WHERE id = ?')
      .get(id) as unknown as RawRelationshipRow | undefined;
    return row ? this.mapRelationship(row) : null;
  }

  public createRelationship(input: DatasetRelationshipInput): DatasetRelationship {
    const id = `rel_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    try {
      this.appDb.db
        .prepare(
          `INSERT INTO dataset_relationships (
            id, name, left_dataset_id, left_column, right_dataset_id, right_column, join_type, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name?.trim() || null,
          input.leftDatasetId,
          input.leftColumn,
          input.rightDatasetId,
          input.rightColumn,
          input.joinType === 'inner' ? 'inner' : 'left',
          now,
          now,
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint')) {
        throw new Error('This dataset join relationship already exists.');
      }
      throw err;
    }
    return this.getRelationship(id)!;
  }

  public deleteRelationship(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM dataset_relationships WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }
}
