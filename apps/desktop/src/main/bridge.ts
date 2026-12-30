import path from 'node:path';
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

export interface CoreRendererBridgeOptions {
  approvedHostDirs?: Set<string>;
}

/**
 * Defense-in-depth Main-side denylist (alongside @socrates/contracts):
 * Shell execution and shell opt-in must ALWAYS go through native Main OS dialogs.
 */
const BRIDGE_HARD_DENIED_METHODS: ReadonlySet<string> = new Set([
  'shell.setOptIn',
  'shell.execCommand',
]);

const HOST_PATH_PARAM_BY_METHOD: Readonly<Record<string, string[]>> = {
  'courses.importFolder': ['sourceDir'],
  'courses.exportFolder': ['targetDir'],
  'registry.lintCourseDir': ['courseDir'],
  'backup.runNow': ['targetDir', 'targetCloudDir'],
};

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
  private readonly approvedHostDirs: Set<string>;
  private disposed = false;
  private readonly messageHandler: (eventOrData: unknown) => void;

  constructor(
    port: MessagePortLike,
    caller: CoreRpcCaller,
    options: CoreRendererBridgeOptions = {},
  ) {
    this.port = port;
    this.caller = caller;
    this.approvedHostDirs = options.approvedHostDirs ?? new Set<string>();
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

  approveHostPath(dir: string): string {
    const resolved = path.resolve(dir);
    this.approvedHostDirs.add(resolved);
    return resolved;
  }

  isHostPathApproved(dir: string): boolean {
    return this.approvedHostDirs.has(path.resolve(dir));
  }

  private checkHostPathApproval(method: string, params: Record<string, unknown>): string | null {
    const pathKeys = HOST_PATH_PARAM_BY_METHOD[method];
    if (!pathKeys) {
      return null;
    }
    for (const key of pathKeys) {
      const value = params[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        const resolved = path.resolve(value.trim());
        if (!this.approvedHostDirs.has(resolved)) {
          return `Host path "${resolved}" for method "${method}" was not approved by Main.`;
        }
      }
    }
    return null;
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

    // Carbon #4 + CRIT-01 + MED-07: Hard-reject privileged Main-only methods or non-whitelisted methods
    if (
      BRIDGE_HARD_DENIED_METHODS.has(method) ||
      PRIVILEGED_MAIN_ONLY_METHODS.has(method) ||
      !RENDERER_ALLOWED_METHODS.has(method)
    ) {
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

    const pathViolation = this.checkHostPathApproval(method, params ?? {});
    if (pathViolation) {
      this.postResponse({
        id,
        ok: false,
        error: {
          code: 'FORBIDDEN_PATH',
          message: pathViolation,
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
