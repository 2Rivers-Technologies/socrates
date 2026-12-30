import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CORE_MAX_FRAME_BYTES, MAX_UDS_PATH_BYTES } from '@socrates/contracts';
import type { CoreRpcRouter } from '../rpc/router.js';

export interface CoreTransportOptions {
  ipcAuthToken?: string;
}

export function resolveDefaultSocketPath(dataDir?: string): string {
  if (process.platform === 'win32') {
    const seed = dataDir ?? os.homedir();
    const shortHash = createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\socrates-core-${shortHash}`;
  }

  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return path.join(os.tmpdir(), `la-${uid}`, 'c.sock');
}

export function validateSocketPath(socketPath: string): void {
  if (process.platform === 'win32') {
    return;
  }
  const byteLen = Buffer.byteLength(socketPath, 'utf8');
  if (byteLen >= MAX_UDS_PATH_BYTES) {
    throw new Error(
      `Unix domain socket path exceeds ${MAX_UDS_PATH_BYTES} bytes (${byteLen} bytes): ${socketPath}`,
    );
  }
}

/**
 * HIGH-06: Safely create/verify a Unix socket directory, rejecting symlinks,
 * non-directories, and directories not owned by the current UID before chmod 0700.
 */
export function ensureSafeSocketDirectory(dir: string): void {
  if (process.platform === 'win32') {
    return;
  }

  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  if (stat === null) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    stat = fs.lstatSync(dir);
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Security error: socket directory must not be a symlink (${dir}).`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Security error: socket directory path is not a directory (${dir}).`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(
      `Security error: socket directory ${dir} is owned by uid ${stat.uid}, expected ${process.getuid()}.`,
    );
  }

  fs.chmodSync(dir, 0o700);
}

export class CoreTransport {
  readonly socketPath: string;
  readonly #router: CoreRpcRouter;
  readonly #ipcAuthTokenBuf: Buffer | null;
  readonly #connections = new Set<net.Socket>();
  #server: net.Server | null = null;
  #closed = false;

  constructor(
    socketPath: string,
    router: CoreRpcRouter,
    options: CoreTransportOptions = {},
  ) {
    validateSocketPath(socketPath);
    this.socketPath = socketPath;
    this.#router = router;
    this.#ipcAuthTokenBuf =
      typeof options.ipcAuthToken === 'string' && options.ipcAuthToken.length > 0
        ? Buffer.from(options.ipcAuthToken, 'utf8')
        : null;
  }

  async start(): Promise<void> {
    if (this.#server) {
      return;
    }

    if (process.platform !== 'win32') {
      const dir = path.dirname(this.socketPath);
      ensureSafeSocketDirectory(dir);

      // Safe to unlink stale socket ONLY after ProcessLock is held and dir verified.
      let sockStat: fs.Stats | null = null;
      try {
        sockStat = fs.lstatSync(this.socketPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err;
        }
      }
      if (sockStat !== null) {
        if (sockStat.isSymbolicLink()) {
          throw new Error(
            `Security error: socket path must not be a symlink (${this.socketPath}).`,
          );
        }
        fs.unlinkSync(this.socketPath);
      }
    }

    const server = net.createServer((socket) => {
      this.#handleConnection(socket);
    });
    this.#server = server;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(this.socketPath, 0o600);
          } catch (chmodErr) {
            reject(chmodErr);
            return;
          }
        }
        resolve();
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.socketPath);
    });
  }

  #verifyAuthToken(candidate: unknown): boolean {
    if (!this.#ipcAuthTokenBuf || typeof candidate !== 'string') {
      return false;
    }
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (candidateBuf.length !== this.#ipcAuthTokenBuf.length) {
      return false;
    }
    return timingSafeEqual(candidateBuf, this.#ipcAuthTokenBuf);
  }

  #handleConnection(socket: net.Socket): void {
    this.#connections.add(socket);
    socket.on('close', () => {
      this.#connections.delete(socket);
    });
    socket.on('error', () => {
      this.#connections.delete(socket);
    });

    let buffer = Buffer.alloc(0);
    let authenticated = this.#ipcAuthTokenBuf === null;
    let authRejected = false;

    const sendJson = (payload: unknown): void => {
      if (!socket.writable || socket.destroyed) {
        return;
      }
      socket.write(JSON.stringify(payload) + '\n');
    };

    const rejectUnauthenticated = (id: string | number | null): void => {
      authRejected = true;
      const frame =
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          ok: false,
          error: {
            code: -32001,
            message: 'IPC authentication required',
          },
        }) + '\n';
      if (socket.writable && !socket.destroyed) {
        socket.end(frame, () => {
          if (!socket.destroyed) {
            socket.destroy();
          }
        });
      } else if (!socket.destroyed) {
        socket.destroy();
      }
    };

    const processLine = async (line: string): Promise<void> => {
      if (authRejected || socket.destroyed) {
        return;
      }
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        if (!authenticated) {
          rejectUnauthenticated(null);
          return;
        }
        sendJson({
          id: 'unknown',
          ok: false,
          error: {
            code: 'PARSE_ERROR',
            message: 'Malformed JSON frame',
          },
        });
        return;
      }

      if (!authenticated) {
        const msg =
          parsed !== null && typeof parsed === 'object'
            ? (parsed as Record<string, unknown>)
            : null;
        const frameId =
          msg && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null;
        const params =
          msg && msg.params !== null && typeof msg.params === 'object'
            ? (msg.params as Record<string, unknown>)
            : null;

        if (msg?.method === 'daemon.auth' && params && this.#verifyAuthToken(params.token)) {
          authenticated = true;
          sendJson({
            jsonrpc: '2.0',
            id: frameId,
            ok: true,
            result: { authenticated: true },
          });
          return;
        }

        rejectUnauthenticated(frameId);
        return;
      }

      const response = await this.#router.handleRawMessage(parsed);
      sendJson(response);
    };

    let processingChain = Promise.resolve();

    socket.on('data', (chunk: Buffer) => {
      if (authRejected || socket.destroyed) {
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);

      let newlineIdx = buffer.indexOf(0x0a);
      while (newlineIdx !== -1) {
        const frameBuf = buffer.subarray(0, newlineIdx);
        buffer = buffer.subarray(newlineIdx + 1);

        if (frameBuf.length > CORE_MAX_FRAME_BYTES) {
          sendJson({
            id: 'unknown',
            ok: false,
            error: {
              code: 'FRAME_TOO_LARGE',
              message: `NDJSON frame exceeds maximum ${CORE_MAX_FRAME_BYTES} bytes`,
            },
          });
          socket.destroy();
          return;
        }

        const line = frameBuf.toString('utf8');
        processingChain = processingChain.then(() => processLine(line));
        newlineIdx = buffer.indexOf(0x0a);
      }

      if (buffer.length > CORE_MAX_FRAME_BYTES) {
        sendJson({
          id: 'unknown',
          ok: false,
          error: {
            code: 'FRAME_TOO_LARGE',
            message: `NDJSON frame exceeds maximum ${CORE_MAX_FRAME_BYTES} bytes`,
          },
        });
        socket.destroy();
      }
    });
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;

    for (const conn of this.#connections) {
      conn.destroy();
    }
    this.#connections.clear();

    const server = this.#server;
    this.#server = null;

    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }

    if (process.platform !== 'win32' && fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath);
      } catch {
        // ignore unlink errors on cleanup
      }
    }
  }
}
