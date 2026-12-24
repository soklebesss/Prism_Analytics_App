export interface PlannerPromptOptions {
  profileJson: Record<string, unknown>;
  userInstructions?: string;
  globalCurationRules?: string;
  valueMappings?: Record<string, Record<string, string>>;
  privacyMode: boolean;
  maxRowDropPct: number;
}

export function buildValueMappingPrompt(
  uniquesByColumn: Record<string, string[]>,
  userInstructions?: string,
  globalCurationRules?: string,
): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are a deterministic data standardization engine.',
    'You receive ONLY unique values extracted from messy categorical columns.',
    'Return ONLY a valid JSON object mapping each column name to a dictionary of { "raw_value": "canonical_value" }.',
    'Rules:',
    '- Fix inconsistent casing, leading/trailing whitespace, punctuation variants, and obvious typos/abbreviations (e.g. "u.s.a." / "USA" / " United States " -> "United States").',
    '- Preserve distinct legitimate categories unchanged (do not over-merge unrelated categories).',
    '- Omit entries where raw_value is already clean or map clean values to themselves.',
    '- Output STRICT JSON only — no markdown fences, no commentary.',
  ].join('\n');

  const userLines = [
    'Standardize the unique categorical values below into canonical labels:',
    JSON.stringify(uniquesByColumn, null, 2),
  ];
  if (globalCurationRules?.trim()) {
    userLines.push(`\nWorkspace global curation standards:\n${globalCurationRules.trim()}`);
  }
  if (userInstructions?.trim()) {
    userLines.push(`\nAdditional user guidance: ${userInstructions.trim()}`);
  }

  return { systemPrompt, userPrompt: userLines.join('\n') };
}

export function buildPlannerPrompt(options: PlannerPromptOptions): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt = [
    'You are a Principal Data Engineer writing a standalone, production-grade Python Polars + Pandera curation script.',
    'You act strictly as a PLANNER — your code will execute deterministically in a sandboxed Polars runtime.',
    '',
    'PRE-INJECTED GLOBALS AVAILABLE IN YOUR SCRIPT (do NOT hardcode paths or import os/sys/subprocess):',
    '- RAW_INPUT_DIR: pathlib.Path (READ-ONLY directory containing raw input files)',
    '- RAW_FILES: dict[str, pathlib.Path] mapping original filename -> read-only Path (e.g. RAW_FILES["sales.csv"])',
    '- RAW_FILE_LIST: list[pathlib.Path] of all input files in upload order',
    '- OUTPUT_DIR: pathlib.Path (the ONLY writable directory; write your curated .parquet file here)',
    '- VALUE_MAPPINGS: dict[str, dict[str, str]] pre-computed canonical value mappings for messy categorical columns (may be empty)',
    '- record_warning(msg: str): call to record notable data fixes (e.g. clamped outliers, deduplicated rows, dropped invalid keys)',
    '',
    'STRICT SECURITY & RUNTIME RULES (enforced by AST gate + sandbox):',
    '1. Allowed imports ONLY: polars (as pl), pandera.polars (as pa), re, json, math, datetime, decimal, pathlib, typing, collections, functools, itertools, unicodedata, statistics.',
    '2. NEVER import os, sys, subprocess, shutil, socket, requests, urllib, http, io, tempfile, glob, or call open()/eval()/exec().',
    '3. NEVER write to RAW_INPUT_DIR or mutate any input file. Write curated output(s) ONLY to OUTPUT_DIR / "<name>_clean.parquet".',
    '4. Use Polars lazy APIs (pl.scan_csv / pl.scan_parquet / pl.scan_ndjson) whenever possible for large files; for JSON arrays use pl.read_json(...) and for Excel use pl.read_excel(..., engine="openpyxl").',
    '5. Clean thoroughly: strip whitespace, normalize column names/values, parse currency strings (e.g. "$1,250.50" or "($200)") to Float64, parse mixed date formats safely with coalesce(str.to_date(..., strict=False)), remove exact duplicate rows, handle invalid nulls/outliers gracefully (avoid dropping >' +
      `${options.maxRowDropPct}%` +
      ' of rows silently unless deduplicating).',
    '6. If VALUE_MAPPINGS contains a column, apply deterministic pl.col(col).cast(pl.String).str.strip_chars().replace(VALUE_MAPPINGS[col]) across the dataset.',
    '7. If multiple files are present, clean each file and join related files cleanly (casting join keys to matching cleaned types before joining; prefer left join from the primary/fact table so valid primary records are not silently lost).',
    '8. MANDATORY PANDERA VALIDATION: End the script with a pandera.polars.DataFrameSchema(...) verifying column types, nullability, basic value checks (e.g. non-empty output `len(df) > 0`), and call `validated = schema.validate(df)` BEFORE writing `validated.write_parquet(OUTPUT_DIR / "<output>_clean.parquet")`.',
    '9. Output ONLY valid Python code inside a single ```python ... ``` block (or raw Python). No extra prose.',
  ].join('\n');

  const sanitizedProfile = {
    ...options.profileJson,
    files: Array.isArray(options.profileJson.files)
      ? (options.profileJson.files as Array<Record<string, unknown>>).map(
          ({ file_path: _omitPath, ...rest }) => rest,
        )
      : options.profileJson.files,
  };

  const userParts: string[] = [
    'Dataset DuckDB Profile (compact metadata only):',
    JSON.stringify(sanitizedProfile, null, 2),
  ];

  if (options.privacyMode) {
    userParts.push(
      '\nPRIVACY MODE ACTIVE: Sample rows were intentionally withheld. Rely on column names, inferred types, null percentages, distinct counts, and numeric quantiles.',
    );
  }

  if (options.valueMappings && Object.keys(options.valueMappings).length > 0) {
    userParts.push(
      '\nPre-computed VALUE_MAPPINGS columns available in runtime global `VALUE_MAPPINGS`: ' +
        JSON.stringify(Object.keys(options.valueMappings)),
    );
  }

  if (options.globalCurationRules?.trim()) {
    userParts.push(
      `\nWorkspace global curation standards (always enforce unless contradicted by user instructions):\n${options.globalCurationRules.trim()}`,
    );
  }

  if (options.userInstructions?.trim()) {
    userParts.push(`\nUser cleaning instructions:\n${options.userInstructions.trim()}`);
  }

  userParts.push(
    '\nWrite the complete standalone Polars + Pandera Python script now.',
  );

  return { systemPrompt, userPrompt: userParts.join('\n') };
}

