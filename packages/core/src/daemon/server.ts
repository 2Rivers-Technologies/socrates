import type { RecoveryReport } from '@socrates/contracts';
import { runBootCrashRecovery } from '../db/crash-recovery.js';
import { ensureDataDirectories, runMigrations } from '../db/migrator.js';
import { SingleWriterQueue } from '../db/writer-queue.js';
import { CoreRpcRouter } from '../rpc/router.js';
import { ProcessLock } from './process-lock.js';
import { SecretsStore } from './secrets-store.js';
import { SettingsStore } from './settings-store.js';
import {
  CoreTransport,
  resolveDefaultSocketPath,
  validateSocketPath,
} from './transport.js';

export interface StartCoreDaemonOptions {
  dataDir: string;
  socketPath?: string;
  migrationsDir?: string;
  onShutdown?: (reason?: string) => void;
}

export interface CoreDaemonHandle {
  socketPath: string;
  dbPath: string;
  appliedMigrations: string[];
  recovery: RecoveryReport;
  shutdown(): Promise<void>;
}

export async function startCoreDaemon(
  options: StartCoreDaemonOptions,
): Promise<CoreDaemonHandle> {
  const socketPath = options.socketPath ?? resolveDefaultSocketPath(options.dataDir);
  validateSocketPath(socketPath);
  ensureDataDirectories(options.dataDir);

  const lock = ProcessLock.acquire(options.dataDir, socketPath);
  let writerQueue: SingleWriterQueue | null = null;
  let transport: CoreTransport | null = null;
  const secretsStore = new SecretsStore();

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      try {
        secretsStore.clear();
      } catch {
        // ignore
      }
      if (transport) {
        try {
          await transport.close();
        } catch {
          // ignore
        }
      }
      if (writerQueue) {
        try {
          await writerQueue.close();
        } catch {
          // ignore
        }
      }
      lock.release();
    })();
    return shutdownPromise;
  };

  try {
    const migrationResult = runMigrations({
      dataDir: options.dataDir,
      migrationsDir: options.migrationsDir,
    });

    writerQueue = new SingleWriterQueue(migrationResult.dbPath);
    const recovery = await runBootCrashRecovery(writerQueue, options.dataDir);
    const settingsStore = new SettingsStore(options.dataDir);

    const router = new CoreRpcRouter({
      dataDir: options.dataDir,
      dbPath: migrationResult.dbPath,
      appliedMigrations: migrationResult.allVersions,
      recovery,
      startedAtMs: Date.now(),
      writerQueue,
      secretsStore,
      settingsStore,
      onShutdownRequested: (reason?: string) => {
        setImmediate(() => {
          void shutdown().then(() => {
            options.onShutdown?.(reason);
          });
        });
      },
    });

    transport = new CoreTransport(socketPath, router);
    await transport.start();

    return {
      socketPath,
      dbPath: migrationResult.dbPath,
      appliedMigrations: migrationResult.allVersions,
      recovery,
      shutdown,
    };
  } catch (err) {
    await shutdown();
    throw err;
  }
}
