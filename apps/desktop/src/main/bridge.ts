import {
  CoreRpcSchemas,
  PRIVILEGED_MAIN_ONLY_METHODS,
  RENDERER_ALLOWED_METHODS,
  RpcRequestEnvelopeSchema,
  type CoreRpcMethod,
  type CoreRpcParams,
  type CoreRpcResult,
  type RpcResponseEnvelope,
} from '@socrates/contracts';
import { CoreRpcError } from './uds-client.js';

export interface CoreRpcCaller {
  call<M extends CoreRpcMethod>(
    method: M,
    params?: CoreRpcParams<M>,
  ): Promise<CoreRpcResult<M>>;
}

export interface MessagePortLike {
  postMessage(message: unknown): void;
  start?(): void;
  close(): void;
  on?(event: 'message', listener: (eventOrData: unknown) => void): unknown;
  off?(event: 'message', listener: (eventOrData: unknown) => void): unknown;
  addEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
}

function unwrapPortMessage(eventOrData: unknown): unknown {
  if (
    eventOrData !== null &&
    typeof eventOrData === 'object' &&
    'data' in eventOrData &&
    !('method' in eventOrData && 'id' in eventOrData)
  ) {
    return (eventOrData as { data: unknown }).data;
  }
  return eventOrData;
}

export class CoreRendererBridge {
  private readonly port: MessagePortLike;
  private readonly caller: CoreRpcCaller;
  private disposed = false;
  private readonly messageHandler: (eventOrData: unknown) => void;

  constructor(port: MessagePortLike, caller: CoreRpcCaller) {
    this.port = port;
    this.caller = caller;
    this.messageHandler = (eventOrData: unknown) => {
      void this.handleMessage(unwrapPortMessage(eventOrData));
    };

    if (typeof this.port.on === 'function') {
      this.port.on('message', this.messageHandler);
    } else if (typeof this.port.addEventListener === 'function') {
      this.port.addEventListener(
        'message',
        this.messageHandler as (event: { data: unknown }) => void,
      );
    }
    this.port.start?.();
  }

  private postResponse(response: RpcResponseEnvelope): void {
    if (this.disposed) {
      return;
    }
    try {
      this.port.postMessage(response);
    } catch {
      // Port may already be closed during window teardown
    }
  }

  private async handleMessage(rawPayload: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }

    const parsed = RpcRequestEnvelopeSchema.safeParse(rawPayload);
    if (!parsed.success) {
      if (
        rawPayload !== null &&
        typeof rawPayload === 'object' &&
        'id' in rawPayload &&
        typeof (rawPayload as { id?: unknown }).id === 'string' &&
        (rawPayload as { id: string }).id.length > 0
      ) {
        this.postResponse({
          id: (rawPayload as { id: string }).id,
          ok: false,
          error: {
            code: 'INVALID_REQUEST',
            message: 'Invalid RPC request envelope.',
            details: parsed.error.issues,
          },
        });
      }
      return;
    }

    const { id, method, params } = parsed.data;

    // Carbon #4: Hard-reject privileged Main-only methods or non-whitelisted methods
    if (PRIVILEGED_MAIN_ONLY_METHODS.has(method) || !RENDERER_ALLOWED_METHODS.has(method)) {
      this.postResponse({
        id,
        ok: false,
        error: {
          code: 'FORBIDDEN_METHOD',
          message: `Method "${method}" is forbidden from the renderer.`,
        },
      });
      return;
    }

    const typedMethod = method as CoreRpcMethod;
    const schema = CoreRpcSchemas[typedMethod];
    const paramValidation = schema.params.safeParse(params ?? {});
    if (!paramValidation.success) {
      this.postResponse({
        id,
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Invalid parameters for method "${method}".`,
          details: paramValidation.error.issues,
        },
      });
      return;
    }

    try {
      const result = await this.caller.call(
        typedMethod,
        paramValidation.data as CoreRpcParams<typeof typedMethod>,
      );
      this.postResponse({
        id,
        ok: true,
        result,
      });
    } catch (err) {
      if (err instanceof CoreRpcError) {
        this.postResponse({
          id,
          ok: false,
          error: {
            code: err.code,
            message: err.message,
            details: err.details,
          },
        });
      } else {
        this.postResponse({
          id,
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (typeof this.port.off === 'function') {
      this.port.off('message', this.messageHandler);
    } else if (typeof this.port.removeEventListener === 'function') {
      this.port.removeEventListener(
        'message',
        this.messageHandler as (event: { data: unknown }) => void,
      );
    }

    try {
      this.port.close();
    } catch {
      // Ignore already-closed port
    }
  }
}