export function buildRepairPrompt(params: {
  previousScript: string;
  stderr: string;
  attempt: number;
  maxRetries: number;
}): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are repairing a Python Polars + Pandera dataset curation script that failed AST validation, runtime execution, or Pandera schema validation.',
    'Keep all sandbox security constraints: ONLY allowed imports (polars, pandera.polars, re, json, math, datetime, decimal, pathlib, typing, collections, functools, itertools, unicodedata, statistics), NO os/sys/subprocess/socket/open/eval/exec, write ONLY to OUTPUT_DIR / "<name>_clean.parquet", and MUST end with pandera.polars.DataFrameSchema(...).validate(df).',
    'Return the complete corrected standalone Python script ONLY inside a ```python ... ``` block.',
  ].join('\n');

  const userPrompt = [
    `Attempt ${params.attempt} of ${params.maxRetries} failed with the following error:`,
    '```text',
    params.stderr.slice(0, 3500),
    '```',
    '',
    'Previous script:',
    '```python',
    params.previousScript,
    '```',
    '',
    'Fix the root cause and return the full corrected Python script.',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

export function extractPythonCode(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Prefer an explicitly python-tagged code fence over earlier explanatory fences
  const pyFenced = withoutThink.match(/```(?:python|py)\s*\r?\n([\s\S]*?)```/i);
  if (pyFenced?.[1]) {
    return pyFenced[1].trim();
  }
  const anyFenced = withoutThink.match(/```[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)```/);
  if (anyFenced?.[1]) {
    return anyFenced[1].trim();
  }
  // Handle truncated/unclosed opening fence from smaller local models
  const unclosed = withoutThink.match(/^```(?:python|py)?\s*\r?\n([\s\S]*)$/i);
  if (unclosed?.[1]) {
    return unclosed[1].trim();
  }
  return withoutThink;
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const jsonFenced = withoutThink.match(/```json\s*\r?\n([\s\S]*?)```/i);
  const anyFenced = withoutThink.match(/```[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)```/);
  const candidate = (jsonFenced?.[1] ?? anyFenced?.[1] ?? withoutThink).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('LLM did not return a JSON object for categorical value mapping.');
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected a JSON object for categorical value mapping.');
  }
  return parsed as Record<string, unknown>;
}
