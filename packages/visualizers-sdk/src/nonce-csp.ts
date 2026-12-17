/**
 * @socrates/visualizers-sdk — Carbon #3 Nonce-CSP primitives.
 *
 * 2D/SVG visualizers run in `srcdoc` sandboxed `<iframe>`s with a per-mount
 * 128-bit cryptographic nonce CSP. This module builds the strict CSP string,
 * validates nonces against header injection, and assembles the full HTML5
 * `srcdoc` document that hosts a plugin's sandboxed script.
 */

/**
 * The ONLY sandbox attribute a 2D/SVG visualizer iframe may carry.
 *
 * `allow-scripts` keeps the iframe on an opaque (null) origin while letting the
 * nonce-guarded inline script run. `allow-same-origin` is forbidden — it would
 * let the sandboxed document reach back into the host page's origin.
 */
export const IFRAME_SANDBOX_ATTR = 'allow-scripts' as const;

/** Strict base64 shape (no whitespace, quotes, angle brackets or semicolons). */
const CSP_NONCE_RE = /^[A-Za-z0-9+/=]{16,}$/;

/**
 * Generate a fresh per-mount 128-bit cryptographic nonce.
 *
 * Uses `globalThis.crypto.getRandomValues`, which is available identically in
 * browser/renderer contexts and in Node 22+. 16 bytes (128 bits) encoded as
 * base64 (24 characters including two `=` padding characters).
 */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Validate a nonce strictly enough to make header injection impossible.
 *
 * Throws on anything that is not canonical base64 with only `[A-Za-z0-9+/=]`
 * characters, a length that is a multiple of 4, and `=` only as trailing
 * padding (at most two characters).
 */
export function assertValidCspNonce(nonce: string): void {
  if (typeof nonce !== 'string') {
    throw new TypeError('CSP nonce must be a string');
  }
  if (!CSP_NONCE_RE.test(nonce)) {
    throw new Error(
      `CSP nonce must be strictly base64 (^[A-Za-z0-9+/=]{16,}$); received ${JSON.stringify(nonce)}`,
    );
  }
  if (nonce.length % 4 !== 0) {
    throw new Error('CSP nonce must be canonical base64 with a length that is a multiple of 4');
  }
  const firstPad = nonce.indexOf('=');
  if (firstPad !== -1) {
    const tail = nonce.slice(firstPad);
    if (tail.length > 2 || !/^=+$/.test(tail)) {
      throw new Error('CSP nonce has invalid base64 padding (only trailing "=" padding is allowed)');
    }
  }
}

/**
 * Build the exact Carbon #3 strict CSP string for a given nonce.
 *
 * - Never includes `'self'`.
 * - Never includes `'unsafe-inline'` in `script-src`.
 * - Never includes any network origin.
 */
export function buildVisualizerCsp(nonce: string): string {
  assertValidCspNonce(nonce);
  return `default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none';`;
}

/** Escape a raw HTML attribute value for safe interpolation. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escape any `</script>` sequence so the inline script cannot terminate the
 * `<script>` element early. The backslash escape is a no-op in JavaScript but
 * prevents the HTML parser from seeing the closing tag.
 */
function escapeScriptClose(source: string): string {
  return source.replace(/<\/script/gi, '<\\/script');
}

export interface BuildSandboxedSrcdocOptions {
  nonce: string;
  title?: string;
  css: string;
  bodyHtml: string;
  scriptSource: string;
}

/**
 * Emit a complete HTML5 `srcdoc` document guarded by the nonce CSP, containing
 * an inline `<style>`, the plugin's `bodyHtml`, and a nonce-attributed inline
 * `<script>` whose source has had any `</script>` sequence neutralized.
 */
export function buildSandboxedSrcdoc(options: BuildSandboxedSrcdocOptions): string {
  const csp = buildVisualizerCsp(options.nonce);
  const title = escapeHtml(options.title ?? 'Socrates Visualizer');
  const safeScript = escapeScriptClose(options.scriptSource);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${options.css}</style>
</head>
<body>
${options.bodyHtml}
<script nonce="${options.nonce}">${safeScript}</script>
</body>
</html>`;
}
