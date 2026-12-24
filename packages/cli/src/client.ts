import fs from 'node:fs';
import path from 'node:path';

export interface PrismCliDeps {
  fetchImpl?: typeof fetch;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
}

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx !== -1) {
        flags[body.slice(0, eqIdx)] = body.slice(eqIdx + 1);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[body] = next;
          i++;
        } else {
          flags[body] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function getFlagStr(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function buildHelpText(): string {
  return [
    'Prism Analytics CLI (prism-cli)',
    '',
    'Global Flags / Environment:',
    '  --url <baseUrl>     Prism server URL (or PRISM_URL, default http://localhost:4000)',
    '  --token <apiToken>  Personal API Token (or PRISM_TOKEN)',
    '',
    'Commands:',
    '  prism datasets',
    '  prism push <datasetId> <filePath> [--mode replace|append]',
    '  prism curate <file1> [file2...] [--name <name>] [--instructions <text>] [--privacy]',
    '  prism recipe run <recipeId> [--file <filePath> | --dataset <datasetId>] [--name <name>]',
    '  prism query <datasetId> [--type bar|line|kpi|table|...] [--x <col>] [--y <col>] [--agg sum|avg|count|...] [--title <title>]',
    '  prism export <datasetId> [--format csv|parquet|xlsx|json] [--out <filePath>]',
  ].join('\n');
}

function makeFileBlob(filePath: string): { blob: Blob; fileName: string } {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const buf = fs.readFileSync(resolved);
  return {
    blob: new Blob([buf]),
    fileName: path.basename(resolved),
  };
}

async function readJsonOrError(res: Response): Promise<unknown> {
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-json
    }
  }
  if (!res.ok) {
    const msg =
      (parsed && typeof parsed.error === 'string' && parsed.error) ||
      `HTTP ${res.status} ${res.statusText}: ${text.slice(0, 200)}`;
    throw new Error(msg);
  }
  return parsed ?? text;
}

