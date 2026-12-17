import fs from 'node:fs';
import path from 'node:path';
import type { RecoveryReport } from '@socrates/contracts';
import type { SingleWriterQueue } from './writer-queue.js';

export async function runBootCrashRecovery(
  writerQueue: SingleWriterQueue,
  dataDir: string,
): Promise<RecoveryReport> {
  const nowIso = new Date().toISOString();

  const dbReport = await writerQueue.writeTransaction((db) => {
    const syncRes = db
      .prepare(
        `UPDATE pending_sync_queue
         SET status = 'pending',
             locked_at = NULL,
             next_retry_at = ?
         WHERE status = 'processing'`,
      )
      .run(nowIso);

    const buildRes = db
      .prepare(
        `UPDATE course_build_jobs
         SET status = 'paused_quota',
             error_text = COALESCE(error_text, 'Interrupted by unexpected shutdown — resumable from checkpoint'),
             updated_at = ?
         WHERE status = 'running'`,
      )
      .run(nowIso);

    return {
      resetSyncRows: syncRes.changes,
      resetBuildJobs: buildRes.changes,
    };
  });

  let cleanedStagingDirs = 0;
  const coursesDir = path.join(dataDir, 'courses');
  if (fs.existsSync(coursesDir)) {
    const entries = fs.readdirSync(coursesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.staging-') && entry.isDirectory()) {
        fs.rmSync(path.join(coursesDir, entry.name), { recursive: true, force: true });
        cleanedStagingDirs += 1;
      }
    }
  }

  return {
    resetSyncRows: dbReport.resetSyncRows,
    resetBuildJobs: dbReport.resetBuildJobs,
    cleanedStagingDirs,
  };
}
