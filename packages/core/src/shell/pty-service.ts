import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ShellExecResult, ShellPolicy } from '@socrates/contracts';

const COURSE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024; // 64 KiB

const SECRET_ENV_PATTERN =
  /(API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIALS|PRIVATE_KEY|VAULT)/i;

export class ShellServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ShellServiceError';
    this.code = code;
  }
}

export interface NativeShellServiceOptions {
  dataDir: string;
  getOptInEnabled: () => boolean;
}

export interface ExecShellCommandInput {
  courseId: string;
  command: string;
  timeoutMs?: number;
  userConfirmed: boolean;
}

function buildCleanEnvironment(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SECRET_ENV_PATTERN.test(key)) continue;
    clean[key] = value;
  }
  return clean;
}

export class NativeShellService {
  readonly #workspaceRoot: string;
  readonly #getOptInEnabled: () => boolean;

  constructor(options: NativeShellServiceOptions) {
    this.#workspaceRoot = path.resolve(options.dataDir, 'private', 'workspaces');
    this.#getOptInEnabled = options.getOptInEnabled;
  }

  get workspaceRoot(): string {
    return this.#workspaceRoot;
  }

  getPolicy(): ShellPolicy {
    return {
      optInEnabled: Boolean(this.#getOptInEnabled()),
      autoExecuteImportedCourses: false,
      workspaceRoot: this.#workspaceRoot,
      allowedCommandsPreview: ['python3', 'gcc', 'clang', 'node', 'ls', 'cat'],
    };
  }

  resolveCourseWorkspace(courseId: string): string {
    if (!COURSE_ID_REGEX.test(courseId)) {
      throw new ShellServiceError(
        'INVALID_COURSE_ID',
        `Invalid courseId "${courseId}": path traversal and special characters are forbidden`,
      );
    }
    const resolved = path.resolve(this.#workspaceRoot, courseId);
    const rootWithSep = this.#workspaceRoot.endsWith(path.sep)
      ? this.#workspaceRoot
      : `${this.#workspaceRoot}${path.sep}`;
    if (!resolved.startsWith(rootWithSep)) {
      throw new ShellServiceError(
        'INVALID_COURSE_ID',
        'Resolved workspace escapes workspaceRoot',
      );
    }
    return resolved;
  }

  resetWorkspace(courseId: string): { reset: true; cwd: string } {
    const cwd = this.resolveCourseWorkspace(courseId);
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    return { reset: true, cwd };
  }

  async execCommand(input: ExecShellCommandInput): Promise<ShellExecResult> {
    if (!this.#getOptInEnabled()) {
      throw new ShellServiceError(
        'SHELL_OPT_IN_REQUIRED',
        'Native PTY/Shell execution is disabled. Enable codeShellOptIn in settings first.',
      );
    }

    if (input.userConfirmed !== true) {
      throw new ShellServiceError(
        'USER_CONFIRMATION_REQUIRED',
        'Native shell execution requires explicit per-command user confirmation.',
      );
    }

    const command = input.command.trim();
    if (!command) {
      throw new ShellServiceError('EMPTY_COMMAND', 'Command must not be empty');
    }

    const cwd = this.resolveCourseWorkspace(input.courseId);
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });

    const requestedTimeout = input.timeoutMs ?? 10_000;
    const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(100, Math.floor(requestedTimeout)));
    const startMs = Date.now();
    const isWin = process.platform === 'win32';
    const shellBin = isWin ? 'cmd.exe' : '/bin/sh';
    const shellArgs = isWin ? ['/c', command] : ['-c', command];

    return new Promise<ShellExecResult>((resolve, reject) => {
      const child = spawn(shellBin, shellArgs, {
        cwd,
        env: buildCleanEnvironment(),
        detached: !isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let timedOut = false;
      let settled = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          if (!isWin && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore already exited
        }
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdoutBytes >= MAX_OUTPUT_BYTES) return;
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBytes >= MAX_OUTPUT_BYTES) return;
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new ShellServiceError('SHELL_EXEC_FAILED', err.message));
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          courseId: input.courseId,
          cwd,
          command,
          exitCode: typeof code === 'number' ? code : timedOut ? 137 : 1,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          durationMs: Math.max(0, Date.now() - startMs),
          timedOut,
        });
      });
    });
  }
}
