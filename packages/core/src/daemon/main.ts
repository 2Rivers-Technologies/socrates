#!/usr/bin/env node
import { CORE_PROTOCOL_VERSION } from '@socrates/contracts';
import { CoreAlreadyRunningError } from './process-lock.js';
import { startCoreDaemon } from './server.js';

interface CliArgs {
  dataDir: string | undefined;
  socketPath: string | undefined;
  exitOnStdinEof: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  let dataDir: string | undefined;
  let socketPath: string | undefined;
  let exitOnStdinEof = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--socket-path') {
      socketPath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--socket-path=')) {
      socketPath = arg.slice('--socket-path='.length);
    } else if (arg === '--exit-on-stdin-eof') {
      exitOnStdinEof = true;
    }
  }

  return { dataDir, socketPath, exitOnStdinEof };
}

function writeStderrError(code: string, message: string): void {
  process.stderr.write(
    JSON.stringify({
      type: 'core.error',
      code,
      message,
    }) + '\n',
  );
}

function readIpcAuthTokenFromStdin(timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onError);
    };

    const parseTokenLine = (rawLine: string): string => {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) {
        throw new Error('Empty IPC auth line received on stdin.');
      }
      if (trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed) as { ipcAuthToken?: unknown };
        if (typeof parsed.ipcAuthToken !== 'string' || parsed.ipcAuthToken.trim().length === 0) {
          throw new Error('Missing ipcAuthToken string in stdin JSON payload.');
        }
        return parsed.ipcAuthToken.trim();
      }
      return trimmed;
    };

    const finishWithLine = (line: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      try {
        resolve(parseTokenLine(line));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error(`Timed out waiting for IPC auth token on stdin after ${timeoutMs}ms.`));
      }
    }, timeoutMs);

    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx !== -1) {
        finishWithLine(buffer.slice(0, newlineIdx));
      }
    };

    const onEnd = (): void => {
      if (!settled) {
        if (buffer.trim().length > 0) {
          finishWithLine(buffer);
        } else {
          settled = true;
          cleanup();
          reject(new Error('stdin reached EOF before IPC auth token was received.'));
        }
      }
    };

    const onError = (err: Error): void => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    };

    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onError);
    process.stdin.resume();
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dataDir) {
    writeStderrError('INVALID_ARGS', 'Missing required --data-dir argument');
    process.exit(1);
  }

  let ipcAuthToken: string | undefined;
  if (process.env.SOCRATES_IPC_AUTH_STDIN === '1') {
    try {
      ipcAuthToken = await readIpcAuthTokenFromStdin();
    } catch (err) {
      writeStderrError(
        'IPC_AUTH_STDIN_FAILED',
        err instanceof Error ? err.message : 'Failed to read IPC auth token from stdin',
      );
      process.exit(1);
    }
  }

  let shuttingDown = false;
  let handleRef: Awaited<ReturnType<typeof startCoreDaemon>> | null = null;

  const triggerShutdown = (exitCode = 0): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    const activeHandle = handleRef;
    if (!activeHandle) {
      process.exit(exitCode);
    }
    void activeHandle
      .shutdown()
      .catch(() => undefined)
      .finally(() => {
        process.exit(exitCode);
      });
  };

  process.on('SIGTERM', () => triggerShutdown(0));
  process.on('SIGINT', () => triggerShutdown(0));

  if (args.exitOnStdinEof && !process.stdin.readableEnded) {
    process.stdin.resume();
    process.stdin.on('end', () => triggerShutdown(0));
    process.stdin.on('close', () => triggerShutdown(0));
  }

  try {
    handleRef = await startCoreDaemon({
      dataDir: args.dataDir,
      socketPath: args.socketPath,
      ipcAuthToken,
      onShutdown: () => {
        shuttingDown = true;
        process.exit(0);
      },
    });

    process.stdout.write(
      JSON.stringify({
        type: 'core.ready',
        socketPath: handleRef.socketPath,
        pid: process.pid,
        protocolVersion: CORE_PROTOCOL_VERSION,
        dbPath: handleRef.dbPath,
        appliedMigrations: handleRef.appliedMigrations,
      }) + '\n',
    );
  } catch (err) {
    if (
      err instanceof CoreAlreadyRunningError ||
      (err && typeof err === 'object' && (err as { code?: unknown }).code === 'CORE_ALREADY_RUNNING')
    ) {
      writeStderrError(
        'CORE_ALREADY_RUNNING',
        err instanceof Error ? err.message : 'Core daemon is already running',
      );
      process.exit(2);
    }

    writeStderrError(
      'BOOT_FAILED',
      err instanceof Error ? err.message : 'Failed to start Core daemon',
    );
    process.exit(1);
  }
}

void main();
