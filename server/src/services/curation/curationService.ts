import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AuditProviderId,
  CurationAuditReport,
  CurationProgressStage,
  CurationRecipe,
  CurationRecipeRunResult,
  DatasetDetail,
} from '@prism/shared';
import type { AppDatabase } from '../../db/database.js';
import type { AiSettingsRepository } from '../../db/aiSettingsRepository.js';
import type { AiUsageRepository } from '../../db/aiUsageRepository.js';
import type { CurationRepository } from '../../db/curationRepository.js';
import type { RecipesRepository } from '../../db/recipesRepository.js';
import type { AnalyticsRepository } from '../../db/repository.js';
import type { WorkspaceSettingsRepository } from '../../db/workspaceSettingsRepository.js';
import type { IngestionService } from '../ingestion.js';
import { exportDatasetToFormat, sanitizeDownloadName } from '../exportService.js';
import type { LlmClient } from '../ai/llmClient.js';
import { toAuditProviderId } from '../ai/providerRegistry.js';
import { sanitizeSecretsFromText } from '../../utils/crypto.js';
import { JobCancelledError } from './jobQueue.js';
import {
  buildPlannerPrompt,
  buildRepairPrompt,
  buildValueMappingPrompt,
  extractJsonObject,
  extractPythonCode,
} from './promptBuilder.js';
import { runPythonModule } from './pythonBridge.js';
import { compileRecipeStepsToScript } from './recipeCompiler.js';

export type StageProgressCallback = (
  stage: CurationProgressStage,
  message: string,
  extra?: { attempt?: number; max_attempts?: number },
) => void;

export interface UploadedRawFile {
  originalName: string;
  buffer?: Buffer;
  filePath?: string;
}

export interface RunCurationInput {
  files: UploadedRawFile[];
  datasetName?: string;
  userInstructions?: string;
  privacyModeOverride?: boolean;
  maxRetriesOverride?: number;
  maxRowDropPctOverride?: number;
  ingestToAnalytics?: boolean;
  jobIdOverride?: string;
  signal?: AbortSignal;
  onStage?: StageProgressCallback;
}

export interface RunRecipeInput {
  recipe: CurationRecipe;
  files: UploadedRawFile[];
  datasetName?: string;
  maxRowDropPctOverride?: number;
  ingestToAnalytics?: boolean;
  jobIdOverride?: string;
  signal?: AbortSignal;
  onStage?: StageProgressCallback;
}

export interface RunCurationResult {
  audit_report: CurationAuditReport;
  dataset?: DatasetDetail;
}

interface DuckDbProfileFile {
  file_path: string;
  file_name: string;
  row_count: number;
  messy_categorical_columns?: string[];
}

interface DuckDbProfile {
  privacy_mode_schema_only: boolean;
  file_count: number;
  files: DuckDbProfileFile[];
  candidate_join_keys: unknown[];
}

interface SandboxRunJson {
  ok: boolean;
  stage: string;
  exit_code: number;
  violations: string[];
  stderr: string;
  stdout: string;
  warnings: string[];
}

interface VerifierJson {
  passed: boolean;
  status: 'success' | 'warning' | 'failed';
  error?: string | null;
  primary_output_path?: string;
  output_files?: string[];
  metrics?: {
    raw_rows: number;
    clean_rows: number;
    rows_removed: number;
    nulls_fixed: number;
    type_casts: number;
  };
  warnings?: string[];
  schema_diff?: CurationAuditReport['schema_diff'];
  control_totals?: CurationAuditReport['control_totals'];
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function sanitizeFileName(rawName: string, index: number): string {
  const base = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base || `input_${index + 1}.csv`;
}

function safeJsonParse<T>(text: string, fallbackError: string): T {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error(`${fallbackError}: ${trimmed.slice(0, 300)}`);
  }
  return JSON.parse(trimmed.slice(start, end + 1)) as T;
}

export class CurationService {
  constructor(
    private readonly appDb: AppDatabase,
    private readonly aiSettingsRepo: AiSettingsRepository,
    private readonly curationRepo: CurationRepository,
    private readonly llmClient: LlmClient,
    private readonly ingestion: IngestionService,
    private readonly workspaceSettingsRepo?: WorkspaceSettingsRepository,
    private readonly aiUsageRepo?: AiUsageRepository,
    private readonly recipesRepo?: RecipesRepository,
    private readonly analyticsRepo?: AnalyticsRepository,
  ) {}

  private jobRootDir(jobId: string): string {
    return path.join(this.appDb.dataDir, 'curation', 'jobs', jobId);
  }

  private checkCancelled(jobId: string, signal?: AbortSignal): void {
    if (signal?.aborted) {
      this.curationRepo.updateStatus(jobId, 'cancelled');
      throw new JobCancelledError('Curation job cancelled by user.');
    }
  }

