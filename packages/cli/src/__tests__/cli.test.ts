import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCliArgs, runCli } from '../client.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('prism-cli', () => {
  it('parses positional arguments and --key value / --key=value / boolean flags', () => {
    const parsed = parseCliArgs([
      'push',
      'ds_123',
      './sales.csv',
      '--mode=append',
      '--token',
      'prism_pk_abc',
      '--privacy',
    ]);
    expect(parsed.positionals).toEqual(['push', 'ds_123', './sales.csv']);
    expect(parsed.flags).toEqual({
      mode: 'append',
      token: 'prism_pk_abc',
      privacy: true,
    });
  });

  it('prints help with exit code 0 and rejects missing token with exit code 1', async () => {
    const out: string[] = [];
    const err: string[] = [];

    const helpCode = await runCli(['--help'], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      env: {},
    });
    expect(helpCode).toBe(0);
    expect(out.join('\n')).toContain('prism push');

    const noTokCode = await runCli(['datasets'], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      env: {},
    });
    expect(noTokCode).toBe(1);
    expect(err.join('\n')).toContain('Missing API token');
  });

  it('dispatches datasets, query, and export commands cleanly with Bearer auth', async () => {
    const dir = makeTempDir();
    const outCsv = path.join(dir, 'exported.csv');
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization') });

      if (url.endsWith('/api/v1/datasets')) {
        return new Response(JSON.stringify({ datasets: [{ id: 'ds_1', name: 'Sales' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/datasets/ds_1/query')) {
        return new Response(JSON.stringify({ chartType: 'kpi', kpi: { value: 420 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/datasets/ds_1/export')) {
        return new Response('id,rev\n1,420\n', {
          status: 200,
          headers: { 'Content-Type': 'text/csv' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const stdoutLines: string[] = [];
    const deps = {
      fetchImpl: mockFetch,
      stdout: (s: string) => stdoutLines.push(s),
      stderr: () => {},
      env: { PRISM_URL: 'http://prism.test', PRISM_TOKEN: 'prism_pk_test123' },
    };

    expect(await runCli(['datasets'], deps)).toBe(0);
    expect(
      await runCli(['query', 'ds_1', '--type', 'kpi', '--y', 'rev', '--agg', 'sum'], deps),
    ).toBe(0);
    expect(
      await runCli(['export', 'ds_1', '--format', 'csv', '--out', outCsv], deps),
    ).toBe(0);

    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.auth === 'Bearer prism_pk_test123')).toBe(true);
    expect(fs.readFileSync(outCsv, 'utf8')).toBe('id,rev\n1,420\n');
  });
});
