import { randomUUID } from 'node:crypto';
import type { RecoveryReport } from '@socrates/contracts';
import {
  ProviderRouter,
  SpendBudgetGate,
  SttManager,
} from '@socrates/providers';
import { runBootCrashRecovery } from '../db/crash-recovery.js';
import { ensureDataDirectories, runMigrations } from '../db/migrator.js';
import { SingleWriterQueue } from '../db/writer-queue.js';
import { LocalMcpServer } from '../mcp/mcp-server.js';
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
  ipcAuthToken?: string;
  onShutdown?: (reason?: string) => void;
}

export type CoreDaemonOptions = StartCoreDaemonOptions;

export interface CoreDaemonHandle {
  socketPath: string;
  dbPath: string;
  appliedMigrations: string[];
  recovery: RecoveryReport;
  shutdown(): Promise<void>;
}

function getCurrentMonthPrefix(): string {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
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
  let mcpServer: LocalMcpServer | null = null;
  let router: CoreRpcRouter | null = null;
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
      if (
        router &&
        typeof (router as unknown as { close?: () => Promise<void> | void }).close === 'function'
      ) {
        try {
          await (router as unknown as { close: () => Promise<void> | void }).close();
        } catch {
          // ignore
        }
      }
      if (mcpServer && mcpServer.isRunning) {
        try {
          await mcpServer.stop();
        } catch {
          // ignore
        }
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
    const initialSettings = settingsStore.read();

    const initialSpentMtdUsd = writerQueue.read((db) => {
      const monthLike = `${getCurrentMonthPrefix()}%`;
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(estimated_usd), 0.0) AS total
           FROM spend_ledger
           WHERE ts LIKE ?`,
        )
        .get(monthLike) as { total: number };
      return row.total;
    });

    const activeWriterQueue = writerQueue;
    const budgetGate = new SpendBudgetGate({
      monthlyCapUsd: initialSettings.monthlyBudgetCapUsd,
      initialSpentMtdUsd,
      onRecordSpend: (event) => {
        const key = event.idempotencyKey ?? event.reservationId;
        const isLive = key.startsWith('live:');
        const roleSlot = isLive ? 'live_voice' : 'router';
        const providerId = isLive ? 'gemini' : 'routed';
        const modelId = isLive ? 'gemini-live-duplex-1' : 'routed';
        void activeWriterQueue.writeTransaction((db) => {
          db.prepare(
            `INSERT OR IGNORE INTO spend_ledger (
               id, idempotency_key, ts, role_slot, provider_id, model_id,
               input_tokens, output_tokens, audio_seconds, images_count, estimated_usd
             ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?)`,
          ).run(
            randomUUID(),
            key,
            event.recordedAt,
            roleSlot,
            providerId,
            modelId,
            isLive ? 15 : 0,
            event.actualUsd,
          );
        });
      },
    });

    const providerRouter = new ProviderRouter({
      budgetGate,
      getApiKey: (providerId) => secretsStore.getSecret(providerId),
      offlineMode: initialSettings.offlineMode,
      vertexProjectId: initialSettings.vertexProjectId,
      vertexLocation: initialSettings.vertexLocation,
      localLlmConfig:
        initialSettings.localLlmBaseUrl && initialSettings.localLlmModel
          ? {
              baseUrl: initialSettings.localLlmBaseUrl,
              modelId: initialSettings.localLlmModel,
            }
          : null,
    });

    const sttManager = new SttManager({ dataDir: options.dataDir });
    mcpServer = new LocalMcpServer({ writerQueue: activeWriterQueue, port: 0 });
    if (initialSettings.mcpEnabled) {
      await mcpServer.start();
    }

    router = new CoreRpcRouter({
      dataDir: options.dataDir,
      dbPath: migrationResult.dbPath,
      appliedMigrations: migrationResult.allVersions,
      recovery,
      startedAtMs: Date.now(),
      writerQueue: activeWriterQueue,
      secretsStore,
      settingsStore,
      budgetGate,
      providerRouter,
      sttManager,
      mcpServer,
      onShutdownRequested: (reason?: string) => {
        setImmediate(() => {
          void shutdown().then(() => {
            options.onShutdown?.(reason);
          });
        });
      },
    });

    transport = new CoreTransport(socketPath, router, {
      ipcAuthToken: options.ipcAuthToken,
    });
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
