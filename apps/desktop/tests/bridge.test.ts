import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it, vi } from 'vitest';
import type { CoreRpcMethod, RpcResponseEnvelope } from '@socrates/contracts';
import { CoreRendererBridge, type CoreRpcCaller } from '../src/main/bridge.js';

function sendRpc(
  clientPort: MessageChannel['port1'],
  payload: unknown,
): Promise<RpcResponseEnvelope> {
  return new Promise((resolve) => {
    clientPort.once('message', (msg: RpcResponseEnvelope) => resolve(msg));
    clientPort.postMessage(payload);
  });
}

describe('CoreRendererBridge (Carbon #4)', () => {
  it('forwards allowed methods and validates envelopes', async () => {
    const { port1, port2 } = new MessageChannel();
    const callMock = vi.fn(async (method: CoreRpcMethod) => {
      if (method === 'engine.health') {
        return {
          status: 'ok' as const,
          pid: 1234,
          protocolVersion: 1 as const,
          dbPath: '/tmp/knowledge.db',
          dataDir: '/tmp',
          appliedMigrations: ['0001_init.sql'],
          uptimeMs: 42,
          recovery: {
            resetSyncRows: 0,
            resetBuildJobs: 0,
            cleanedStagingDirs: 0,
          },
        };
      }
      return { courses: [], totalDueCards: 0 };
    });

    const caller: CoreRpcCaller = {
      call: callMock as CoreRpcCaller['call'],
    };

    const bridge = new CoreRendererBridge(port2, caller);

    const healthResp = await sendRpc(port1, {
      id: 'req-1',
      method: 'engine.health',
      params: {},
    });
    expect(healthResp.ok).toBe(true);
    if (healthResp.ok) {
      expect((healthResp.result as { status: string }).status).toBe('ok');
    }

    const coursesResp = await sendRpc(port1, {
      id: 'req-2',
      method: 'courses.list',
      params: {},
    });
    expect(coursesResp.ok).toBe(true);
    expect(callMock).toHaveBeenCalledTimes(2);

    // Invalid envelope with id returns INVALID_REQUEST
    const invalidResp = await sendRpc(port1, {
      id: 'req-bad',
      method: 123,
    });
    expect(invalidResp.ok).toBe(false);
    if (!invalidResp.ok) {
      expect(invalidResp.error.code).toBe('INVALID_REQUEST');
    }

    bridge.dispose();
    port1.close();
  });

  it('hard-rejects privileged Main-only methods with FORBIDDEN_METHOD', async () => {
    const { port1, port2 } = new MessageChannel();
    const callMock = vi.fn();
    const bridge = new CoreRendererBridge(port2, {
      call: callMock as CoreRpcCaller['call'],
    });

    for (const forbidden of ['secrets.inject', 'secrets.clear', 'engine.shutdown']) {
      const resp = await sendRpc(port1, {
        id: `forbid-${forbidden}`,
        method: forbidden,
        params: {},
      });
      expect(resp.ok).toBe(false);
      if (!resp.ok) {
        expect(resp.error.code).toBe('FORBIDDEN_METHOD');
      }
    }

    expect(callMock).not.toHaveBeenCalled();

    bridge.dispose();
    port1.close();
  });
});
