import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CURATION_ENGINE_DIR = path.resolve(__dirname, '../../../curation_engine');

export function resolvePythonExecutable(): string {
  const envOverride = process.env.PRISM_PYTHON_BIN?.trim();
  if (envOverride && fs.existsSync(envOverride)) {
    return envOverride;
  }

  const winVenv = path.join(CURATION_ENGINE_DIR, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) {
    return winVenv;
  }

  const unixVenv = path.join(CURATION_ENGINE_DIR, '.venv', 'bin', 'python');
  if (fs.existsSync(unixVenv)) {
    return unixVenv;
  }

  throw new Error(
    `Python curation virtual environment not found at "${winVenv}". ` +
      'Run "py -3.14 -m venv server/curation_engine/.venv" and install server/curation_engine/requirements.txt.',
  );
}

export interface PythonExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function runPythonModule(
  scriptFileName: string,
  args: string[],
  options: { timeoutMs?: number; cwd?: string; signal?: AbortSignal } = {},
): Promise<PythonExecResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({
      exitCode: 130,
      stdout: '',
      stderr: 'Cancelled before execution.',
    });
  }

  const pythonBin = resolvePythonExecutable();
  const scriptPath = path.join(CURATION_ENGINE_DIR, scriptFileName);
  const timeoutMs = options.timeoutMs ?? 90_000;

  // Build stripped environment — NEVER forward API keys or ANALYTICS_SECRET_KEY to Python!
  const safeEnv: NodeJS.ProcessEnv = {
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
  };
  for (const key of ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (process.env[key]) {
      safeEnv[key] = process.env[key];
    }
  }

  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, [scriptPath, ...args], {
      cwd: options.cwd ?? CURATION_ENGINE_DIR,
      env: safeEnv,
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (aborted) {
        resolve({
          exitCode: 130,
          stdout,
          stderr: `${stderr}\nJob cancelled by user.`.trim(),
        });
        return;
      }
      if (timedOut) {
        resolve({
          exitCode: 124,
          stdout,
          stderr: `${stderr}\nProcess timed out after ${Math.round(timeoutMs / 1000)}s.`.trim(),
        });
        return;
      }
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}
