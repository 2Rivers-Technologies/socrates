import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { CORE_PROTOCOL_VERSION, MAX_UDS_PATH_BYTES } from '@socrates/contracts';
import {
  MigrationChecksumError,
  SingleWriterQueue,
  resolveDefaultSocketPath,
  runMigrations,
  startCoreDaemon,
} from '../src/index.js';

const MAIN_JS_PATH = fileURLToPath(new URL('../dist/daemon/main.js', import.meta.url));
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

const tempPathsToClean: string[] = [];
const activeDaemons: Array<{ shutdown(): Promise<void> }> = [];
const activeChildren: ChildProcess[] = [];

function makeTempDir(prefix = 'soc-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempPathsToClean.push(dir);
  return dir;
}

function makeShortSocketPath(label: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\socrates-${label}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 's-'));
  tempPathsToClean.push(sockDir);
  const sockPath = path.join(sockDir, `${label}.sock`);
  expect(Buffer.byteLength(sockPath, 'utf8')).toBeLessThan(MAX_UDS_PATH_BYTES);
  return sockPath;
}

async function rpcCall<T = unknown>(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ id: string; ok: boolean; result?: T; error?: { code: string; message: string } }> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let buf = '';

    client.on('error', reject);
    client.on('connect', () => {
      client.write(JSON.stringify({ id, method, params }) + '\n');
    });
    client.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx !== -1) {
        const line = buf.slice(0, idx);
        client.end();
        resolve(JSON.parse(line));
      }
    });
  });
}

function waitForReadyLine(
  child: ChildProcess,
): Promise<{
  type: string;
  socketPath: string;
  pid: number;
  protocolVersion: number;
  dbPath: string;
  appliedMigrations: string[];
}> {
  return new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';

    const onStdout = (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const idx = stdoutBuf.indexOf('\n');
      if (idx !== -1) {
        cleanup();
        resolve(JSON.parse(stdoutBuf.slice(0, idx)));
      }
    };
    const onStderr = (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(
        new Error(
          `Child exited before core.ready (code=${code}, signal=${signal}, stderr=${stderrBuf})`,
        ),
      );
    };
    const cleanup = () => {
      child.stdout?.off('data', onStdout);
      child.stderr?.off('data', onStderr);
      child.off('exit', onExit);
    };

    child.stdout?.on('data', onStdout);
    child.stderr?.on('data', onStderr);
    child.once('exit', onExit);
  });
}

function waitForExit(
  child: ChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const handle = activeDaemons.pop()!;
    await handle.shutdown().catch(() => undefined);
  }
  while (activeChildren.length > 0) {
    const child = activeChildren.pop()!;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child).catch(() => undefined);
    }
  }
  while (tempPathsToClean.length > 0) {
    const p = tempPathsToClean.pop()!;
    fs.rmSync(p, { recursive: true, force: true });
  }
});

