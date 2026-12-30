// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreRpcMethod, ShellExecResult, ShellPolicy } from '@socrates/contracts';
import {
  INTERACTIVE_SCHEMA_PRESETS,
  type CausalSvgStatesSchemaDefinition,
} from '@socrates/visualizers-sdk';
import { CodeLabPanel } from '../src/renderer/src/components/CodeLabPanel';
import {
  InteractiveSchemaPanel,
  sanitizeSvgMarkup,
} from '../src/renderer/src/components/InteractiveSchemaPanel';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';
import { isSafeMediaSrc, MarkdownContent } from '../src/renderer/src/lib/markdown';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).socratesDesktop;
});

function makeCausalSchemaWithSvg(svgMarkup: string): CausalSvgStatesSchemaDefinition {
  return {
    mode: 'causal_svg_states',
    title: 'Security Test Causal Schema',
    slider: {
      name: 'severity',
      label: 'Severity',
      min: 0,
      max: 10,
      step: 1,
      defaultValue: 0,
    },
    states: [
      {
        id: 'state-0',
        label: 'Test State',
        thresholdMin: 0,
        thresholdMax: 10,
        severityBadge: 'normal',
        svgMarkup,
        causalChain: ['Trigger', 'Effect'],
        clinicalOrSystemNotes: 'Security verification state.',
      },
    ],
  };
}

describe('CRIT-01 — InteractiveSchemaPanel strict SVG allowlist & zero dangerouslySetInnerHTML', () => {
  it('source code contains zero dangerouslySetInnerHTML usages', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/src/components/InteractiveSchemaPanel.tsx'),
      'utf8',
    );
    expect(src).not.toContain('dangerouslySetInnerHTML');
  });

  it('neutralizes all SVG/HTML XSS and exfiltration payloads in both sanitizeSvgMarkup and rendered DOM', () => {
    const payloads = [
      {
        name: 'slash-separated onload handler',
        markup: '<svg/onload=alert(1)>',
      },
      {
        name: 'anchor with file:// href',
        markup:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="file:///etc/passwd"><rect width="10" height="10"/></a></svg>',
      },
      {
        name: 'foreignObject with HTML body onload',
        markup:
          '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body onload="alert(1)">pwn</body></foreignObject></svg>',
      },
      {
        name: 'script tag with space before closing bracket',
        markup:
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script ><rect width="10" height="10"/></svg>',
      },
      {
        name: 'SMIL set injecting javascript: href',
        markup:
          '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="href" to="javascript:alert(1)"/><rect width="10" height="10"/></svg>',
      },
      {
        name: 'external url() and xlink:href and use/image elements',
        markup:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect width="10" height="10" fill="url(https://evil.test/leak#a)" onclick="alert(1)"/><use xlink:href="https://evil.test/x.svg#id"/><image href="file:///etc/passwd"/></svg>',
      },
      {
        name: 'non-SVG HTML document',
        markup: '<html><body><script>alert(1)</script></body></html>',
      },
    ];

    for (const item of payloads) {
      const sanitized = sanitizeSvgMarkup(item.markup);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/<script/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/<foreignObject/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/<set\b/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/<a\b/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/<use\b/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/<image\b/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/\son\w+\s*=/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/javascript:/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/file:/i);
      expect(sanitized, `sanitizeSvgMarkup failed for ${item.name}`).not.toMatch(/evil\.test/i);

      const { container, unmount } = render(
        <InteractiveSchemaPanel schema={makeCausalSchemaWithSvg(item.markup)} />,
      );
      const svgSlot = container.querySelector('[data-testid="causal-svg"]')!;
      expect(svgSlot).toBeTruthy();
      expect(svgSlot.querySelector('script')).toBeNull();
      expect(svgSlot.querySelector('foreignObject')).toBeNull();
      expect(svgSlot.querySelector('a')).toBeNull();
      expect(svgSlot.querySelector('set')).toBeNull();
      expect(svgSlot.querySelector('use')).toBeNull();
      expect(svgSlot.querySelector('image')).toBeNull();
      expect(svgSlot.innerHTML).not.toMatch(/\son\w+\s*=/i);
      expect(svgSlot.innerHTML).not.toMatch(/javascript:/i);
      expect(svgSlot.innerHTML).not.toMatch(/file:/i);
      expect(svgSlot.innerHTML).not.toMatch(/evil\.test/i);
      unmount();
    }
  });

  it('preserves safe local #fragment url() references and renders the built-in VSD heart SVG cleanly', () => {
    const safeSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g1"><stop offset="0%" stop-color="#ff0000"/></linearGradient></defs><rect x="0" y="0" width="50" height="50" fill="url(#g1)"/></svg>';
    const sanitized = sanitizeSvgMarkup(safeSvg);
    expect(sanitized).toContain('url(#g1)');
    expect(sanitized).toContain('linearGradient');

    const { container } = render(
      <InteractiveSchemaPanel schema={INTERACTIVE_SCHEMA_PRESETS.congenital_heart_vsd} />,
    );
    const svgSlot = container.querySelector('[data-testid="causal-svg"]')!;
    expect(svgSlot.querySelector('svg')).toBeTruthy();
    expect(svgSlot.querySelectorAll('rect').length).toBeGreaterThan(0);
    expect(svgSlot.querySelectorAll('text').length).toBeGreaterThan(0);
  });
});

