import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CoreRpcMethod, CoreRpcParams, CoreRpcResult } from '@socrates/contracts';
import { UdsClient } from './uds-client.js';

export interface CoreReadyEvent {
  type: 'core.ready';
  socketPath: string;
  pid?: number;
}

export interface CoreSupervisorOptions {
  dataDir: string;
  socketPath?: string;
  isPackaged: boolean;
  startupTimeoutMs?: number;
}

const SAFE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'XDG_RUNTIME_DIR',
  'XDG_DATA_HOME',
  'XDG_CONFIG_HOME',
  'APPDATA',
  'LOCALAPPDATA',
  'SYSTEMROOT',
  'COMSPEC',
] as const;

export function resolveCoreEntryPath(isPackaged: boolean): string {
  const override = process.env.SOCRATES_CORE_ENTRY;
  if (override && override.trim().length > 0) {
    return path.resolve(override);
  }

  const candidates: string[] = [];
  if (isPackaged && typeof process.resourcesPath === 'string') {
    candidates.push(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'node_modules',
        '@socrates',
        'core',
        'dist',
        'daemon',
        'main.js',
      ),
    );
    candidates.push(path.join(process.resourcesPath, 'core', 'dist', 'daemon', 'main.js'));
    candidates.push(path.join(process.resourcesPath, 'core', 'daemon', 'main.js'));
    candidates.push(path.join(process.resourcesPath, 'packages', 'core', 'dist', 'daemon', 'main.js'));
  }

  // Dev monorepo relative paths (from apps/desktop/out/main or apps/desktop/src/main)
  candidates.push(path.resolve(__dirname, '../../../../packages/core/dist/daemon/main.js'));
  candidates.push(path.resolve(__dirname, '../../../packages/core/dist/daemon/main.js'));
  candidates.push(path.resolve(process.cwd(), 'packages/core/dist/daemon/main.js'));
  candidates.push(path.resolve(process.cwd(), '../../packages/core/dist/daemon/main.js'));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate Core Engine entry (packages/core/dist/daemon/main.js). Checked:\n${candidates.join('\n')}`,
  );
}

export function buildCleanCoreEnv(useElectronAsNode: boolean): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === 'string' && val.length > 0) {
      cleanEnv[key] = val;
    }
  }
  if (useElectronAsNode) {
    cleanEnv.ELECTRON_RUN_AS_NODE = '1';
  }
  return cleanEnv;
}

export class CoreSupervisor {
  private readonly dataDir: string;
  private readonly requestedSocketPath?: string;
  private readonly isPackaged: boolean;
  private readonly startupTimeoutMs: number;

  private child: ChildProcessWithoutNullStreams | null = null;
  private client: UdsClient | null = null;
  private activeSocketPath: string | null = null;
  private stopping = false;

  constructor(options: CoreSupervisorOptions) {
    this.dataDir = options.dataDir;
    this.requestedSocketPath = options.socketPath;
    this.isPackaged = options.isPackaged;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 15_000;
  }

  getSocketPath(): string | null {
    return this.activeSocketPath;
  }

  getPid(): number | null {
    return this.child?.pid ?? null;
  }

  async start(): Promise<{ socketPath: string; pid: number }> {
    if (this.child && this.client && this.activeSocketPath) {
      return { socketPath: this.activeSocketPath, pid: this.child.pid ?? 0 };
    }

    this.stopping = false;
    fs.mkdirSync(this.dataDir, { recursive: true });

    const entryPath = resolveCoreEntryPath(this.isPackaged);
    const nodeExec =
      process.env.SOCRATES_CORE_NODE ?? (this.isPackaged ? process.execPath : 'node');
    const useElectronAsNode = nodeExec === process.execPath;

    const args = [entryPath, '--data-dir', this.dataDir, '--exit-on-stdin-eof'];
    if (this.requestedSocketPath) {
      args.push('--socket-path', this.requestedSocketPath);
    }

    const child = spawn(nodeExec, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildCleanCoreEnv(useElectronAsNode),
      windowsHide: true,
    });
    this.child = child;

    const stderrChunks: string[] = [];
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk.toString('utf8'));
      if (stderrChunks.length > 100) {
        stderrChunks.shift();
      }
    });

    const ready = await new Promise<CoreReadyEvent>((resolve, reject) => {
      let stdoutBuffer = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Core Engine did not emit core.ready within ${this.startupTimeoutMs}ms.\nstderr:\n${stderrChunks.join('')}`,
            ),
          );
        }
      }, this.startupTimeoutMs);

      const cleanup = (): void => {
        clearTimeout(timer);
        child.stdout.off('data', onStdout);
        child.off('error', onError);
        child.off('exit', onExit);
      };

      const onError = (err: Error): void => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(
            new Error(
              `Failed to spawn Core Engine (${nodeExec}): ${err.message}\nstderr:\n${stderrChunks.join('')}`,
            ),
          );
        }
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(
            new Error(
              `Core Engine exited prematurely before core.ready (code=${code}, signal=${signal}).\nstderr:\n${stderrChunks.join('')}`,
            ),
          );
        }
      };

      const onStdout = (chunk: Buffer): void => {
        stdoutBuffer += chunk.toString('utf8');
        let idx = stdoutBuffer.indexOf('\n');
        while (idx !== -1) {
          const line = stdoutBuffer.slice(0, idx).trim();
          stdoutBuffer = stdoutBuffer.slice(idx + 1);
          if (line.length > 0) {
            try {
              const parsed = JSON.parse(line) as Partial<CoreReadyEvent>;
              if (parsed.type === 'core.ready' && typeof parsed.socketPath === 'string') {
                if (!settled) {
                  settled = true;
                  cleanup();
                  resolve(parsed as CoreReadyEvent);
                }
                return;
              }
            } catch {
              // Ignore non-JSON log lines
            }
          }
          idx = stdoutBuffer.indexOf('\n');
        }
      };

      child.stdout.on('data', onStdout);
      child.once('error', onError);
      child.once('exit', onExit);
    });

    const client = new UdsClient({ socketPath: ready.socketPath });
    await client.connect();
    this.client = client;
    this.activeSocketPath = ready.socketPath;

    return {
      socketPath: ready.socketPath,
      pid: ready.pid ?? child.pid ?? 0,
    };
  }

  async call<M extends CoreRpcMethod>(
    method: M,
    params?: CoreRpcParams<M>,
  ): Promise<CoreRpcResult<M>> {
    if (!this.client) {
      throw new Error('Core Engine is not started.');
    }
    return this.client.call(method, params);
  }

  async injectSecrets(secrets: Record<string, string>): Promise<void> {
    if (!this.client) {
      throw new Error('Core Engine is not started.');
    }
    await this.client.call('secrets.inject', { secrets });
  }

  async stop(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;

    const child = this.child;
    const client = this.client;
    this.child = null;
    this.client = null;
    this.activeSocketPath = null;

    if (client) {
      try {
        await client.call('engine.shutdown', { reason: 'desktop_quit' }, 1500);
      } catch {
        // Best-effort shutdown
      }
      client.close();
    }

    if (!child) {
      return;
    }

    // Close stdin to trigger --exit-on-stdin-eof clean shutdown
    try {
      child.stdin.end();
    } catch {
      // Ignore
    }

    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = (): void => {
        if (!resolved) {
          resolved = true;
          clearTimeout(killTimer);
          resolve();
        }
      };

      child.once('exit', done);

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore
        }
        setTimeout(done, 500);
      }, 4000);
    });
  }
}