  public async runCurationJob(input: RunCurationInput): Promise<RunCurationResult> {
    if (!input.files || input.files.length === 0) {
      throw new Error('Upload at least one dataset file (CSV, Parquet, JSON, or Excel .xlsx).');
    }

    const startedMs = Date.now();
    const settings = this.aiSettingsRepo.getResolvedSettings();
    const workspaceSettings = this.workspaceSettingsRepo?.getSettings();
    const globalCurationRules = workspaceSettings?.globalCurationRules?.trim() || undefined;
    const allSecrets = [
      settings.api_key,
      settings.fallback?.api_key,
      ...Object.values(settings.provider_keys),
    ];
    const privacyMode = input.privacyModeOverride ?? settings.privacy_mode_schema_only;
    const maxRetries = Math.max(1, Math.min(5, input.maxRetriesOverride ?? settings.max_retries));
    const maxRowDropPct = input.maxRowDropPctOverride ?? settings.max_row_drop_pct;
    let providerUsed = toAuditProviderId(settings.provider);
    let modelUsed = settings.model;

    const jobId = input.jobIdOverride || `cur_${crypto.randomBytes(6).toString('hex')}`;
    const jobDir = this.jobRootDir(jobId);
    const rawDir = path.join(jobDir, 'raw');
    const workDir = path.join(jobDir, 'work');
    const scriptsDir = path.join(jobDir, 'scripts');
    const curatedDir = path.join(jobDir, 'curated');

    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.mkdirSync(curatedDir, { recursive: true });

    // Stage 1: Immutable raw file staging + SHA-256 manifest + read-only chmod
    const usedNames = new Set<string>();
    const rawManifest: Array<{ file_name: string; path: string; sha256: string }> = [];
    const stagedPaths: string[] = [];

    for (let i = 0; i < input.files.length; i++) {
      const file = input.files[i]!;
      let safeName = sanitizeFileName(file.originalName, i);
      if (usedNames.has(safeName)) {
        const parsed = path.parse(safeName);
        safeName = `${parsed.name}_${i + 1}${parsed.ext}`;
      }
      usedNames.add(safeName);

      const destPath = path.join(rawDir, safeName);
      if (file.filePath && fs.existsSync(file.filePath)) {
        fs.copyFileSync(file.filePath, destPath);
      } else if (file.buffer) {
        fs.writeFileSync(destPath, file.buffer);
      } else {
        throw new Error(`Uploaded file "${file.originalName}" has neither buffer nor filePath.`);
      }
      try {
        fs.chmodSync(destPath, 0o444);
      } catch {
        // Best-effort read-only flag; SHA-256 verifier enforces immutability regardless of OS
      }
      rawManifest.push({
        file_name: safeName,
        path: destPath,
        sha256: sha256File(destPath),
      });
      stagedPaths.push(destPath);
    }

    const rawManifestPath = path.join(jobDir, 'raw_manifest.json');
    fs.writeFileSync(rawManifestPath, JSON.stringify(rawManifest, null, 2), 'utf8');

    const filesProcessed = rawManifest.map((m) => m.file_name);
    this.curationRepo.createJob({
      jobId,
      providerUsed,
      modelUsed: settings.model,
      filesProcessed,
    });

    let lastScriptPath = '';
    let attemptsUsed = 0;
    const extraWarnings: string[] = [];

    try {
      this.checkCancelled(jobId, input.signal);

      // Stage 2: Fast Out-of-Core DuckDB Profiler
      this.curationRepo.updateStatus(jobId, 'profiling', 0);
      input.onStage?.('profiling', `Profiling ${filesProcessed.length} raw file(s) with DuckDB...`);
      const profilePath = path.join(jobDir, 'profile.json');
      const profileArgs = ['--files', ...stagedPaths, '--out', profilePath];
      if (privacyMode) {
        profileArgs.push('--schema-only');
      }

      const profExec = await runPythonModule('profiler.py', profileArgs, {
        timeoutMs: 60_000,
        signal: input.signal,
      });
      this.checkCancelled(jobId, input.signal);
      if (profExec.exitCode !== 0) {
        throw new Error(`DuckDB profiling failed: ${profExec.stderr || profExec.stdout}`);
      }
      const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8')) as DuckDbProfile;

      // Stage 2B: Unique-value categorical normalization via Polars (when messy categories found & privacy mode OFF)
      const valueMappings: Record<string, Record<string, string>> = {};
      const messyPairs: Array<{ file: DuckDbProfileFile; cols: string[] }> = profile.files
        .filter((f) => (f.messy_categorical_columns?.length ?? 0) > 0)
        .map((f) => ({ file: f, cols: f.messy_categorical_columns! }));

      if (messyPairs.length > 0 && privacyMode) {
        extraWarnings.push(
          'Schema-Only Privacy Mode enabled: skipped unique-value LLM categorical mapping; script will standardize via deterministic string rules.',
        );
      } else if (messyPairs.length > 0 && !privacyMode) {
        this.curationRepo.updateStatus(jobId, 'mapping', 0);
        input.onStage?.('mapping', 'Extracting unique messy categorical values for normalization...');
        const uniquesByCol: Record<string, string[]> = {};
        for (const entry of messyPairs) {
          const uniqExec = await runPythonModule(
            'profiler.py',
            [
              '--extract-uniques',
              '--file',
              entry.file.file_path,
              '--columns',
              entry.cols.join(','),
              '--limit',
              '200',
            ],
            { timeoutMs: 30_000, signal: input.signal },
          );
          this.checkCancelled(jobId, input.signal);
          if (uniqExec.exitCode === 0) {
            const parsedUniques = safeJsonParse<Record<string, string[]>>(
              uniqExec.stdout,
              'Unique value extraction error',
            );
            for (const [col, vals] of Object.entries(parsedUniques)) {
              if (vals.length >= 2) {
                uniquesByCol[col] = vals;
              }
            }
          }
        }

        if (Object.keys(uniquesByCol).length > 0) {
          try {
            const mapPrompt = buildValueMappingPrompt(
              uniquesByCol,
              input.userInstructions,
              globalCurationRules,
            );
            const mapResp = await this.llmClient.completeWithFallback(
              settings,
              settings.fallback,
              {
                systemPrompt: mapPrompt.systemPrompt,
                userPrompt: mapPrompt.userPrompt,
                temperature: 0,
                jsonMode: true,
                maxTokens: 2048,
              },
              {
                usageRepo: this.aiUsageRepo,
                jobId,
                operation: 'value_mapping',
                maxTokensPerJob: settings.max_tokens_per_job,
              },
            );
            if (mapResp.usedFallback) {
              extraWarnings.push(
                `Value mapping failed over from ${settings.provider} to fallback ${mapResp.provider} (${mapResp.model}).`,
              );
            }
            const rawMapping = extractJsonObject(mapResp.content);
            for (const [col, dict] of Object.entries(rawMapping)) {
              if (dict && typeof dict === 'object' && !Array.isArray(dict)) {
                const cleanDict: Record<string, string> = {};
                for (const [k, v] of Object.entries(dict as Record<string, unknown>)) {
                  if (typeof v === 'string' && v.trim().length > 0) {
                    cleanDict[k] = v;
                  }
                }
                if (Object.keys(cleanDict).length > 0) {
                  valueMappings[col] = cleanDict;
                }
              }
            }
          } catch (mapErr) {
            const msg = sanitizeSecretsFromText(
              mapErr instanceof Error ? mapErr.message : String(mapErr),
              allSecrets,
            );
            extraWarnings.push(
              `Unique-value categorical mapping skipped (${msg}); falling back to Polars rules.`,
            );
          }
        }
      }

      const mappingsPath = path.join(jobDir, 'value_mappings.json');
      fs.writeFileSync(mappingsPath, JSON.stringify(valueMappings, null, 2), 'utf8');

      // Stage 3 & 4: LLM Polars + Pandera Planner + Sandboxed Execution & Self-Healing Loop
      let currentScript = '';
      let lastSandboxResult: SandboxRunJson | null = null;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        this.checkCancelled(jobId, input.signal);
        attemptsUsed = attempt;
        this.curationRepo.updateStatus(jobId, 'planning', attempt);
        input.onStage?.(
          'planning',
          attempt === 1
            ? `Planning Polars + Pandera script via ${providerUsed} (${modelUsed})...`
            : `Self-healing script from sandbox stderr (attempt ${attempt}/${maxRetries})...`,
          { attempt, max_attempts: maxRetries },
        );

        const prompt =
          attempt === 1
            ? buildPlannerPrompt({
                profileJson: profile as unknown as Record<string, unknown>,
                userInstructions: input.userInstructions,
                globalCurationRules,
                valueMappings,
                privacyMode,
                maxRowDropPct,
              })
            : buildRepairPrompt({
                previousScript: currentScript,
                stderr: lastSandboxResult?.stderr ?? 'Unknown error',
                attempt: attempt - 1,
                maxRetries,
              });

        const llmResp = await this.llmClient.completeWithFallback(
          settings,
          settings.fallback,
          {
            systemPrompt: prompt.systemPrompt,
            userPrompt: prompt.userPrompt,
            temperature: 0,
            maxTokens: 8192,
          },
          {
            usageRepo: this.aiUsageRepo,
            jobId,
            operation: attempt === 1 ? 'curation_plan' : 'curation_repair',
            maxTokensPerJob: settings.max_tokens_per_job,
          },
        );
        this.checkCancelled(jobId, input.signal);
        if (llmResp.usedFallback) {
          providerUsed = toAuditProviderId(llmResp.provider);
          modelUsed = llmResp.model;
          extraWarnings.push(
            `Primary provider (${settings.provider}) failed on attempt ${attempt}; failed over to ${llmResp.provider} (${llmResp.model}).`,
          );
        }

        currentScript = extractPythonCode(llmResp.content);
        // Ensure zero secrets ever appear in persisted scripts
        currentScript = sanitizeSecretsFromText(currentScript, allSecrets);

        lastScriptPath = path.join(scriptsDir, `attempt_${attempt}.py`);
        fs.writeFileSync(lastScriptPath, currentScript, 'utf8');

        // Clean curated output dir before each attempt so stale outputs cannot leak
        for (const existing of fs.readdirSync(curatedDir)) {
          fs.rmSync(path.join(curatedDir, existing), { force: true, recursive: true });
        }

        this.curationRepo.updateStatus(jobId, 'executing', attempt);
        input.onStage?.(
          'executing',
          `Executing Polars + Pandera script in sandbox (attempt ${attempt}/${maxRetries})...`,
          { attempt, max_attempts: maxRetries },
        );
        const runExec = await runPythonModule(
          'sandbox_runner.py',
          [
            '--script',
            lastScriptPath,
            '--raw-dir',
            rawDir,
            '--output-dir',
            curatedDir,
            '--work-dir',
            workDir,
            '--raw-files-json',
            JSON.stringify(stagedPaths),
            '--mappings-path',
            mappingsPath,
            '--timeout',
            '60',
          ],
          { timeoutMs: 75_000, signal: input.signal },
        );
        this.checkCancelled(jobId, input.signal);

        lastSandboxResult = safeJsonParse<SandboxRunJson>(
          runExec.stdout,
          `Sandbox runner failed (${runExec.stderr})`,
        );

        if (lastSandboxResult.ok) {
          break;
        }
      }

      if (!lastSandboxResult || !lastSandboxResult.ok) {
        const failMsg = sanitizeSecretsFromText(
          lastSandboxResult?.stderr || 'Curation script failed after maximum retries.',
          allSecrets,
        );
        const primaryRawRows = profile.files.reduce(
          (max, f) => Math.max(max, Number(f.row_count ?? 0)),
          0,
        );
        const failedReport: CurationAuditReport = {
          job_id: jobId,
          dataset_id: null,
          status: 'failed',
          provider_used: providerUsed,
          model_used: modelUsed,
          attempts: attemptsUsed,
          files_processed: filesProcessed,
          output_files: [],
          metrics: {
            raw_rows: primaryRawRows,
            clean_rows: 0,
            rows_removed: 0,
            nulls_fixed: 0,
            type_casts: 0,
            duration_ms: Date.now() - startedMs,
          },
          warnings: [...extraWarnings, failMsg],
          generated_script_path: lastScriptPath,
          privacy_mode_schema_only: privacyMode,
          error_summary: failMsg,
        };
        fs.writeFileSync(
          path.join(jobDir, 'audit_report.json'),
          JSON.stringify(failedReport, null, 2),
          'utf8',
        );
        this.curationRepo.saveAuditReport(failedReport, null, failMsg);
        return { audit_report: failedReport };
      }

      // Stage 5: Independent Hardcoded DuckDB Verification Gate (outside the LLM)
      this.checkCancelled(jobId, input.signal);
      this.curationRepo.updateStatus(jobId, 'verifying', attemptsUsed);
      input.onStage?.('verifying', 'Running independent DuckDB verification gate...');
      const warningsPath = path.join(workDir, 'script_warnings.json');
      const verifyArgs = [
        '--verify',
        '--raw-manifest',
        rawManifestPath,
        '--curated-dir',
        curatedDir,
        '--profile',
        profilePath,
        '--max-row-drop-pct',
        String(maxRowDropPct),
      ];
      if (fs.existsSync(warningsPath)) {
        verifyArgs.push('--warnings-path', warningsPath);
      }

      const verifyExec = await runPythonModule('verifier.py', verifyArgs, {
        timeoutMs: 60_000,
        signal: input.signal,
      });
      this.checkCancelled(jobId, input.signal);
      const verified = safeJsonParse<VerifierJson>(
        verifyExec.stdout,
        `Independent verification gate crashed (${verifyExec.stderr})`,
      );

      const mergedWarnings = Array.from(
        new Set([...extraWarnings, ...(verified.warnings ?? [])]),
      );

      const finalReport: CurationAuditReport = {
        job_id: jobId,
        dataset_id: null,
        status: verified.passed ? verified.status : 'failed',
        provider_used: providerUsed,
        model_used: modelUsed,
        attempts: attemptsUsed,
        files_processed: filesProcessed,
        output_files: verified.output_files ?? [],
        metrics: {
          raw_rows: verified.metrics?.raw_rows ?? 0,
          clean_rows: verified.metrics?.clean_rows ?? 0,
          rows_removed: verified.metrics?.rows_removed ?? 0,
          nulls_fixed: verified.metrics?.nulls_fixed ?? 0,
          type_casts: verified.metrics?.type_casts ?? 0,
          duration_ms: Date.now() - startedMs,
        },
        warnings: mergedWarnings,
        generated_script_path: lastScriptPath,
        privacy_mode_schema_only: privacyMode,
        error_summary: verified.passed ? null : (verified.error ?? 'Verification gate failed.'),
        schema_diff: verified.schema_diff,
        control_totals: verified.control_totals,
      };

      let createdDataset: DatasetDetail | undefined;

      // Feed verified curated output natively as Parquet (bypassing SQLite 200k-row JSON copy!)
      if (
        verified.passed &&
        verified.primary_output_path &&
        input.ingestToAnalytics !== false
      ) {
        this.checkCancelled(jobId, input.signal);
        this.curationRepo.updateStatus(jobId, 'ingesting', attemptsUsed);
        input.onStage?.('ingesting', 'Registering verified Parquet dataset & smart chart suggestions...');
        const defaultName =
          filesProcessed.length === 1
            ? `${path.parse(filesProcessed[0]!).name} (Curated)`
            : `Curated Dataset (${filesProcessed.length} files)`;
        const finalName = input.datasetName?.trim() || defaultName;
        const primaryOutputBase = path.basename(verified.primary_output_path);

        if (verified.primary_output_path.toLowerCase().endsWith('.parquet')) {
          createdDataset = await this.ingestion.createDatasetFromParquet({
            name: finalName,
            description: `Curated via ${providerUsed} (${modelUsed}) · Job ${jobId}`,
            sourceType: 'file',
            sourceSubtype: 'parquet',
            sourceConfig: {
              originalFileName: filesProcessed.join(', '),
              fileType: 'parquet',
              curationJobId: jobId,
              curatedOutputFile: primaryOutputBase,
            },
            sourceSummary: `AI Curated (${providerUsed}) • ${filesProcessed.join(' + ')}`,
            sourceParquetPath: verified.primary_output_path,
          });
        } else {
          const exportExec = await runPythonModule(
            'verifier.py',
            ['--export-rows', '--file', verified.primary_output_path, '--limit', '200000'],
            { timeoutMs: 60_000 },
          );
          if (exportExec.exitCode !== 0) {
            throw new Error(`Failed exporting curated rows: ${exportExec.stderr}`);
          }
          const exported = safeJsonParse<{ rows: Record<string, unknown>[] }>(
            exportExec.stdout,
            'Curated row export error',
          );

          createdDataset = this.ingestion.createDatasetFromRows({
            name: finalName,
            description: `Curated via ${providerUsed} (${modelUsed}) · Job ${jobId}`,
            sourceType: 'file',
            sourceSubtype: 'csv',
            sourceConfig: {
              originalFileName: filesProcessed.join(', '),
              fileType: 'csv',
              curationJobId: jobId,
              curatedOutputFile: primaryOutputBase,
            },
            sourceSummary: `AI Curated (${providerUsed}) • ${filesProcessed.join(' + ')}`,
            rawRows: exported.rows,
          });
        }

        finalReport.dataset_id = createdDataset.id;
      }

      fs.writeFileSync(
        path.join(jobDir, 'audit_report.json'),
        JSON.stringify(finalReport, null, 2),
        'utf8',
      );
      this.curationRepo.saveAuditReport(finalReport, createdDataset?.id ?? null, finalReport.error_summary);

      return { audit_report: finalReport, dataset: createdDataset };
    } catch (err) {
      if (err instanceof JobCancelledError || input.signal?.aborted) {
        this.curationRepo.updateStatus(jobId, 'cancelled', attemptsUsed);
        throw new JobCancelledError('Curation job cancelled by user.');
      }
      const safeErr = sanitizeSecretsFromText(
        err instanceof Error ? err.message : String(err),
        allSecrets,
      );
      const errorReport: CurationAuditReport = {
        job_id: jobId,
        dataset_id: null,
        status: 'failed',
        provider_used: providerUsed,
        model_used: modelUsed,
        attempts: attemptsUsed,
        files_processed: filesProcessed,
        output_files: [],
        metrics: {
          raw_rows: 0,
          clean_rows: 0,
          rows_removed: 0,
          nulls_fixed: 0,
          type_casts: 0,
          duration_ms: Date.now() - startedMs,
        },
        warnings: [...extraWarnings, safeErr],
        generated_script_path: lastScriptPath,
        privacy_mode_schema_only: privacyMode,
        error_summary: safeErr,
      };
      fs.writeFileSync(
        path.join(jobDir, 'audit_report.json'),
        JSON.stringify(errorReport, null, 2),
        'utf8',
      );
      this.curationRepo.saveAuditReport(errorReport, null, safeErr);
      return { audit_report: errorReport };
    }
  }

  /**
   * Executes a saved Curation Recipe deterministically with 0 LLM tokens.
   * When `recipe.autoHealOnDrift` is enabled and sandbox execution fails due to schema drift,
   * automatically invokes the LLM repair loop, verifies via DuckDB, and increments the recipe version.
   */
  public async runRecipeOnFiles(input: RunRecipeInput): Promise<CurationRecipeRunResult> {
    if (!input.files || input.files.length === 0) {
      throw new Error('Provide at least one dataset file to execute this recipe.');
    }

    const startedMs = Date.now();
    const settings = this.aiSettingsRepo.getResolvedSettings();
    const allSecrets = [
      settings.api_key,
      settings.fallback?.api_key,
      ...Object.values(settings.provider_keys),
    ];
    const maxRowDropPct = input.maxRowDropPctOverride ?? settings.max_row_drop_pct;
    const maxHealRetries = Math.max(1, Math.min(4, settings.max_retries));

    let recipe = input.recipe;
    let baseScript =
      recipe.kind === 'steps' && recipe.steps.length > 0 && !recipe.scriptCode.trim()
        ? compileRecipeStepsToScript(recipe.steps)
        : recipe.scriptCode;
    if (!baseScript.trim()) {
      throw new Error(`Recipe "${recipe.name}" does not contain executable Polars/Pandera script code.`);
    }

    const jobId = input.jobIdOverride || `cur_${crypto.randomBytes(6).toString('hex')}`;
    const jobDir = this.jobRootDir(jobId);
    const rawDir = path.join(jobDir, 'raw');
    const workDir = path.join(jobDir, 'work');
    const scriptsDir = path.join(jobDir, 'scripts');
    const curatedDir = path.join(jobDir, 'curated');

    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.mkdirSync(curatedDir, { recursive: true });

    const usedNames = new Set<string>();
    const rawManifest: Array<{ file_name: string; path: string; sha256: string }> = [];
    const stagedPaths: string[] = [];

    for (let i = 0; i < input.files.length; i++) {
      const file = input.files[i]!;
      let safeName = sanitizeFileName(file.originalName, i);
      if (usedNames.has(safeName)) {
        const parsed = path.parse(safeName);
        safeName = `${parsed.name}_${i + 1}${parsed.ext}`;
      }
      usedNames.add(safeName);

      const destPath = path.join(rawDir, safeName);
      if (file.filePath && fs.existsSync(file.filePath)) {
        fs.copyFileSync(file.filePath, destPath);
      } else if (file.buffer) {
        fs.writeFileSync(destPath, file.buffer);
      } else {
        throw new Error(`File "${file.originalName}" has neither buffer nor filePath.`);
      }
      try {
        fs.chmodSync(destPath, 0o444);
      } catch {
        // best effort
      }
      rawManifest.push({
        file_name: safeName,
        path: destPath,
        sha256: sha256File(destPath),
      });
      stagedPaths.push(destPath);
    }

    const rawManifestPath = path.join(jobDir, 'raw_manifest.json');
    fs.writeFileSync(rawManifestPath, JSON.stringify(rawManifest, null, 2), 'utf8');
    const mappingsPath = path.join(jobDir, 'value_mappings.json');
    fs.writeFileSync(mappingsPath, '{}', 'utf8');

    const filesProcessed = rawManifest.map((m) => m.file_name);
    let providerUsed: AuditProviderId = 'recipe';
    let modelUsed = `recipe-v${recipe.version}`;
    this.curationRepo.createJob({
      jobId,
      providerUsed,
      modelUsed,
      filesProcessed,
    });

    let lastScriptPath = '';
    let attemptsUsed = 0;
    let usedLlmAutoHeal = false;
    let llmTokensUsed = 0;
    const extraWarnings: string[] = [];

    try {
      this.checkCancelled(jobId, input.signal);
      // Profile raw inputs deterministically via DuckDB (0 LLM tokens)
      this.curationRepo.updateStatus(jobId, 'profiling', 0);
      input.onStage?.('profiling', `Profiling ${filesProcessed.length} input file(s) for recipe "${recipe.name}"...`);
      const profilePath = path.join(jobDir, 'profile.json');
      const profileArgs = ['--files', ...stagedPaths, '--out', profilePath];
      if (settings.privacy_mode_schema_only) {
        profileArgs.push('--schema-only');
      }
      const profExec = await runPythonModule('profiler.py', profileArgs, {
        timeoutMs: 60_000,
        signal: input.signal,
      });
      this.checkCancelled(jobId, input.signal);
      if (profExec.exitCode !== 0) {
        throw new Error(`DuckDB profiling failed: ${profExec.stderr || profExec.stdout}`);
      }
      const profileText = fs.readFileSync(profilePath, 'utf8');
      const profile = JSON.parse(profileText) as DuckDbProfile;

      // Attempt 1: Execute deterministic recipe directly with 0 LLM tokens!
      attemptsUsed = 1;
      let currentScript = baseScript;
      lastScriptPath = path.join(scriptsDir, 'recipe_attempt_1.py');
      fs.writeFileSync(lastScriptPath, currentScript, 'utf8');

      this.curationRepo.updateStatus(jobId, 'executing', 1);
      input.onStage?.('executing', `Executing recipe "${recipe.name}" v${recipe.version} (0 LLM tokens)...`, {
        attempt: 1,
        max_attempts: recipe.autoHealOnDrift ? maxHealRetries + 1 : 1,
      });

      let runExec = await runPythonModule(
        'sandbox_runner.py',
        [
          '--script',
          lastScriptPath,
          '--raw-dir',
          rawDir,
          '--output-dir',
          curatedDir,
          '--work-dir',
          workDir,
          '--raw-files-json',
          JSON.stringify(stagedPaths),
          '--mappings-path',
          mappingsPath,
          '--timeout',
          '60',
        ],
        { timeoutMs: 75_000, signal: input.signal },
      );
      this.checkCancelled(jobId, input.signal);

      let lastSandboxResult = safeJsonParse<SandboxRunJson>(
        runExec.stdout,
        `Sandbox runner failed (${runExec.stderr})`,
      );

      // Optional Drift Auto-Heal Loop (invoked ONLY when deterministic execution fails & toggle enabled)
      if (!lastSandboxResult.ok && recipe.autoHealOnDrift) {
        extraWarnings.push(
          `Recipe "${recipe.name}" v${recipe.version} failed on incoming data (schema drift); triggering AI auto-heal.`,
        );
        for (let healAttempt = 1; healAttempt <= maxHealRetries; healAttempt++) {
          this.checkCancelled(jobId, input.signal);
          attemptsUsed = 1 + healAttempt;
          this.curationRepo.updateStatus(jobId, 'planning', attemptsUsed);
          input.onStage?.(
            'planning',
            `Auto-healing drifted recipe via ${settings.provider} (repair ${healAttempt}/${maxHealRetries})...`,
            { attempt: attemptsUsed, max_attempts: 1 + maxHealRetries },
          );

          const driftContext = `${lastSandboxResult.stderr || 'Recipe execution failed.'}\n\nFresh DuckDB profile of incoming dataset:\n${profileText.slice(0, 6000)}`;
          const repairPrompt = buildRepairPrompt({
            previousScript: currentScript,
            stderr: driftContext,
            attempt: healAttempt,
            maxRetries: maxHealRetries,
          });

          const llmResp = await this.llmClient.completeWithFallback(
            settings,
            settings.fallback,
            {
              systemPrompt: repairPrompt.systemPrompt,
              userPrompt: repairPrompt.userPrompt,
              temperature: 0,
              maxTokens: 8192,
            },
            {
              usageRepo: this.aiUsageRepo,
              jobId,
              operation: 'recipe_auto_heal',
              maxTokensPerJob: settings.max_tokens_per_job,
            },
          );
          this.checkCancelled(jobId, input.signal);
          usedLlmAutoHeal = true;
          llmTokensUsed += llmResp.usage?.totalTokens ?? 0;
          providerUsed = toAuditProviderId(llmResp.provider);
          modelUsed = llmResp.model;

          currentScript = sanitizeSecretsFromText(extractPythonCode(llmResp.content), allSecrets);
          lastScriptPath = path.join(scriptsDir, `recipe_heal_${healAttempt}.py`);
          fs.writeFileSync(lastScriptPath, currentScript, 'utf8');

          for (const existing of fs.readdirSync(curatedDir)) {
            fs.rmSync(path.join(curatedDir, existing), { force: true, recursive: true });
          }

          this.curationRepo.updateStatus(jobId, 'executing', attemptsUsed);
          input.onStage?.(
            'executing',
            `Executing auto-healed recipe in sandbox (attempt ${attemptsUsed})...`,
            { attempt: attemptsUsed, max_attempts: 1 + maxHealRetries },
          );

          runExec = await runPythonModule(
            'sandbox_runner.py',
            [
              '--script',
              lastScriptPath,
              '--raw-dir',
              rawDir,
              '--output-dir',
              curatedDir,
              '--work-dir',
              workDir,
              '--raw-files-json',
              JSON.stringify(stagedPaths),
              '--mappings-path',
              mappingsPath,
              '--timeout',
              '60',
            ],
            { timeoutMs: 75_000, signal: input.signal },
          );
          this.checkCancelled(jobId, input.signal);

          lastSandboxResult = safeJsonParse<SandboxRunJson>(
            runExec.stdout,
            `Sandbox runner failed (${runExec.stderr})`,
          );
          if (lastSandboxResult.ok) break;
        }
      }

      if (!lastSandboxResult.ok) {
        const failMsg = sanitizeSecretsFromText(
          lastSandboxResult.stderr || `Recipe "${recipe.name}" failed execution.`,
          allSecrets,
        );
        const primaryRawRows = profile.files.reduce(
          (max, f) => Math.max(max, Number(f.row_count ?? 0)),
          0,
        );
        const failedReport: CurationAuditReport = {
          job_id: jobId,
          dataset_id: null,
          status: 'failed',
          provider_used: providerUsed,
          model_used: modelUsed,
          attempts: attemptsUsed,
          files_processed: filesProcessed,
          output_files: [],
          metrics: {
            raw_rows: primaryRawRows,
            clean_rows: 0,
            rows_removed: 0,
            nulls_fixed: 0,
            type_casts: 0,
            duration_ms: Date.now() - startedMs,
          },
          warnings: [...extraWarnings, failMsg],
          generated_script_path: lastScriptPath,
          privacy_mode_schema_only: settings.privacy_mode_schema_only,
          error_summary: failMsg,
        };
        fs.writeFileSync(
          path.join(jobDir, 'audit_report.json'),
          JSON.stringify(failedReport, null, 2),
          'utf8',
        );
        this.curationRepo.saveAuditReport(failedReport, null, failMsg);
        return {
          audit_report: failedReport,
          recipe,
          usedLlmAutoHeal,
          llmTokensUsed,
        };
      }

      // Independent DuckDB Verification Gate
      this.checkCancelled(jobId, input.signal);
      this.curationRepo.updateStatus(jobId, 'verifying', attemptsUsed);
      input.onStage?.('verifying', 'Running independent DuckDB verification gate...');
      const warningsPath = path.join(workDir, 'script_warnings.json');
      const verifyArgs = [
        '--verify',
        '--raw-manifest',
        rawManifestPath,
        '--curated-dir',
        curatedDir,
        '--profile',
        profilePath,
        '--max-row-drop-pct',
        String(maxRowDropPct),
      ];
      if (fs.existsSync(warningsPath)) {
        verifyArgs.push('--warnings-path', warningsPath);
      }

      const verifyExec = await runPythonModule('verifier.py', verifyArgs, {
        timeoutMs: 60_000,
        signal: input.signal,
      });
      this.checkCancelled(jobId, input.signal);
      const verified = safeJsonParse<VerifierJson>(
        verifyExec.stdout,
        `Independent verification gate crashed (${verifyExec.stderr})`,
      );

      if (verified.passed && this.recipesRepo) {
        const updatedRecipe = this.recipesRepo.recordRun(
          recipe.id,
          usedLlmAutoHeal ? currentScript : undefined,
        );
        if (updatedRecipe) {
          recipe = updatedRecipe;
          if (usedLlmAutoHeal) {
            extraWarnings.push(
              `Auto-healed recipe saved as "${recipe.name}" v${recipe.version}.`,
            );
          }
        }
      }

      const mergedWarnings = Array.from(
        new Set([...extraWarnings, ...(verified.warnings ?? [])]),
      );

      const finalReport: CurationAuditReport = {
        job_id: jobId,
        dataset_id: null,
        status: verified.passed ? verified.status : 'failed',
        provider_used: providerUsed,
        model_used: modelUsed,
        attempts: attemptsUsed,
        files_processed: filesProcessed,
        output_files: verified.output_files ?? [],
        metrics: {
          raw_rows: verified.metrics?.raw_rows ?? 0,
          clean_rows: verified.metrics?.clean_rows ?? 0,
          rows_removed: verified.metrics?.rows_removed ?? 0,
          nulls_fixed: verified.metrics?.nulls_fixed ?? 0,
          type_casts: verified.metrics?.type_casts ?? 0,
          duration_ms: Date.now() - startedMs,
        },
        warnings: mergedWarnings,
        generated_script_path: lastScriptPath,
        privacy_mode_schema_only: settings.privacy_mode_schema_only,
        error_summary: verified.passed ? null : (verified.error ?? 'Verification gate failed.'),
        schema_diff: verified.schema_diff,
        control_totals: verified.control_totals,
      };

      let createdDataset: DatasetDetail | undefined;
      if (verified.passed && verified.primary_output_path && input.ingestToAnalytics !== false) {
        this.checkCancelled(jobId, input.signal);
        this.curationRepo.updateStatus(jobId, 'ingesting', attemptsUsed);
        input.onStage?.('ingesting', 'Registering verified Parquet dataset...');
        const defaultName = `${path.parse(filesProcessed[0]!).name} (${recipe.name})`;
        const finalName = input.datasetName?.trim() || defaultName;
        const primaryOutputBase = path.basename(verified.primary_output_path);

        createdDataset = await this.ingestion.createDatasetFromParquet({
          name: finalName,
          description: usedLlmAutoHeal
            ? `Curated via recipe "${recipe.name}" v${recipe.version} (auto-healed by ${providerUsed}) · Job ${jobId}`
            : `Curated deterministically via recipe "${recipe.name}" v${recipe.version} (0 LLM tokens) · Job ${jobId}`,
          sourceType: 'file',
          sourceSubtype: 'parquet',
          sourceConfig: {
            originalFileName: filesProcessed.join(', '),
            fileType: 'parquet',
            curationJobId: jobId,
            recipeId: recipe.id,
            recipeVersion: recipe.version,
            curatedOutputFile: primaryOutputBase,
          },
          sourceSummary: `Recipe "${recipe.name}" v${recipe.version} • ${filesProcessed.join(' + ')}`,
          sourceParquetPath: verified.primary_output_path,
        });
        finalReport.dataset_id = createdDataset.id;
      }

      fs.writeFileSync(
        path.join(jobDir, 'audit_report.json'),
        JSON.stringify(finalReport, null, 2),
        'utf8',
      );
      this.curationRepo.saveAuditReport(
        finalReport,
        createdDataset?.id ?? null,
        finalReport.error_summary,
      );

      return {
        audit_report: finalReport,
        dataset: createdDataset,
        recipe,
        usedLlmAutoHeal,
        llmTokensUsed,
      };
    } catch (err) {
      if (err instanceof JobCancelledError || input.signal?.aborted) {
        this.curationRepo.updateStatus(jobId, 'cancelled', attemptsUsed);
        throw new JobCancelledError('Curation recipe job cancelled by user.');
      }
      const safeErr = sanitizeSecretsFromText(
        err instanceof Error ? err.message : String(err),
        allSecrets,
      );
      const errorReport: CurationAuditReport = {
        job_id: jobId,
        dataset_id: null,
        status: 'failed',
        provider_used: providerUsed,
        model_used: modelUsed,
        attempts: attemptsUsed,
        files_processed: filesProcessed,
        output_files: [],
        metrics: {
          raw_rows: 0,
          clean_rows: 0,
          rows_removed: 0,
          nulls_fixed: 0,
          type_casts: 0,
          duration_ms: Date.now() - startedMs,
        },
        warnings: [...extraWarnings, safeErr],
        generated_script_path: lastScriptPath,
        privacy_mode_schema_only: settings.privacy_mode_schema_only,
        error_summary: safeErr,
      };
      fs.writeFileSync(
        path.join(jobDir, 'audit_report.json'),
        JSON.stringify(errorReport, null, 2),
        'utf8',
      );
      this.curationRepo.saveAuditReport(errorReport, null, safeErr);
      return {
        audit_report: errorReport,
        recipe,
        usedLlmAutoHeal,
        llmTokensUsed,
      };
    }
  }

  /**
   * Stages any existing workspace dataset (SQL, URL, Google Sheets, File, or Virtual)
   * as an immutable raw Parquet file for AI curation or zero-token Recipe replay.
   */
  public async stageDatasetSnapshotAsRawFile(
    datasetId: string,
  ): Promise<{ originalName: string; tempFilePath: string; datasetName: string }> {
    if (!this.analyticsRepo) {
      throw new Error('Analytics repository is unavailable for dataset staging.');
    }
    const stored = this.analyticsRepo.getStoredDataset(datasetId);
    if (!stored) {
      throw new Error('Dataset not found.');
    }
    const stageDir = path.join(os.tmpdir(), 'prism-curate-stage');
    fs.mkdirSync(stageDir, { recursive: true });
    const base = sanitizeDownloadName(stored.name, 'dataset');
    const tempFilePath = path.join(
      stageDir,
      `${base}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.parquet`,
    );

    if (stored.storageFormat === 'parquet' && stored.parquetPath && fs.existsSync(stored.parquetPath)) {
      fs.copyFileSync(stored.parquetPath, tempFilePath);
    } else {
      const exported = await exportDatasetToFormat(this.appDb, stored, 'parquet');
      fs.writeFileSync(tempFilePath, exported.buffer);
    }

    return {
      originalName: `${base}.parquet`,
      tempFilePath,
      datasetName: stored.name,
    };
  }

  public getJobScript(jobId: string): { job_id: string; path: string; code: string } | null {
    const report = this.curationRepo.getAuditReport(jobId);
    if (!report || !report.generated_script_path) return null;
    const resolved = path.resolve(report.generated_script_path);
    const jobRoot = path.resolve(this.jobRootDir(jobId));
    if (!resolved.startsWith(jobRoot) || !fs.existsSync(resolved)) {
      return null;
    }
    return {
      job_id: jobId,
      path: report.generated_script_path,
      code: fs.readFileSync(resolved, 'utf8'),
    };
  }
}
