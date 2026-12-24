import crypto from 'node:crypto';
import type { CurationRecipe, RecipeKind, RecipeStep } from '@prism/shared';
import type { AppDatabase } from './database.js';

interface RawRecipeRow {
  id: string;
  name: string;
  description: string | null;
  kind: RecipeKind;
  script_code: string;
  steps_json: string;
  auto_heal_on_drift: number;
  version: number;
  source_job_id: string | null;
  last_run_at: string | null;
  run_count: number;
  created_at: string;
  updated_at: string;
}

export class RecipesRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapRow(row: RawRecipeRow): CurationRecipe {
    let steps: RecipeStep[] = [];
    try {
      steps = JSON.parse(row.steps_json) as RecipeStep[];
    } catch {
      steps = [];
    }
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      kind: row.kind === 'steps' ? 'steps' : 'script',
      scriptCode: row.script_code,
      steps,
      autoHealOnDrift: Boolean(row.auto_heal_on_drift),
      version: Number(row.version) || 1,
      sourceJobId: row.source_job_id,
      lastRunAt: row.last_run_at,
      runCount: Number(row.run_count) || 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public list(): CurationRecipe[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM curation_recipes ORDER BY updated_at DESC')
      .all() as unknown as RawRecipeRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public get(id: string): CurationRecipe | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM curation_recipes WHERE id = ?')
      .get(id) as unknown as RawRecipeRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public create(input: {
    name: string;
    description?: string | null;
    kind: RecipeKind;
    scriptCode: string;
    steps?: RecipeStep[];
    autoHealOnDrift?: boolean;
    sourceJobId?: string | null;
  }): CurationRecipe {
    const id = `rcp_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT INTO curation_recipes (
          id, name, description, kind, script_code, steps_json,
          auto_heal_on_drift, version, source_job_id, last_run_at, run_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, 0, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.description?.trim() || null,
        input.kind,
        input.scriptCode,
        JSON.stringify(input.steps ?? []),
        input.autoHealOnDrift ? 1 : 0,
        input.sourceJobId ?? null,
        now,
        now,
      );
    return this.get(id)!;
  }

  public update(
    id: string,
    patch: {
      name?: string;
      description?: string | null;
      scriptCode?: string;
      steps?: RecipeStep[];
      autoHealOnDrift?: boolean;
      bumpVersion?: boolean;
    },
  ): CurationRecipe | null {
    const existing = this.get(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextVersion = patch.bumpVersion ? existing.version + 1 : existing.version;
    this.appDb.db
      .prepare(
        `UPDATE curation_recipes
         SET name = ?, description = ?, script_code = ?, steps_json = ?,
             auto_heal_on_drift = ?, version = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || existing.name,
        patch.description !== undefined
          ? patch.description?.trim() || null
          : existing.description,
        patch.scriptCode !== undefined ? patch.scriptCode : existing.scriptCode,
        patch.steps !== undefined ? JSON.stringify(patch.steps) : JSON.stringify(existing.steps),
        patch.autoHealOnDrift !== undefined
          ? patch.autoHealOnDrift
            ? 1
            : 0
          : existing.autoHealOnDrift
            ? 1
            : 0,
        nextVersion,
        now,
        id,
      );
    return this.get(id);
  }

  public recordRun(id: string, repairedScriptCode?: string): CurationRecipe | null {
    const existing = this.get(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    if (repairedScriptCode !== undefined) {
      this.appDb.db
        .prepare(
          `UPDATE curation_recipes
           SET script_code = ?, version = version + 1, run_count = run_count + 1, last_run_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(repairedScriptCode, now, now, id);
    } else {
      this.appDb.db
        .prepare(
          `UPDATE curation_recipes
           SET run_count = run_count + 1, last_run_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, now, id);
    }
    return this.get(id);
  }

  public delete(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM curation_recipes WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }
}
