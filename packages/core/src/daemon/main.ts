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

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dataDir) {
    writeStderrError('INVALID_ARGS', 'Missing required --data-dir argument');
    process.exit(1);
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

  if (args.exitOnStdinEof) {
    process.stdin.resume();
    process.stdin.on('end', () => triggerShutdown(0));
    process.stdin.on('close', () => triggerShutdown(0));
  }

  try {
    handleRef = await startCoreDaemon({
      dataDir: args.dataDir,
      socketPath: args.socketPath,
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
