import {
  RpcResponseEnvelopeSchema,
  type CoreRpcMethod,
  type CoreRpcParams,
  type CoreRpcResult,
} from '@socrates/contracts';

export interface CoreRpcClientLike {
  call<M extends CoreRpcMethod>(
    method: M,
    params?: CoreRpcParams<M>,
  ): Promise<CoreRpcResult<M>>;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CorePortClient implements CoreRpcClientLike {
  private port: MessagePort | null = null;
  private connectPromise: Promise<MessagePort> | null = null;
  private pending = new Map<string, PendingCall>();
  private readonly defaultTimeoutMs: number;

  constructor(defaultTimeoutMs = 30_000) {
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  private async ensurePort(): Promise<MessagePort> {
    if (this.port) {
      return this.port;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise<MessagePort>((resolve, reject) => {
      if (!window.socratesDesktop) {
        reject(new Error('window.socratesDesktop is not available.'));
        return;
      }

      const timeout = setTimeout(() => {
        window.removeEventListener('message', onWindowMessage);
        this.connectPromise = null;
        reject(new Error('Timed out waiting for Core MessagePort from Electron Main.'));
      }, 10_000);

      const onWindowMessage = (event: MessageEvent): void => {
        if (event.source !== window || event.data?.type !== 'socrates:core-port') {
          return;
        }
        const transferredPort = event.ports?.[0];
        if (!transferredPort) {
          return;
        }

        clearTimeout(timeout);
        window.removeEventListener('message', onWindowMessage);

        transferredPort.addEventListener('message', (msgEvent: MessageEvent) => {
          this.handlePortMessage(msgEvent.data);
        });
        transferredPort.start();
        this.port = transferredPort;
        resolve(transferredPort);
      };

      window.addEventListener('message', onWindowMessage);
      window.socratesDesktop.requestCorePort().catch((err) => {
        clearTimeout(timeout);
        window.removeEventListener('message', onWindowMessage);
        this.connectPromise = null;
        reject(err);
      });
    });

    return this.connectPromise;
  }

  private handlePortMessage(raw: unknown): void {
    const parsed = RpcResponseEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      return;
    }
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
      const err = new Error(envelope.error.message);
      (err as Error & { code?: string }).code = envelope.error.code;
      req.reject(err);
    }
  }

  async call<M extends CoreRpcMethod>(
    method: M,
    params?: CoreRpcParams<M>,
  ): Promise<CoreRpcResult<M>> {
    const port = await this.ensurePort();
    const id = crypto.randomUUID();

    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC "${method}" timed out after ${this.defaultTimeoutMs}ms.`));
      }, this.defaultTimeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      port.postMessage({
        id,
        method,
        params: params ?? {},
      });
    });

    return result as CoreRpcResult<M>;
  }

  dispose(): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error('CorePortClient disposed.'));
      this.pending.delete(id);
    }
    if (this.port) {
      this.port.close();
      this.port = null;
    }
    this.connectPromise = null;
  }
}