describe('MED-07 — Markdown media URL allowlist (isSafeMediaSrc & MarkdownContent)', () => {
  it('blocks file://, UNC paths, http/https, svg/html data URIs, javascript:, smb:, and path traversal', () => {
    const blockedUrls = [
      'file://attacker/share/x.png',
      'file:///etc/passwd',
      '\\\\attacker\\share\\x.png',
      'https://evil.test/track.png',
      'http://evil.test/track.png',
      '//evil.test/protocol-relative.png',
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'smb://attacker/share/x.png',
      'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      '../secret.png',
      'assets/../../etc/passwd',
      '/etc/passwd',
      'assets/evil\n.png',
      '',
      '   ',
    ];

    for (const url of blockedUrls) {
      expect(isSafeMediaSrc(url), `Expected URL to be blocked: ${JSON.stringify(url)}`).toBe(
        false,
      );
    }

    const md = [
      '![File Leak](file://attacker/share/x.png){align=center}',
      '',
      '![UNC Leak](\\\\attacker\\share\\x.png){align=center}',
      '',
      '![Remote Tracker](https://evil.test/track.png){align=center}',
      '',
      '![SVG Data XSS](data:image/svg+xml;base64,PHN2Zz4=){align=center}',
      '',
      '![Remote Video](https://evil.test/clip.mp4){align=center}',
    ].join('\n');

    const { container } = render(<MarkdownContent markdown={md} />);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container.querySelectorAll('video')).toHaveLength(0);
    expect(screen.getAllByText('[Blocked media URL]')).toHaveLength(5);
  });

  it('allows safe relative asset paths and raster base64 data:image URIs', () => {
    const allowedUrls = [
      'assets/heart-diagram.png',
      './visuals/cardiac_cycle-01.webp',
      'clip.mp4',
      'data:image/png;base64,iVBORw0KGgo=',
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
      'data:image/webp;base64,UklGRh4AAABXRUJQVlA4',
      'data:image/avif;base64,AAAAIGZ0eXBhdmlm',
    ];

    for (const url of allowedUrls) {
      expect(isSafeMediaSrc(url), `Expected URL to be allowed: ${url}`).toBe(true);
    }

    const md = [
      '![Relative Diagram](assets/heart-diagram.png){align=center}',
      '',
      '![Inline PNG](data:image/png;base64,iVBORw0KGgo=){align=center}',
      '',
      '![Local Clip](media/heart.mp4){align=center}',
    ].join('\n');

    const { container } = render(<MarkdownContent markdown={md} />);
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(2);
    expect(imgs[0].getAttribute('src')).toBe('assets/heart-diagram.png');
    expect(imgs[1].getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');

    const videos = container.querySelectorAll('video');
    expect(videos).toHaveLength(1);
    expect(videos[0].getAttribute('src')).toBe('media/heart.mp4');
    expect(screen.queryByText('[Blocked media URL]')).toBeNull();
  });
});

