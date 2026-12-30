import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_UDS_PATH_BYTES } from '@socrates/contracts';
import { startCoreDaemon } from '../src/daemon/server.js';
import { ensureSafeSocketDirectory } from '../src/daemon/transport.js';

const MAIN_JS_PATH = fileURLToPath(new URL('../dist/daemon/main.js', import.meta.url));

const tempPathsToClean: string[] = [];
const activeDaemons: Array<{ shutdown(): Promise<void> }> = [];
const activeChildren: ChildProcess[] = [];

function makeTempDir(prefix = 'soc-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempPathsToClean.push(dir);
  return dir;
}

function makeShortSocketPath(label: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\socrates-sec-${label}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-'));
  tempPathsToClean.push(sockDir);
  const sockPath = path.join(sockDir, `${label}.sock`);
  expect(Buffer.byteLength(sockPath, 'utf8')).toBeLessThan(MAX_UDS_PATH_BYTES);
  return sockPath;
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

function waitForReadyLine(
  child: ChildProcess,
): Promise<{ type: string; socketPath: string; pid: number }> {
  return new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';

    const cleanup = (): void => {
      child.stdout?.off('data', onStdout);
      child.stderr?.off('data', onStderr);
      child.off('exit', onExit);
    };

    const onStdout = (chunk: Buffer): void => {
      stdoutBuf += chunk.toString('utf8');
      const idx = stdoutBuf.indexOf('\n');
      if (idx !== -1) {
        cleanup();
        resolve(JSON.parse(stdoutBuf.slice(0, idx)));
      }
    };

    const onStderr = (chunk: Buffer): void => {
      stderrBuf += chunk.toString('utf8');
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      cleanup();
      reject(
        new Error(
          `Child exited before core.ready (code=${code}, signal=${signal}, stderr=${stderrBuf})`,
        ),
      );
    };

    child.stdout?.on('data', onStdout);
    child.stderr?.on('data', onStderr);
    child.once('exit', onExit);
  });
}

async function sendFramesAndWaitClose(
  socketPath: string,
  frames: unknown[],
): Promise<{ responses: Array<Record<string, unknown>>; closed: boolean }> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let buf = '';
    const responses: Array<Record<string, unknown>> = [];

    client.on('error', (err) => {
      // Peer-initiated destroy after writing error frame may surface ECONNRESET on some OSes
      if (responses.length > 0) {
        resolve({ responses, closed: true });
        return;
      }
      reject(err);
    });

    client.on('connect', () => {
      const payload = frames.map((f) => JSON.stringify(f)).join('\n') + '\n';
      client.write(payload);
    });

    client.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx = buf.indexOf('\n');
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) {
          responses.push(JSON.parse(line) as Record<string, unknown>);
        }
        idx = buf.indexOf('\n');
      }
    });

    client.on('close', () => {
      resolve({ responses, closed: true });
    });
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

