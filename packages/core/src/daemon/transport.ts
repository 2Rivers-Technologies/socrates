import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CORE_MAX_FRAME_BYTES, MAX_UDS_PATH_BYTES } from '@socrates/contracts';
import type { CoreRpcRouter } from '../rpc/router.js';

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

export class CoreTransport {
  readonly socketPath: string;
  readonly #router: CoreRpcRouter;
  readonly #connections = new Set<net.Socket>();
  #server: net.Server | null = null;
  #closed = false;

  constructor(socketPath: string, router: CoreRpcRouter) {
    validateSocketPath(socketPath);
    this.socketPath = socketPath;
    this.#router = router;
  }

  async start(): Promise<void> {
    if (this.#server) {
      return;
    }

    if (process.platform !== 'win32') {
      const dir = path.dirname(this.socketPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);

      // Safe to unlink stale socket ONLY after ProcessLock is held.
      if (fs.existsSync(this.socketPath)) {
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

  #handleConnection(socket: net.Socket): void {
    this.#connections.add(socket);
    socket.on('close', () => {
      this.#connections.delete(socket);
    });
    socket.on('error', () => {
      this.#connections.delete(socket);
    });

    let buffer = Buffer.alloc(0);

    const sendJson = (payload: unknown): void => {
      if (!socket.writable || socket.destroyed) {
        return;
      }
      socket.write(JSON.stringify(payload) + '\n');
    };

    const processLine = async (line: string): Promise<void> => {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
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

      const response = await this.#router.handleRawMessage(parsed);
      sendJson(response);
    };

    let processingChain = Promise.resolve();

    socket.on('data', (chunk: Buffer) => {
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
