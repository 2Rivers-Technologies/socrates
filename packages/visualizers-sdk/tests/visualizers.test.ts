import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IFRAME_SANDBOX_ATTR,
  LAYERED_SVG_PLUGIN_ID,
  STEP_DIAGRAM_PLUGIN_ID,
  VisualizerHostController,
  buildSandboxedSrcdoc,
  buildVisualizerCsp,
  createLayeredSvgSrcdoc,
  createStepDiagramSrcdoc,
  generateCspNonce,
} from '../src/index.js';

// ============================================================================
// Carbon #3 Nonce-CSP Security Tests
// ============================================================================
describe('Carbon #3 nonce-CSP primitives', () => {
  it('generates 100 unique 128-bit base64 nonces', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const nonce = generateCspNonce();
      expect(nonce).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
      expect(nonce.length).toBe(24);
      expect(seen.has(nonce)).toBe(false);
      seen.add(nonce);
      const bytes = Uint8Array.from(atob(nonce), (c) => c.charCodeAt(0));
      expect(bytes.length).toBe(16); // 128 bits
    }
  });

  it('builds the exact strict CSP with no self / inline script / network origin', () => {
    const nonce = generateCspNonce();
    const csp = buildVisualizerCsp(nonce);
    expect(csp).toBe(
      `default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none';`,
    );
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("'self'");

    // `unsafe-inline` is allowed ONLY for style-src, never for script-src.
    const scriptSrc = csp.match(/script-src[^;]*/)?.[0] ?? '';
    expect(scriptSrc).not.toContain('unsafe-inline');
    expect(scriptSrc).not.toContain("'self'");
    expect(scriptSrc).toContain("'wasm-unsafe-eval'");
  });

  it('rejects invalid and injection nonce inputs immediately', () => {
    const invalid = [
      '',
      'short',
      'abc def',
      "nonce'; default-src *",
      "'self'",
      '"><script>alert(1)</script>',
      'nonce\nvalue',
      'A'.repeat(15), // too short for {16,}
      'AB=C'.repeat(6), // valid charset but '=' padding in the middle
      'nonce=value', // lowercase letters only, but '=' in middle & odd length
    ];
    for (const bad of invalid) {
      expect(() => buildVisualizerCsp(bad), `should throw for ${JSON.stringify(bad)}`).toThrow();
    }
    expect(() => buildVisualizerCsp(123 as unknown as string)).toThrow();
    expect(() => buildVisualizerCsp(undefined as unknown as string)).toThrow();
    expect(() => buildVisualizerCsp(null as unknown as string)).toThrow();
  });

  it('exposes an allow-scripts-only sandbox attribute', () => {
    expect(IFRAME_SANDBOX_ATTR).toBe('allow-scripts');
    expect(IFRAME_SANDBOX_ATTR).not.toContain('allow-same-origin');
    expect(IFRAME_SANDBOX_ATTR).not.toContain('allow-same-origin');
  });

  it('escapes </script> sequences and attaches the matching nonce to the script tag', () => {
    const nonce = generateCspNonce();
    const srcdoc = buildSandboxedSrcdoc({
      nonce,
      css: 'body { margin: 0; }',
      bodyHtml: '<div id="root"></div>',
      scriptSource: 'const evil = "</script><script>alert(1)</script>";',
    });
    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain(`<script nonce="${nonce}">`);
    expect(srcdoc).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);

    const scriptBody = srcdoc.split('<script nonce=')[1].split('</script>')[0];
    expect(scriptBody).toContain('<\\/script>');
    expect(scriptBody).not.toContain('</script>');
  });
});

// ============================================================================
// Built-in Plugin Srcdoc Tests
// ============================================================================
describe('built-in plugin srcdoc builders', () => {
  it('createLayeredSvgSrcdoc emits CSP-protected HTML with sanitizer + handlers', () => {
    const nonce = generateCspNonce();
    const srcdoc = createLayeredSvgSrcdoc(nonce, 'light');
    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);
    expect(srcdoc).toContain("connect-src 'none'");
    expect(srcdoc).not.toContain("'self'");
    expect(srcdoc).toContain(`<script nonce="${nonce}">`);

    // Label stripping + part highlighting + explode handlers.
    expect(srcdoc).toContain('viz.toggleLabels');
    expect(srcdoc).toContain('viz.highlightPart');
    expect(srcdoc).toContain('viz.explode');
    expect(srcdoc).toContain('viz.ready');
    expect(srcdoc).toContain('viz.partClick');
    expect(srcdoc).toContain('viz.partHover');

    // SVG script-stripping sanitizer logic.
    expect(srcdoc).toContain('sanitizeSvg');
    expect(srcdoc).toContain('javascript:');
  });

  it('createStepDiagramSrcdoc emits CSP-protected HTML with step/label handlers', () => {
    const nonce = generateCspNonce();
    const srcdoc = createStepDiagramSrcdoc(nonce, 'dark');
    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);
    expect(srcdoc).toContain(`<script nonce="${nonce}">`);
    expect(srcdoc).toContain('viz.setStep');
    expect(srcdoc).toContain('viz.toggleLabels');
    expect(srcdoc).toContain('viz.highlightPart');
    expect(srcdoc).toContain('viz.ready');
    expect(srcdoc).toContain('viz.partClick');
    expect(srcdoc).toContain('viz.partHover');
  });

  it('produces unique per-mount nonces across srcdoc instances', () => {
    const a = createLayeredSvgSrcdoc(generateCspNonce(), 'light');
    const b = createLayeredSvgSrcdoc(generateCspNonce(), 'light');
    expect(a).not.toBe(b);
    const nonceA = a.match(/script-src 'nonce-([^']+)'/)?.[1];
    const nonceB = b.match(/script-src 'nonce-([^']+)'/)?.[1];
    expect(nonceA).toBeDefined();
    expect(nonceB).toBeDefined();
    expect(nonceA).not.toBe(nonceB);
  });
});

