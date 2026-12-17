import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

interface BackupWorkerData {
  dbPath: string;
  localTmpPath: string;
}

const data = workerData as BackupWorkerData;

if (!data || typeof data.dbPath !== 'string' || typeof data.localTmpPath !== 'string') {
  throw new Error('Invalid workerData for backup-worker');
}

if (data.localTmpPath.includes('\0') || data.dbPath.includes('\0')) {
  throw new Error('Null byte detected in backup path');
}

if (fs.existsSync(data.localTmpPath)) {
  fs.unlinkSync(data.localTmpPath);
}

const db = new Database(data.dbPath, { readonly: false, timeout: 5000 });
try {
  db.pragma('busy_timeout = 5000');
  const escapedTmpPath = data.localTmpPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedTmpPath}'`);
} finally {
  db.close();
}

const bytes = fs.statSync(data.localTmpPath).size;
parentPort?.postMessage({
  ok: true,
  localTmpPath: data.localTmpPath,
  bytes,
});
