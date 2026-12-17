export {
  MigrationChecksumError,
  applyStandardPragmas,
  ensureDataDirectories,
  runMigrations,
  type MigrationResult,
  type RunMigrationsOptions,
} from './db/migrator.js';

export { SingleWriterQueue } from './db/writer-queue.js';

export { runBootCrashRecovery } from './db/crash-recovery.js';

export {
  AVAILABLE_STARTER_SLUGS,
  CourseNotFoundError,
  getCourseOverview,
  listCoursesWithStats,
  seedStarterCourses,
} from './db/demo-seeder.js';

export { CoreAlreadyRunningError, ProcessLock } from './daemon/process-lock.js';

export {
  SecretsStore,
  type SecretsInjectResult,
  type SecretsStatusResult,
} from './daemon/secrets-store.js';

export { SettingsStore, type CoreSettings } from './daemon/settings-store.js';

export {
  CoreTransport,
  resolveDefaultSocketPath,
  validateSocketPath,
} from './daemon/transport.js';

export { CoreRpcRouter, type CoreRouterDeps } from './rpc/router.js';

export {
  startCoreDaemon,
  type CoreDaemonHandle,
  type StartCoreDaemonOptions,
} from './daemon/server.js';
