import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';

export function createDiskUpload(
  dataDir: string,
  limits: { fileSize: number; files?: number },
) {
  const tmpDir = path.join(dataDir, 'tmp_uploads');
  fs.mkdirSync(tmpDir, { recursive: true });

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(tmpDir, { recursive: true });
      cb(null, tmpDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
      cb(null, `up_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  });

  return multer({ storage, limits });
}

export function cleanupDiskFile(filePath: string | undefined | null): void {
  if (!filePath) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Best-effort cleanup
  }
}

export function cleanupDiskFiles(files: Array<{ path?: string }> | undefined): void {
  if (!files) return;
  for (const f of files) {
    cleanupDiskFile(f.path);
  }
}