describe('HIGH-06: Core daemon IPC auth handshake & Unix socket dir security', () => {
  it('rejects unauthenticated RPC calls with -32001 and closes socket immediately', async () => {
    const dataDir = makeTempDir();
    const socketPath = makeShortSocketPath('auth1');
    const token = crypto.randomBytes(32).toString('hex');

    const handle = await startCoreDaemon({ dataDir, socketPath, ipcAuthToken: token });
    activeDaemons.push(handle);

    const unauth = await sendFramesAndWaitClose(socketPath, [
      { id: 'unauth-1', method: 'engine.ping', params: {} },
    ]);

    expect(unauth.closed).toBe(true);
    expect(unauth.responses).toHaveLength(1);
    expect(unauth.responses[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 'unauth-1',
      error: {
        code: -32001,
        message: 'IPC authentication required',
      },
    });
  });

  it('rejects wrong daemon.auth token, prevents pipelined RPC execution, and closes socket', async () => {
    const dataDir = makeTempDir();
    const socketPath = makeShortSocketPath('auth2');
    const token = crypto.randomBytes(32).toString('hex');
    const wrongToken = crypto.randomBytes(32).toString('hex');

    const handle = await startCoreDaemon({ dataDir, socketPath, ipcAuthToken: token });
    activeDaemons.push(handle);

    const badAuth = await sendFramesAndWaitClose(socketPath, [
      { jsonrpc: '2.0', id: 'auth-bad', method: 'daemon.auth', params: { token: wrongToken } },
      { id: 'pipelined-ping', method: 'engine.ping', params: {} },
    ]);

    expect(badAuth.closed).toBe(true);
    expect(badAuth.responses).toHaveLength(1);
    expect(badAuth.responses[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 'auth-bad',
      error: {
        code: -32001,
        message: 'IPC authentication required',
      },
    });
  });

  it('accepts valid daemon.auth handshake and authorizes subsequent RPC calls on that socket only', async () => {
    const dataDir = makeTempDir();
    const socketPath = makeShortSocketPath('auth3');
    const token = crypto.randomBytes(32).toString('hex');

    const handle = await startCoreDaemon({ dataDir, socketPath, ipcAuthToken: token });
    activeDaemons.push(handle);

    const responses = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const client = net.createConnection(socketPath);
      const collected: Array<Record<string, unknown>> = [];
      let buf = '';

      client.on('error', reject);
      client.on('connect', () => {
        client.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'auth-1',
            method: 'daemon.auth',
            params: { token },
          }) + '\n',
        );
      });

      client.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line.length > 0) {
            const msg = JSON.parse(line) as Record<string, unknown>;
            collected.push(msg);
            if (collected.length === 1) {
              client.write(
                JSON.stringify({ id: 'ping-1', method: 'engine.ping', params: { nonce: 'ok' } }) +
                  '\n',
              );
            } else if (collected.length === 2) {
              client.end();
              resolve(collected);
            }
          }
          idx = buf.indexOf('\n');
        }
      });
    });

    expect(responses[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 'auth-1',
      result: { authenticated: true },
    });
    expect(responses[1]).toMatchObject({
      id: 'ping-1',
      ok: true,
      result: { pong: true, nonce: 'ok' },
    });

    // A second, unauthenticated connection must still be rejected
    const secondConn = await sendFramesAndWaitClose(socketPath, [
      { id: 'unauth-2', method: 'engine.health', params: {} },
    ]);
    expect(secondConn.closed).toBe(true);
    expect(secondConn.responses[0]).toMatchObject({
      error: { code: -32001 },
    });
  });

  it('reads ipcAuthToken via stdin when SOCRATES_IPC_AUTH_STDIN=1 in child daemon process', async () => {
    const dataDir = makeTempDir();
    const socketPath = makeShortSocketPath('stdin');
    const token = crypto.randomBytes(32).toString('hex');

    const child = spawn(
      process.execPath,
      [MAIN_JS_PATH, '--data-dir', dataDir, '--socket-path', socketPath, '--exit-on-stdin-eof'],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, SOCRATES_IPC_AUTH_STDIN: '1' },
      },
    );
    activeChildren.push(child);

    child.stdin!.write(`${JSON.stringify({ ipcAuthToken: token })}\n`, 'utf8');

    const ready = await waitForReadyLine(child);
    expect(ready.type).toBe('core.ready');
    expect(ready.socketPath).toBe(socketPath);

    // Unauthenticated call fails
    const unauth = await sendFramesAndWaitClose(socketPath, [
      { id: 'no-auth', method: 'engine.ping', params: {} },
    ]);
    expect(unauth.responses[0]).toMatchObject({ error: { code: -32001 } });

    // Authenticated call succeeds
    const authAndPing = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const client = net.createConnection(socketPath);
      const collected: Array<Record<string, unknown>> = [];
      let buf = '';
      client.on('error', reject);
      client.on('connect', () => {
        client.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'a1',
            method: 'daemon.auth',
            params: { token },
          }) +
            '\n' +
            JSON.stringify({ id: 'p1', method: 'engine.ping', params: { nonce: 'stdin-ok' } }) +
            '\n',
        );
      });
      client.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line.length > 0) {
            collected.push(JSON.parse(line) as Record<string, unknown>);
            if (collected.length === 2) {
              client.end();
              resolve(collected);
            }
          }
          idx = buf.indexOf('\n');
        }
      });
    });

    expect(authAndPing[0]).toMatchObject({ result: { authenticated: true } });
    expect(authAndPing[1]).toMatchObject({ ok: true, result: { pong: true, nonce: 'stdin-ok' } });

    // Closing stdin still triggers clean exit (--exit-on-stdin-eof preserved)
    child.stdin!.end();
    const exit = await waitForExit(child);
    expect(exit.code).toBe(0);
  });

  it('rejects symlinked or non-directory Unix socket directories before chmod/listen', async () => {
    if (process.platform === 'win32') {
      return;
    }

    const baseDir = makeTempDir('slink-');
    const targetDir = path.join(baseDir, 'real-dir');
    fs.mkdirSync(targetDir, { mode: 0o700 });
    const symlinkDir = path.join(baseDir, 'sym-dir');
    fs.symlinkSync(targetDir, symlinkDir);

    expect(() => ensureSafeSocketDirectory(symlinkDir)).toThrow(/symlink/i);

    const fileInsteadOfDir = path.join(baseDir, 'not-a-dir');
    fs.writeFileSync(fileInsteadOfDir, 'x', 'utf8');
    expect(() => ensureSafeSocketDirectory(fileInsteadOfDir)).toThrow(/not a directory/i);

    // Also verify startCoreDaemon rejects a socket path inside a symlinked directory
    const dataDir = makeTempDir();
    const shortParent = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-'));
    tempPathsToClean.push(shortParent);
    const realSub = path.join(shortParent, 'r');
    const symSub = path.join(shortParent, 's');
    fs.mkdirSync(realSub, { mode: 0o700 });
    fs.symlinkSync(realSub, symSub);

    const sockInsideSymlink = path.join(symSub, 'c.sock');
    expect(Buffer.byteLength(sockInsideSymlink, 'utf8')).toBeLessThan(MAX_UDS_PATH_BYTES);

    await expect(
      startCoreDaemon({ dataDir, socketPath: sockInsideSymlink }),
    ).rejects.toThrow(/symlink/i);
  });
});
