import type { LanEngineConfig } from '@socrates/contracts';

export interface LanValidationResult {
  valid: boolean;
  reason: string;
  normalizedUrl: string | null;
}

function isTailscaleCgnatIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return -1;
    return Number(p);
  });
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1]! >= 64 && nums[1]! <= 127;
}

function isTailscaleUlaIpv6(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return bare.startsWith('fd7a:115c:a1e0:');
}

function isTailscaleMagicDns(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower.endsWith('.ts.net') && lower.length > '.ts.net'.length;
}

export function isValidTailscaleHost(hostname: string): boolean {
  return (
    isTailscaleCgnatIpv4(hostname) ||
    isTailscaleUlaIpv6(hostname) ||
    isTailscaleMagicDns(hostname)
  );
}

export function validateLanEngineConfig(
  config: LanEngineConfig,
): LanValidationResult {
  if (!config.enabled || config.mode === 'disabled') {
    return {
      valid: true,
      reason: 'LAN engine is disabled (local IPC only).',
      normalizedUrl: null,
    };
  }

  const rawUrl = config.endpointUrl?.trim() ?? '';
  if (!rawUrl) {
    return {
      valid: false,
      reason: 'Endpoint URL is required when LAN engine is enabled.',
      normalizedUrl: null,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      valid: false,
      reason: `Invalid endpoint URL: ${rawUrl}`,
      normalizedUrl: null,
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  const isAllowedProtocol =
    protocol === 'http:' ||
    protocol === 'https:' ||
    protocol === 'ws:' ||
    protocol === 'wss:';
  if (!isAllowedProtocol) {
    return {
      valid: false,
      reason: `Unsupported protocol "${protocol}". Use https://, wss://, or Tailscale.`,
      normalizedUrl: null,
    };
  }

  const normalizedUrl = parsed.toString().replace(/\/$/, '');

  if (config.mode === 'tailscale') {
    const rejectPlaintext =
      (config as { rejectPlaintext?: boolean }).rejectPlaintext !== false;
    if (rejectPlaintext && (protocol === 'http:' || protocol === 'ws:')) {
      return {
        valid: false,
        reason:
          'Plaintext http:// and ws:// are rejected in tailscale mode when rejectPlaintext is enabled. Use https:// or wss://.',
        normalizedUrl: null,
      };
    }
    if (!isValidTailscaleHost(parsed.hostname)) {
      return {
        valid: false,
        reason:
          'Plaintext or non-Tailscale LAN endpoints are rejected in tailscale mode. Host must be in 100.64.0.0/10, fd7a:115c:a1e0::/48, or *.ts.net.',
        normalizedUrl: null,
      };
    }
    return {
      valid: true,
      reason:
        protocol === 'https:' || protocol === 'wss:'
          ? 'Valid TLS-encrypted Tailscale endpoint.'
          : 'Valid Tailscale WireGuard-encrypted endpoint (rejectPlaintext explicitly disabled).',
      normalizedUrl,
    };
  }

  if (config.mode === 'mtls') {
    if (protocol === 'http:' || protocol === 'ws:') {
      return {
        valid: false,
        reason:
          'Plaintext http:// and ws:// are hard-rejected in mTLS mode. Use https:// or wss://.',
        normalizedUrl: null,
      };
    }
    if (
      !config.clientCertPath?.trim() ||
      !config.clientKeyPath?.trim() ||
      !config.caCertPath?.trim()
    ) {
      return {
        valid: false,
        reason:
          'mTLS mode requires non-empty clientCertPath, clientKeyPath, and caCertPath.',
        normalizedUrl: null,
      };
    }
    return {
      valid: true,
      reason: 'Valid mTLS endpoint with client certificate, key, and CA.',
      normalizedUrl,
    };
  }

  return {
    valid: false,
    reason: `Unsupported LAN engine mode: ${String(config.mode)}`,
    normalizedUrl: null,
  };
}