// ============================================================================
// VisualizerHostController Tests
// ============================================================================
interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  onmessage: ((event: { data: unknown }) => void) | null;
}

function makeFakePort(): FakePort {
  return {
    postMessage: vi.fn(),
    close: vi.fn(),
    start: vi.fn(),
    onmessage: null,
  };
}

function makeFakeIframe() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const attrs = new Map<string, string>();
  let srcdoc = '';
  const contentWindow = { postMessage: vi.fn() };
  const iframe = {
    setAttribute(name: string, value: string): void {
      attrs.set(name, value);
    },
    getAttribute(name: string): string | null {
      return attrs.get(name) ?? null;
    },
    addEventListener(type: string, cb: (...args: unknown[]) => void): void {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: (...args: unknown[]) => void): void {
      listeners.get(type)?.delete(cb);
    },
    get srcdoc(): string {
      return srcdoc;
    },
    set srcdoc(value: string) {
      srcdoc = value;
    },
    get contentWindow(): { postMessage: ReturnType<typeof vi.fn> } {
      return contentWindow;
    },
  };
  return {
    iframe,
    attrs,
    getSrcdoc: () => srcdoc,
    contentWindow,
    dispatchLoad(): void {
      for (const cb of listeners.get('load') ?? []) cb({});
    },
  };
}

describe('VisualizerHostController', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mounts sandboxed, transfers a MessagePort, posts commands, and closes on dispose', () => {
    const port1 = makeFakePort();
    const port2 = makeFakePort();
    class FakeMessageChannel {
      port1 = port1;
      port2 = port2;
    }
    vi.stubGlobal('MessageChannel', FakeMessageChannel);

    const fake = makeFakeIframe();
    const host = new VisualizerHostController({
      iframe: fake.iframe as unknown as HTMLIFrameElement,
      plugin: LAYERED_SVG_PLUGIN_ID,
    });

    // Mount: sandbox attribute + CSP-protected srcdoc.
    expect(fake.iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(fake.getSrcdoc()).toContain('Content-Security-Policy');
    expect(fake.getSrcdoc()).toContain("script-src 'nonce-");

    // Load event: transfer port2 to the sandboxed document.
    fake.dispatchLoad();
    expect(fake.contentWindow.postMessage).toHaveBeenCalledWith({ type: 'viz.init' }, '*', [port2]);

    // viz.load transfers the ArrayBuffer zero-copy.
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    host.load({ bytes });
    expect(port1.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'viz.load', mimeType: 'image/svg+xml', bytes }),
      [bytes],
    );

    // viz.toggleLabels + viz.setStep.
    host.toggleLabels(true, ['a', 'b']);
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'viz.toggleLabels',
      visible: true,
      partIds: ['a', 'b'],
    });

    host.setStep(2);
    expect(port1.postMessage).toHaveBeenCalledWith({ type: 'viz.setStep', stepIndex: 2 });

    // Plugin -> host events are forwarded to the registered handler.
    const handler = vi.fn();
    host.onEvent(handler);
    const readyEvent = {
      type: 'viz.ready',
      capabilities: ['labels', 'parts'],
      parts: [{ id: 'x', label: 'X' }],
    };
    port1.onmessage!({ data: readyEvent });
    expect(handler).toHaveBeenCalledWith(readyEvent);

    // dispose() closes the host port and clears srcdoc.
    host.dispose();
    expect(port1.close).toHaveBeenCalled();
    expect(fake.getSrcdoc()).toBe('');
  });

  it('uses a fresh per-mount nonce for each host instance', () => {
    const a = makeFakeIframe();
    const b = makeFakeIframe();
    new VisualizerHostController({
      iframe: a.iframe as unknown as HTMLIFrameElement,
      plugin: LAYERED_SVG_PLUGIN_ID,
    });
    new VisualizerHostController({
      iframe: b.iframe as unknown as HTMLIFrameElement,
      plugin: LAYERED_SVG_PLUGIN_ID,
    });
    expect(a.getSrcdoc()).not.toBe(b.getSrcdoc());
    expect(a.getSrcdoc()).toContain("script-src 'nonce-");
    expect(b.getSrcdoc()).toContain("script-src 'nonce-");
  });

  it('uses application/json mimeType and setStep for step-diagram', () => {
    const port1 = makeFakePort();
    const port2 = makeFakePort();
    class FakeMessageChannel {
      port1 = port1;
      port2 = port2;
    }
    vi.stubGlobal('MessageChannel', FakeMessageChannel);

    const fake = makeFakeIframe();
    const host = new VisualizerHostController({
      iframe: fake.iframe as unknown as HTMLIFrameElement,
      plugin: STEP_DIAGRAM_PLUGIN_ID,
    });
    fake.dispatchLoad();

    const bytes = new TextEncoder().encode('{}').buffer;
    host.load({ bytes });
    expect(port1.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'viz.load', mimeType: 'application/json', bytes }),
      [bytes],
    );
    host.setStep(0);
    expect(port1.postMessage).toHaveBeenCalledWith({ type: 'viz.setStep', stepIndex: 0 });
  });
});