describe('@socrates/core daemon & SQLite single-writer kernel', () => {
  it('runs migrations with WAL/FK/busy_timeout pragmas, is idempotent, and detects checksum drift', () => {
    const dataDir = makeTempDir();
    const first = runMigrations({ dataDir });

    expect(first.applied).toEqual([
      '0001_init.sql',
      '0002_pedagogy_udr.sql',
      '0003_wave2.sql',
      '0004_security_grounding.sql',
    ]);
    expect(first.alreadyApplied).toEqual([]);
    expect(first.allVersions).toEqual([
      '0001_init.sql',
      '0002_pedagogy_udr.sql',
      '0003_wave2.sql',
      '0004_security_grounding.sql',
    ]);

    const db = new Database(first.dbPath);
    try {
      db.pragma('foreign_keys = ON');
      db.pragma('busy_timeout = 5000');
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    } finally {
      db.close();
    }

    // Idempotent second run
    const second = runMigrations({ dataDir });
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toEqual([
      '0001_init.sql',
      '0002_pedagogy_udr.sql',
      '0003_wave2.sql',
      '0004_security_grounding.sql',
    ]);

    // Checksum drift detection
    const customMigrations = makeTempDir('soc-mig-');
    const originalSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_init.sql'), 'utf8');
    fs.writeFileSync(
      path.join(customMigrations, '0001_init.sql'),
      originalSql + '\n-- tampered\n',
      'utf8',
    );

    expect(() =>
      runMigrations({ dataDir, migrationsDir: customMigrations }),
    ).toThrow(MigrationChecksumError);
  });

  it('serializes concurrent SingleWriterQueue writes and forbids async transactions (Carbon #8)', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = runMigrations({ dataDir });
    const queue = new SingleWriterQueue(dbPath);

    try {
      const writes = Array.from({ length: 15 }, (_, i) =>
        queue.writeTransaction((db) => {
          const nowIso = new Date().toISOString();
          db.prepare(
            `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
             VALUES (?, ?, ?, 'test', '1.0.0', ?, ?, ?)`,
          ).run(randomUUID(), `course-${i}`, `Course ${i}`, `/tmp/c-${i}`, nowIso, nowIso);
          return i;
        }),
      );

      const results = await Promise.all(writes);
      expect(results).toEqual(Array.from({ length: 15 }, (_, i) => i));

      const count = queue.read(
        (db) => (db.prepare('SELECT COUNT(*) AS cnt FROM courses').get() as { cnt: number }).cnt,
      );
      expect(count).toBe(15);

      // Carbon #8: passing an async callback must reject and roll back its SQL writes
      await expect(
        queue.writeTransaction(async (db) => {
          const nowIso = new Date().toISOString();
          db.prepare(
            `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
             VALUES (?, 'async-should-rollback', 'Async Bad', 'test', '1.0.0', '/tmp/bad', ?, ?)`,
          ).run(randomUUID(), nowIso, nowIso);
          await Promise.resolve();
        }),
      ).rejects.toThrow(/ASYNC_TRANSACTION_FORBIDDEN/);

      const badRow = queue.read((db) =>
        db.prepare("SELECT id FROM courses WHERE slug = 'async-should-rollback'").get(),
      );
      expect(badRow).toBeUndefined();
    } finally {
      await queue.close();
    }
  });

  it('recovers stuck sync rows, running build jobs, and orphan .staging-* dirs on boot (Carbon #9)', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = runMigrations({ dataDir });

    const seedDb = new Database(dbPath);
    try {
      const nowIso = new Date().toISOString();
      seedDb
        .prepare(
          `INSERT INTO pending_sync_queue (id, idempotency_key, kind, payload_json, status, attempt_count, locked_at, created_at)
           VALUES ('sync-1', 'idem-1', 'voice_thinking_field', '{}', 'processing', 1, ?, ?)`,
        )
        .run(nowIso, nowIso);

      seedDb
        .prepare(
          `INSERT INTO course_build_jobs (id, course_id, stage, checkpoint_json, status, updated_at)
           VALUES ('job-1', 'course-1', 'extract_graph', '{}', 'running', ?)`,
        )
        .run(nowIso);
    } finally {
      seedDb.close();
    }

    const orphanStagingDir = path.join(dataDir, 'courses', '.staging-dead');
    fs.mkdirSync(orphanStagingDir, { recursive: true });
    fs.writeFileSync(path.join(orphanStagingDir, 'partial.json'), '{}', 'utf8');

    const socketPath = makeShortSocketPath('rec');
    const handle = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(handle);

    expect(handle.recovery).toEqual({
      resetSyncRows: 1,
      resetBuildJobs: 1,
      cleanedStagingDirs: 1,
    });
    expect(fs.existsSync(orphanStagingDir)).toBe(false);

    await handle.shutdown();
    activeDaemons.pop();

    const verifyDb = new Database(dbPath, { readonly: true });
    try {
      const syncRow = verifyDb
        .prepare("SELECT status, locked_at, next_retry_at FROM pending_sync_queue WHERE id = 'sync-1'")
        .get() as { status: string; locked_at: string | null; next_retry_at: string | null };
      expect(syncRow.status).toBe('pending');
      expect(syncRow.locked_at).toBeNull();
      expect(syncRow.next_retry_at).not.toBeNull();

      const jobRow = verifyDb
        .prepare("SELECT status, error_text FROM course_build_jobs WHERE id = 'job-1'")
        .get() as { status: string; error_text: string | null };
      expect(jobRow.status).toBe('paused_quota');
      expect(jobRow.error_text).toContain('Interrupted by unexpected shutdown');
    } finally {
      verifyDb.close();
    }
  });

  it('enforces UDS <80B path, 0700 dir / 0600 socket perms, and handles NDJSON RPC without leaking secrets', async () => {
    const defaultSock = resolveDefaultSocketPath();
    if (process.platform !== 'win32') {
      expect(Buffer.byteLength(defaultSock, 'utf8')).toBeLessThan(MAX_UDS_PATH_BYTES);
    }

    const dataDir = makeTempDir();
    const socketPath = makeShortSocketPath('rpc');
    const handle = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(handle);

    if (process.platform !== 'win32') {
      const dirMode = fs.statSync(path.dirname(socketPath)).mode & 0o777;
      const sockMode = fs.statSync(socketPath).mode & 0o777;
      expect(dirMode).toBe(0o700);
      expect(sockMode).toBe(0o600);
    }

    const health = await rpcCall<{
      status: string;
      protocolVersion: number;
      appliedMigrations: string[];
    }>(socketPath, 'engine.health');
    expect(health.ok).toBe(true);
    expect(health.result?.status).toBe('ok');
    expect(health.result?.protocolVersion).toBe(CORE_PROTOCOL_VERSION);
    expect(health.result?.appliedMigrations).toContain('0001_init.sql');

    const secretToken = 'sk-super-secret-value-12345';
    const injectRes = await rpcCall<{ configuredProviders: string[]; hasAnyKey: boolean }>(
      socketPath,
      'secrets.inject',
      { secrets: { gemini: `  ${secretToken}  `, openrouter: '   ' } },
    );
    expect(injectRes.ok).toBe(true);
    expect(injectRes.result).toEqual({
      configuredProviders: ['gemini'],
      hasAnyKey: true,
    });
    expect(JSON.stringify(injectRes)).not.toContain(secretToken);

    const statusRes = await rpcCall<{
      hasAnyKey: boolean;
      configuredProviders: string[];
      mode: string;
    }>(socketPath, 'secrets.status');
    expect(statusRes.ok).toBe(true);
    expect(statusRes.result).toEqual({
      hasAnyKey: true,
      configuredProviders: ['gemini'],
      mode: 'online',
    });
    expect(JSON.stringify(statusRes)).not.toContain(secretToken);

    // Snapshot replacement: re-injecting without 'gemini' removes it from RAM immediately
    const clearedRes = await rpcCall<{ configuredProviders: string[]; hasAnyKey: boolean }>(
      socketPath,
      'secrets.inject',
      { secrets: {} },
    );
    expect(clearedRes.ok).toBe(true);
    expect(clearedRes.result).toEqual({
      configuredProviders: [],
      hasAnyKey: false,
    });
    const offlineStatusRes = await rpcCall<{
      hasAnyKey: boolean;
      configuredProviders: string[];
      mode: string;
    }>(socketPath, 'secrets.status');
    expect(offlineStatusRes.result).toEqual({
      hasAnyKey: false,
      configuredProviders: [],
      mode: 'zero_ai_offline',
    });

    const onboardRes = await rpcCall<{
      onboardingComplete: boolean;
      seededCourses: number;
      courses: Array<{ id: string; slug: string; dueCardCount: number }>;
    }>(socketPath, 'onboarding.complete', {
      starterPackSlugs: ['mir-cardiology', 'stanford-cs336'],
      offlineMode: false,
    });
    expect(onboardRes.ok).toBe(true);
    expect(onboardRes.result?.onboardingComplete).toBe(true);
    expect(onboardRes.result?.seededCourses).toBe(2);
    expect(onboardRes.result?.courses).toHaveLength(2);

    const listRes = await rpcCall<{
      courses: Array<{ id: string; slug: string; dueCardCount: number; examTarget?: { title: string } | null }>;
      totalDueCards: number;
    }>(socketPath, 'courses.list');
    expect(listRes.ok).toBe(true);
    expect(listRes.result?.totalDueCards).toBeGreaterThan(0);
    const mirCourse = listRes.result!.courses.find((c) => c.slug === 'mir-cardiology')!;
    expect(mirCourse).toBeDefined();
    expect(mirCourse.examTarget?.title).toBe('MIR 2027');

    const overviewRes = await rpcCall<{
      course: { id: string; slug: string };
      concepts: Array<{ id: string; title: string }>;
      verifiedPropositionsCount: number;
      verifiedQuestionsCount: number;
    }>(socketPath, 'courses.getOverview', { courseId: mirCourse.id });
    expect(overviewRes.ok).toBe(true);
    expect(overviewRes.result?.course.slug).toBe('mir-cardiology');
    expect(overviewRes.result?.concepts.length).toBeGreaterThanOrEqual(2);
    expect(overviewRes.result?.verifiedPropositionsCount).toBeGreaterThanOrEqual(2);
    expect(overviewRes.result?.verifiedQuestionsCount).toBeGreaterThanOrEqual(2);
  });

  it('enforces child-process single-daemon lock, stdin EOF clean exit, and SIGKILL stale-socket recovery (Carbon #10)', async () => {
    const dataDir = makeTempDir();
    const sockA = makeShortSocketPath('a');

    // 1. Daemon A boots and emits core.ready
    const childA = spawn(
      process.execPath,
      [MAIN_JS_PATH, '--data-dir', dataDir, '--socket-path', sockA, '--exit-on-stdin-eof'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    activeChildren.push(childA);

    const readyA = await waitForReadyLine(childA);
    expect(readyA.type).toBe('core.ready');
    expect(readyA.socketPath).toBe(sockA);
    expect(readyA.protocolVersion).toBe(CORE_PROTOCOL_VERSION);
    expect(readyA.appliedMigrations).toContain('0001_init.sql');

    // 2. Daemon B against same dataDir exits with code 2 (CORE_ALREADY_RUNNING)
    const sockB = makeShortSocketPath('b');
    const childB = spawn(
      process.execPath,
      [MAIN_JS_PATH, '--data-dir', dataDir, '--socket-path', sockB],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    activeChildren.push(childB);
    const exitB = await waitForExit(childB);
    expect(exitB.code).toBe(2);

    // 3. Closing Daemon A's stdin pipe triggers clean exit code 0 and unlinks socket
    childA.stdin?.end();
    const exitA = await waitForExit(childA);
    expect(exitA.code).toBe(0);
    if (process.platform !== 'win32') {
      expect(fs.existsSync(sockA)).toBe(false);
    }

    // 4. Daemon C boots, receives SIGKILL (stale socket left behind) -> Daemon D recovers & emits core.ready
    const sockC = makeShortSocketPath('cd');
    const childC = spawn(
      process.execPath,
      [MAIN_JS_PATH, '--data-dir', dataDir, '--socket-path', sockC, '--exit-on-stdin-eof'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    activeChildren.push(childC);
    const readyC = await waitForReadyLine(childC);
    expect(readyC.type).toBe('core.ready');

    childC.kill('SIGKILL');
    const exitC = await waitForExit(childC);
    if (process.platform !== 'win32') {
      expect(exitC.signal).toBe('SIGKILL');
      expect(fs.existsSync(sockC)).toBe(true);
    }

    const childD = spawn(
      process.execPath,
      [MAIN_JS_PATH, '--data-dir', dataDir, '--socket-path', sockC, '--exit-on-stdin-eof'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    activeChildren.push(childD);
    const readyD = await waitForReadyLine(childD);
    expect(readyD.type).toBe('core.ready');
    expect(readyD.socketPath).toBe(sockC);

    const pingRes = await rpcCall<{ pong: boolean }>(sockC, 'engine.ping', { nonce: 'after-kill' });
    expect(pingRes.ok).toBe(true);
    expect(pingRes.result?.pong).toBe(true);

    childD.stdin?.end();
    const exitD = await waitForExit(childD);
    expect(exitD.code).toBe(0);
  });
});
