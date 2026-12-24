import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;

let cachedKey: Buffer | null = null;
let cachedKeyPath: string | null = null;

export function getEncryptionKey(dataDir: string): Buffer {
  const envKey = process.env.ANALYTICS_SECRET_KEY?.trim();
  if (envKey) {
    return crypto.createHash('sha256').update(envKey, 'utf8').digest();
  }

  const keyPath = path.join(dataDir, '.secret.key');
  if (cachedKey && cachedKeyPath === keyPath) {
    return cachedKey;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    const buf = Buffer.from(raw, 'hex');
    if (buf.length === KEY_BYTES) {
      cachedKey = buf;
      cachedKeyPath = keyPath;
      return buf;
    }
  }

  const fresh = crypto.randomBytes(KEY_BYTES);
  fs.writeFileSync(keyPath, fresh.toString('hex'), { mode: 0o600 });
  cachedKey = fresh;
  cachedKeyPath = keyPath;
  return fresh;
}

export function encryptJson(payload: unknown, dataDir: string): string {
  const key = getEncryptionKey(dataDir);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptJson<T = Record<string, unknown>>(encoded: string | null, dataDir: string): T {
  if (!encoded) return {} as T;
  const parts = encoded.split('.');
  if (parts.length !== 3) {
    throw new Error('Corrupted encrypted source configuration');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey(dataDir);
  const iv = Buffer.from(ivB64!, 'base64');
  const tag = Buffer.from(tagB64!, 'base64');
  const encrypted = Buffer.from(dataB64!, 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  return JSON.parse(decrypted) as T;
}

export function encryptString(plaintext: string, dataDir: string): string {
  const key = getEncryptionKey(dataDir);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptString(encoded: string | null | undefined, dataDir: string): string | null {
  if (!encoded) return null;
  const parts = encoded.split('.');
  if (parts.length !== 3) {
    throw new Error('Corrupted encrypted secret value');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey(dataDir);
  const iv = Buffer.from(ivB64!, 'base64');
  const tag = Buffer.from(tagB64!, 'base64');
  const encrypted = Buffer.from(dataB64!, 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

export function maskApiKey(rawKey: string | null | undefined): string | null {
  if (!rawKey) return null;
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) {
    return '••••';
  }
  const prefixLen =
    trimmed.startsWith('sk-') || trimmed.startsWith('AIz') || trimmed.startsWith('AQ.') ? 3 : 2;
  const prefix = trimmed.slice(0, prefixLen);
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

export function sanitizeSecretsFromText(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.trim().length >= 4) {
      out = out.split(secret).join('[REDACTED_KEY]');
    }
  }
  return out;
}

const SENSITIVE_HEADER_PATTERN = /(authorization|token|api[-_]?key|secret|cookie|password)/i;

export function redactSourceConfig(config: Record<string, unknown>): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...config };

  if (typeof clone.password === 'string' && clone.password.length > 0) {
    clone.password = '••••••••';
  }

  if (typeof clone.connectionString === 'string' && clone.connectionString.length > 0) {
    try {
      const parsed = new URL(clone.connectionString);
      if (parsed.password) {
        parsed.password = '••••••';
      }
      clone.connectionString = parsed.toString();
    } catch {
      clone.connectionString = '••••••••';
    }
  }

  if (clone.headers && typeof clone.headers === 'object' && !Array.isArray(clone.headers)) {
    const redactedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(clone.headers as Record<string, unknown>)) {
      if (SENSITIVE_HEADER_PATTERN.test(k)) {
        redactedHeaders[k] = '••••••••';
      } else {
        redactedHeaders[k] = String(v ?? '');
      }
    }
    clone.headers = redactedHeaders;
  }

  return clone;
}
