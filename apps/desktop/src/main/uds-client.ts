import crypto from 'node:crypto';
import net from 'node:net';
import {
  CORE_MAX_FRAME_BYTES,
  CoreRpcSchemas,
  RpcResponseEnvelopeSchema,
  type CoreRpcMethod,
  type CoreRpcParams,
  type CoreRpcResult,
} from '@socrates/contracts';

export class CoreRpcError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'CoreRpcError';
    this.code = code;
    this.details = details;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: NodeJS.Timeout;
}

export interface UdsClientOptions {
  socketPath: string;
  ipcAuthToken?: string;
  defaultTimeoutMs?: number;
}

export class UdsClient {
  private readonly socketPath: string;
  private readonly ipcAuthToken?: string;
  private readonly defaultTimeoutMs: number;
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private pending = new Map<string, PendingRequest>();
  private closed = false;
  private authenticated = false;

  constructor(options: UdsClientOptions) {
    this.socketPath = options.socketPath;
    this.ipcAuthToken = options.ipcAuthToken;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
  }

  async connect(): Promise<void> {
    if (this.socket && !this.closed && this.authenticated) {
      return;
    }
    this.closed = false;
    this.authenticated = !this.ipcAuthToken;
    this.buffer = Buffer.alloc(0);

    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      this.socket = socket;

      let settled = false;

      const onConnect = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const onError = (err: Error): void => {
        if (!settled) {
          settled = true;
          reject(err);
        }
        this.rejectAllPending(err);
      };

      const onClose = (): void => {
        this.closed = true;
        this.authenticated = false;
        this.rejectAllPending(new Error('Core Engine socket closed.'));
      };

      const onData = (chunk: Buffer): void => {
        this.handleChunk(chunk);
      };

      socket.once('connect', onConnect);
      socket.on('error', onError);
      socket.on('close', onClose);
      socket.on('data', onData);
    });

    if (this.ipcAuthToken) {
      try {
        await this.authenticate(this.ipcAuthToken);
        this.authenticated = true;
      } catch (err) {
        this.close();
        throw err;
      }
    }
  }

  private authenticate(token: string): Promise<void> {
    const socket = this.socket;
    if (!socket || this.closed || socket.destroyed) {
      return Promise.reject(new Error('Core Engine UDS client is not connected.'));
    }

    const id = `auth-${crypto.randomUUID()}`;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'daemon.auth',
      params: { token },
    });

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CoreRpcError('AUTH_TIMEOUT', 'Core IPC authentication timed out.'));
      }, this.defaultTimeoutMs);

      this.pending.set(id, {
        resolve: (value) => {
          if (
            value !== null &&
            typeof value === 'object' &&
            (value as { authenticated?: unknown }).authenticated === true
          ) {
            resolve();
          } else {
            reject(new CoreRpcError('AUTH_FAILED', 'Invalid IPC authentication response.'));
          }
        },
        reject,
        timer,
      });

      socket.write(`${payload}\n`, 'utf8', (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  private handleChunk(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > CORE_MAX_FRAME_BYTES) {
      const err = new Error(
        `Core Engine frame exceeded CORE_MAX_FRAME_BYTES (${CORE_MAX_FRAME_BYTES} bytes).`,
      );
      this.socket?.destroy(err);
      this.rejectAllPending(err);
      this.buffer = Buffer.alloc(0);
      return;
    }

    let newlineIndex = this.buffer.indexOf(0x0a); // '\n'
    while (newlineIndex !== -1) {
      const lineBuffer = this.buffer.subarray(0, newlineIndex);
      this.buffer = this.buffer.subarray(newlineIndex + 1);

      const line = lineBuffer.toString('utf8').trim();
      if (line.length > 0) {
        this.handleLine(line);
      }
      newlineIndex = this.buffer.indexOf(0x0a);
    }
  }

  private handleLine(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return;
    }

    const parsed = RpcResponseEnvelopeSchema.safeParse(raw);
    if (parsed.success) {
      const envelope = parsed.data;
      const req = this.pending.get(envelope.id);
      if (!req) {
        return;
      }

      clearTimeout(req.timer);
      this.pending.delete(envelope.id);

      if (envelope.ok) {
        req.resolve(envelope.result);
      } else {
        req.reject(
          new CoreRpcError(envelope.error.code, envelope.error.message, envelope.error.details),
        );
      }
      return;
    }

    // Handle JSON-RPC 2.0 responses (e.g. daemon.auth error with numeric code -32001)
    if (raw !== null && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      if (typeof obj.id === 'string') {
        const req = this.pending.get(obj.id);
        if (!req) {
          return;
        }
        clearTimeout(req.timer);
        this.pending.delete(obj.id);

        if (obj.error !== null && typeof obj.error === 'object') {
          const errObj = obj.error as { code?: unknown; message?: unknown; data?: unknown };
          req.reject(
            new CoreRpcError(
              String(errObj.code ?? 'RPC_ERROR'),
              typeof errObj.message === 'string' ? errObj.message : 'Core IPC error',
              errObj.data,
            ),
          );
          return;
        }
        if ('result' in obj) {
          req.resolve(obj.result);
        }
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
      this.pending.delete(id);
    }
  }

  async call<M extends CoreRpcMethod>(
    method: M,
    params?: CoreRpcParams<M>,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<CoreRpcResult<M>> {
    if (!this.socket || this.closed || this.socket.destroyed) {
      throw new Error('Core Engine UDS client is not connected.');
    }
    if (this.ipcAuthToken && !this.authenticated) {
      throw new CoreRpcError('UNAUTHENTICATED', 'Core Engine UDS client is not authenticated.');
    }

    const id = crypto.randomUUID();
    const payload = JSON.stringify({
      id,
      method,
      params: params ?? {},
    });

    const frameBytes = Buffer.byteLength(payload, 'utf8') + 1;
    if (frameBytes > CORE_MAX_FRAME_BYTES) {
      throw new Error(`RPC request frame exceeds CORE_MAX_FRAME_BYTES (${CORE_MAX_FRAME_BYTES}).`);
    }

    const rawResult = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CoreRpcError('RPC_TIMEOUT', `Core RPC "${method}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.socket!.write(`${payload}\n`, 'utf8', (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });

    const resultSchema = CoreRpcSchemas[method].result;
    return resultSchema.parse(rawResult) as CoreRpcResult<M>;
  }

  close(): void {
    this.closed = true;
    this.authenticated = false;
    this.rejectAllPending(new Error('Core Engine UDS client closed.'));
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
      this.socket.destroy();
    }
    this.socket = null;
  }
}
