import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { BackupResult } from '@socrates/contracts';

export interface RunCloudBackupOptions {
  dataDir: string;
  targetCloudDir: string;
  maxSnapshots?: number;
}

interface WorkerSuccessMessage {
  ok: true;
  localTmpPath: string;
  bytes: number;
}

function resolveWorkerPath(): string {
  const siblingJs = fileURLToPath(new URL('./backup-worker.js', import.meta.url));
  if (fs.existsSync(siblingJs)) {
    return siblingJs;
  }
  const distJs = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../dist/backup/backup-worker.js',
  );
  if (fs.existsSync(distJs)) {
    return distJs;
  }
  throw new Error(
    `Backup worker script not found at ${siblingJs} or ${distJs}. Run npm run build:core first.`,
  );
}

function formatSnapshotTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const yyyy = date.getUTCFullYear();
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const min = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return `${yyyy}-${mm}-${dd}-${hh}${min}${ss}`;
}

function runVacuumWorker(
  workerPath: string,
  dbPath: string,
  localTmpPath: string,
): Promise<WorkerSuccessMessage> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, {
      workerData: { dbPath, localTmpPath },
    });

    let settled = false;
    worker.once('message', (msg: WorkerSuccessMessage) => {
      settled = true;
      resolve(msg);
    });
    worker.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    worker.once('exit', (code) => {
      if (!settled && code !== 0) {
        settled = true;
        reject(new Error(`Backup worker exited with code ${code}`));
      }
    });
  });
}

/**
 * Carbon #8: Runs SQLite VACUUM INTO inside a dedicated Node worker_thread
 * targeting local private/.tmp-backup.sqlite, then asynchronously copies and
 * atomically renames into targetCloudDir/snapshots/ without blocking the event loop
 * or ever placing -wal/-shm files inside the cloud folder.
 */
export async function runCloudBackup(
  options: RunCloudBackupOptions,
): Promise<BackupResult> {
  const startMs = Date.now();
  const maxSnapshots = options.maxSnapshots ?? 14;
  const privateDir = path.join(options.dataDir, 'private');
  const dbPath = path.join(privateDir, 'knowledge.db');
  const localTmpPath = path.join(privateDir, '.tmp-backup.sqlite');

  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found for backup: ${dbPath}`);
  }

  const workerPath = resolveWorkerPath();
  const workerRes = await runVacuumWorker(workerPath, dbPath, localTmpPath);

  const snapshotsDir = path.join(options.targetCloudDir, 'snapshots');
  await fs.promises.mkdir(snapshotsDir, { recursive: true });

  const now = new Date();
  const baseStamp = formatSnapshotTimestamp(now);
  let finalFileName = `knowledge-${baseStamp}.sqlite`;
  if (fs.existsSync(path.join(snapshotsDir, finalFileName))) {
    finalFileName = `knowledge-${baseStamp}-${String(now.getUTCMilliseconds()).padStart(3, '0')}.sqlite`;
  }

  const tmpCloudPath = path.join(snapshotsDir, `.${finalFileName}.tmp`);
  const finalSnapshotPath = path.join(snapshotsDir, finalFileName);

  try {
    await fs.promises.copyFile(localTmpPath, tmpCloudPath);
    await fs.promises.rename(tmpCloudPath, finalSnapshotPath);
  } finally {
    await fs.promises.unlink(localTmpPath).catch(() => undefined);
    await fs.promises.unlink(tmpCloudPath).catch(() => undefined);
  }

  // Rolling snapshot pruning beyond maxSnapshots
  let prunedCount = 0;
  const entries = await fs.promises.readdir(snapshotsDir, { withFileTypes: true });
  const snapshotFiles = entries
    .filter((e) => e.isFile() && /^knowledge-.*\.sqlite$/.test(e.name))
    .map((e) => e.name)
    .sort();

  if (snapshotFiles.length > maxSnapshots) {
    const toDelete = snapshotFiles.slice(0, snapshotFiles.length - maxSnapshots);
    for (const oldFile of toDelete) {
      await fs.promises.unlink(path.join(snapshotsDir, oldFile));
      prunedCount += 1;
    }
  }

  // Mirror lightweight private/notes/*.md ONLY (never recordings/, -wal, -shm, secrets.*)
  let mirroredNotesCount = 0;
  const localNotesDir = path.join(privateDir, 'notes');
  if (fs.existsSync(localNotesDir)) {
    const cloudNotesDir = path.join(options.targetCloudDir, 'notes');
    await fs.promises.mkdir(cloudNotesDir, { recursive: true });
    const noteEntries = await fs.promises.readdir(localNotesDir, { withFileTypes: true });
    for (const entry of noteEntries) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        await fs.promises.copyFile(
          path.join(localNotesDir, entry.name),
          path.join(cloudNotesDir, entry.name),
        );
        mirroredNotesCount += 1;
      }
    }
  }

  return {
    snapshotPath: finalSnapshotPath,
    bytes: workerRes.bytes,
    durationMs: Date.now() - startMs,
    prunedCount,
    mirroredNotesCount,
    createdAt: now.toISOString(),
  };
}