describe('CRIT-03 — CodeLabPanel routes Tier 2 native shell strictly through desktop main-process bridge', () => {
  const samplePayload = btoa(
    JSON.stringify({
      title: 'Shell Gate Lab',
      language: 'python',
      starterCode: 'print(1)',
    }),
  );

  it('refuses direct coreClient shell.setOptIn / shell.execCommand when socratesDesktop bridge is unavailable', async () => {
    const rpcSpy = vi.fn(async (method: CoreRpcMethod) => {
      if (method === 'shell.getPolicy') {
        return {
          optInEnabled: false,
          workspaceRoot: '/tmp/ws',
        } as ShellPolicy;
      }
      throw new Error(`Forbidden direct RPC call: ${method}`);
    });
    const coreClient: CoreRpcClientLike = {
      call: rpcSpy as unknown as CoreRpcClientLike['call'],
    };

    render(
      <CodeLabPanel
        title="Shell Gate Lab"
        payloadBase64={samplePayload}
        coreClient={coreClient}
        courseId="course-sec"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Native Shell \(Opt-In\)/i }));
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledWith('shell.getPolicy', {}));

    fireEvent.click(screen.getByRole('button', { name: /Enable Local Course Shell/i }));
    await waitFor(() => {
      expect(
        screen.getByText('Native shell execution requires desktop main-process confirmation.'),
      ).toBeTruthy();
    });
    expect(rpcSpy).not.toHaveBeenCalledWith('shell.setOptIn', expect.anything());
    expect(rpcSpy).not.toHaveBeenCalledWith('shell.execCommand', expect.anything());
  });

  it('uses window.socratesDesktop.shellSetOptIn and shellExecCommand when available', async () => {
    const shellSetOptIn = vi.fn(async () => ({
      optInEnabled: true,
      workspaceRoot: '/tmp/ws/course-sec',
    })) as unknown as (p: { enabled: boolean }) => Promise<ShellPolicy>;
    const shellExecCommand = vi.fn(async () => ({
      cwd: '/tmp/ws/course-sec',
      exitCode: 0,
      stdout: 'Python 3.12.0',
      stderr: '',
      durationMs: 12,
    })) as unknown as (p: {
      courseId: string;
      command: string;
      userConfirmed?: boolean;
    }) => Promise<ShellExecResult>;

    (window as unknown as Record<string, unknown>).socratesDesktop = {
      shellSetOptIn,
      shellExecCommand,
    };

    const rpcSpy = vi.fn(async (method: CoreRpcMethod) => {
      if (method === 'shell.getPolicy') {
        return { optInEnabled: false, workspaceRoot: '/tmp/ws' } as ShellPolicy;
      }
      throw new Error(`Unexpected direct RPC: ${method}`);
    });
    const coreClient: CoreRpcClientLike = {
      call: rpcSpy as unknown as CoreRpcClientLike['call'],
    };

    render(
      <CodeLabPanel
        title="Shell Gate Lab"
        payloadBase64={samplePayload}
        coreClient={coreClient}
        courseId="course-sec"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Native Shell \(Opt-In\)/i }));
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledWith('shell.getPolicy', {}));

    fireEvent.click(screen.getByRole('button', { name: /Enable Local Course Shell/i }));
    await waitFor(() => expect(shellSetOptIn).toHaveBeenCalledWith({ enabled: true }));

    fireEvent.click(screen.getByRole('button', { name: /Run Confirmed Command/i }));
    await waitFor(() =>
      expect(shellExecCommand).toHaveBeenCalledWith({
        courseId: 'course-sec',
        command: 'python3 --version',
        userConfirmed: true,
      }),
    );
    expect(screen.getByText('Python 3.12.0')).toBeTruthy();
    expect(rpcSpy).not.toHaveBeenCalledWith('shell.setOptIn', expect.anything());
    expect(rpcSpy).not.toHaveBeenCalledWith('shell.execCommand', expect.anything());
  });
});