export async function runCli(argv: string[], deps: PrismCliDeps = {}): Promise<number> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const stdout = deps.stdout ?? ((s: string) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr ?? ((s: string) => process.stderr.write(`${s}\n`));
  const env = deps.env ?? process.env;

  const { positionals, flags } = parseCliArgs(argv);
  const cmd = positionals[0];

  if (!cmd || cmd === 'help' || flags.help || flags.h) {
    stdout(buildHelpText());
    return 0;
  }

  const baseUrl = (getFlagStr(flags, 'url') ?? env.PRISM_URL ?? 'http://localhost:4000').replace(
    /\/+$/,
    '',
  );
  const token = getFlagStr(flags, 'token') ?? env.PRISM_TOKEN ?? '';

  if (!token) {
    stderr(
      'Error: Missing API token. Pass --token prism_pk_... or set PRISM_TOKEN in your environment.',
    );
    return 1;
  }

  const authHeaders: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };

  try {
    // 1. prism datasets
    if (cmd === 'datasets') {
      const res = await fetchImpl(`${baseUrl}/api/v1/datasets`, { headers: authHeaders });
      const data = await readJsonOrError(res);
      stdout(JSON.stringify(data, null, 2));
      return 0;
    }

    // 2. prism push <datasetId> <filePath> [--mode replace|append]
    if (cmd === 'push') {
      const datasetId = positionals[1];
      const filePath = positionals[2];
      if (!datasetId || !filePath) {
        throw new Error('Usage: prism push <datasetId> <filePath> [--mode replace|append]');
      }
      const mode = getFlagStr(flags, 'mode') === 'append' ? 'append' : 'replace';
      const { blob, fileName } = makeFileBlob(filePath);
      const fd = new FormData();
      fd.append('file', blob, fileName);
      fd.append('mode', mode);

      const res = await fetchImpl(
        `${baseUrl}/api/v1/datasets/${encodeURIComponent(datasetId)}/push?mode=${encodeURIComponent(mode)}`,
        { method: 'POST', headers: authHeaders, body: fd },
      );
      const data = await readJsonOrError(res);
      stdout(JSON.stringify(data, null, 2));
      return 0;
    }

    // 3. prism curate <file1> [file2...] [--name ...] [--instructions ...] [--privacy]
    if (cmd === 'curate') {
      const filePaths = positionals.slice(1);
      if (filePaths.length === 0) {
        throw new Error('Usage: prism curate <file1> [file2...] [--name <name>] [--privacy]');
      }
      const fd = new FormData();
      for (const fp of filePaths) {
        const { blob, fileName } = makeFileBlob(fp);
        fd.append('files', blob, fileName);
      }
      const name = getFlagStr(flags, 'name');
      const instructions = getFlagStr(flags, 'instructions');
      if (name) fd.append('name', name);
      if (instructions) fd.append('userInstructions', instructions);
      if (flags.privacy) fd.append('privacyMode', 'true');

      const res = await fetchImpl(`${baseUrl}/api/v1/curation/run`, {
        method: 'POST',
        headers: authHeaders,
        body: fd,
      });
      const data = await readJsonOrError(res);
      stdout(JSON.stringify(data, null, 2));
      return 0;
    }

    // 4. prism recipe run <recipeId> [--file <path> | --dataset <id>] [--name <name>]
    if (cmd === 'recipe') {
      const sub = positionals[1];
      const recipeId = positionals[2];
      if (sub !== 'run' || !recipeId) {
        throw new Error(
          'Usage: prism recipe run <recipeId> [--file <filePath> | --dataset <datasetId>] [--name <name>]',
        );
      }
      const fileArg = getFlagStr(flags, 'file');
      const datasetArg = getFlagStr(flags, 'dataset');
      const name = getFlagStr(flags, 'name');

      let res: Response;
      if (fileArg) {
        const fd = new FormData();
        const { blob, fileName } = makeFileBlob(fileArg);
        fd.append('files', blob, fileName);
        if (name) fd.append('name', name);
        res = await fetchImpl(`${baseUrl}/api/v1/recipes/${encodeURIComponent(recipeId)}/run`, {
          method: 'POST',
          headers: authHeaders,
          body: fd,
        });
      } else if (datasetArg) {
        res = await fetchImpl(`${baseUrl}/api/v1/recipes/${encodeURIComponent(recipeId)}/run`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ datasetId: datasetArg, name }),
        });
      } else {
        throw new Error('Provide either --file <filePath> or --dataset <datasetId>.');
      }

      const data = await readJsonOrError(res);
      stdout(JSON.stringify(data, null, 2));
      return 0;
    }

    // 5. prism query <datasetId> [--type bar] [--x col] [--y col] [--agg sum] [--title ...]
    if (cmd === 'query') {
      const datasetId = positionals[1];
      if (!datasetId) {
        throw new Error(
          'Usage: prism query <datasetId> [--type bar|line|kpi|table] [--x <col>] [--y <col>] [--agg sum|avg|count]',
        );
      }
      const chartType = getFlagStr(flags, 'type') ?? 'table';
      const payload = {
        config: {
          chartType,
          title: getFlagStr(flags, 'title') ?? `CLI ${chartType} query`,
          xColumn: getFlagStr(flags, 'x'),
          yColumn: getFlagStr(flags, 'y'),
          seriesColumn: getFlagStr(flags, 'series'),
          aggregation: getFlagStr(flags, 'agg') ?? 'sum',
          dateGranularity: getFlagStr(flags, 'granularity'),
        },
      };
      const res = await fetchImpl(
        `${baseUrl}/api/v1/datasets/${encodeURIComponent(datasetId)}/query`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = await readJsonOrError(res);
      stdout(JSON.stringify(data, null, 2));
      return 0;
    }

    // 6. prism export <datasetId> [--format csv|parquet|xlsx|json] [--out <filePath>]
    if (cmd === 'export') {
      const datasetId = positionals[1];
      if (!datasetId) {
        throw new Error(
          'Usage: prism export <datasetId> [--format csv|parquet|xlsx|json] [--out <filePath>]',
        );
      }
      const format = (getFlagStr(flags, 'format') ?? 'csv').toLowerCase();
      const outPath = getFlagStr(flags, 'out');
      const res = await fetchImpl(
        `${baseUrl}/api/v1/datasets/${encodeURIComponent(datasetId)}/export?format=${encodeURIComponent(format)}`,
        { headers: authHeaders },
      );
      if (!res.ok) {
        await readJsonOrError(res);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (outPath) {
        const resolvedOut = path.resolve(outPath);
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        fs.writeFileSync(resolvedOut, buf);
        stdout(JSON.stringify({ ok: true, outputPath: resolvedOut, bytes: buf.byteLength }));
      } else {
        stdout(buf.toString('utf8'));
      }
      return 0;
    }

    stderr(`Unknown command "${cmd}". Run "prism --help" for usage.`);
    return 1;
  } catch (err) {
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
