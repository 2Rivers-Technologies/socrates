import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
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
  // HIGH-01: Ignore dev/test env override in packaged builds
  if (!isPackaged) {
    const override = process.env.SOCRATES_CORE_ENTRY;
    if (override && override.trim().length > 0) {
      return path.resolve(override);
    }
  }

  const candidates: string[] = [];
  if (isPackaged && typeof process.resourcesPath === 'string') {
    // Self-contained bundled Core Engine (preferred — works under ELECTRON_RUN_AS_NODE=1 without ASAR)
    candidates.push(path.join(process.resourcesPath, 'core', 'dist', 'daemon', 'main.js'));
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
    candidates.push(path.join(process.resourcesPath, 'core', 'daemon', 'main.js'));
    candidates.push(path.join(process.resourcesPath, 'packages', 'core', 'dist', 'daemon', 'main.js'));
  }

  if (!isPackaged) {
    // Dev monorepo relative paths (from apps/desktop/out/main or apps/desktop/src/main)
    candidates.push(path.resolve(__dirname, '../../../../packages/core/dist/daemon/main.js'));
    candidates.push(path.resolve(__dirname, '../../../packages/core/dist/daemon/main.js'));
    candidates.push(path.resolve(process.cwd(), 'packages/core/dist/daemon/main.js'));
    candidates.push(path.resolve(process.cwd(), '../../packages/core/dist/daemon/main.js'));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate Core Engine entry (packages/core/dist/daemon/main.js). Checked:\n${candidates.join('\n')}`,
  );
}

export function resolveCoreNodeExec(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (isPackaged) {
    return process.execPath;
  }
  const override = env.SOCRATES_CORE_NODE;
  if (override && override.trim().length > 0) {
    return override.trim();
  }
  return 'node';
}

export function buildCleanCoreEnv(
  useElectronAsNode: boolean,
  ipcAuthStdin = false,
  nativeNodeModulesDir?: string,
): NodeJS.ProcessEnv {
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
  if (ipcAuthStdin) {
    cleanEnv.SOCRATES_IPC_AUTH_STDIN = '1';
  }
  if (nativeNodeModulesDir && nativeNodeModulesDir.length > 0) {
    cleanEnv.SOCRATES_NATIVE_NODE_MODULES = nativeNodeModulesDir;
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
  private activeIpcAuthToken: string | null = null;
  private stopping = false;

  constructor(options: CoreSupervisorOptions) {
    this.dataDir = options.dataDir;
    this.requestedSocketPath = options.isPackaged ? undefined : options.socketPath;
    this.isPackaged = options.isPackaged;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 15_000;
  }

  getSocketPath(): string | null {
    return this.activeSocketPath;
  }

  getIpcAuthToken(): string | null {
    return this.activeIpcAuthToken;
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
    const nodeExec = resolveCoreNodeExec(this.isPackaged);
    const useElectronAsNode = nodeExec === process.execPath;
    const ipcAuthToken = crypto.randomBytes(32).toString('hex');

    const args = [entryPath, '--data-dir', this.dataDir, '--exit-on-stdin-eof'];
    if (this.requestedSocketPath) {
      args.push('--socket-path', this.requestedSocketPath);
    }

    const nativeNodeModulesDir =
      this.isPackaged && typeof process.resourcesPath === 'string'
        ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules')
        : undefined;

    const child = spawn(nodeExec, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildCleanCoreEnv(useElectronAsNode, true, nativeNodeModulesDir),
      windowsHide: true,
    });
    this.child = child;
    this.activeIpcAuthToken = ipcAuthToken;

    // HIGH-06: Deliver 256-bit IPC auth token over stdin pipe only (never argv/env).
    // Keep stdin open so --exit-on-stdin-eof (Carbon #10) still triggers clean exit if Main dies.
    child.stdin.write(`${JSON.stringify({ ipcAuthToken })}\n`, 'utf8');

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

    const client = new UdsClient({ socketPath: ready.socketPath, ipcAuthToken });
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
    this.activeIpcAuthToken = null;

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
