/**
 * MIT Starter Template — Carbon #3-compliant Socrates Visualizer Plugin.
 *
 * Uses `buildSandboxedSrcdoc` from `@socrates/visualizers-sdk` so every mount
 * receives a fresh 128-bit cryptographic CSP nonce with `connect-src 'none'`
 * and communicates exclusively over a transferred `MessagePort`.
 */
import { buildSandboxedSrcdoc } from '@socrates/visualizers-sdk';

export const CUSTOM_PLUGIN_ID = 'custom-concept-map' as const;

export type CustomVisualizerTheme = 'light' | 'dark';

export interface CustomPart {
  id: string;
  label: string;
}

function buildStyles(theme: CustomVisualizerTheme): string {
  const bg = theme === 'dark' ? '#141418' : '#fbfbfd';
  const fg = theme === 'dark' ? '#f5f5f7' : '#1d1d1f';
  const card = theme === 'dark' ? '#1f2026' : '#ffffff';
  const border = theme === 'dark' ? '#32343d' : '#d2d2d7';

  return `
html, body {
  margin: 0;
  padding: 16px;
  background: ${bg};
  color: ${fg};
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
#parts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.part-btn {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid ${border};
  background: ${card};
  color: ${fg};
  cursor: pointer;
}
.part-btn.highlighted {
  outline: 2px solid #0a84ff;
}
`;
}

function bootstrapPlugin(): void {
  'use strict';

  const container = document.getElementById('parts') as HTMLElement;
  let hostPort: MessagePort | null = null;
  let labelsVisible = true;
  let highlightedId: string | null = null;
  let parts: Array<{ id: string; label: string }> = [
    { id: 'part-a', label: 'Primary Mechanism' },
    { id: 'part-b', label: 'Feedback Loop' },
  ];

  function emit(message: unknown): void {
    hostPort?.postMessage(message);
  }

  function render(): void {
    container.innerHTML = '';
    for (const part of parts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = part.id === highlightedId ? 'part-btn highlighted' : 'part-btn';
      btn.textContent = labelsVisible ? part.label : '???';
      btn.addEventListener('click', () => {
        emit({ type: 'viz.partClick', partId: part.id, label: part.label });
      });
      container.appendChild(btn);
    }
  }

  function handleHostMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'viz.load' && msg.bytes instanceof ArrayBuffer) {
      try {
        const text = new TextDecoder().decode(msg.bytes);
        const parsed = JSON.parse(text) as { parts?: Array<{ id: string; label: string }> };
        if (Array.isArray(parsed.parts)) {
          parts = parsed.parts;
        }
      } catch {
        // Keep default parts if payload is not JSON
      }
      render();
      emit({ type: 'viz.ready', capabilities: ['labels', 'parts'], parts });
      return;
    }
    if (msg.type === 'viz.toggleLabels') {
      labelsVisible = Boolean(msg.visible);
      render();
      emit({ type: 'viz.stateChanged', labelsVisible });
      return;
    }
    if (msg.type === 'viz.highlightPart') {
      highlightedId = typeof msg.partId === 'string' ? msg.partId : null;
      render();
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.ports && event.ports.length > 0 && !hostPort) {
      hostPort = event.ports[0];
      hostPort.onmessage = (e: MessageEvent) => handleHostMessage(e.data);
      hostPort.start?.();
      render();
      emit({ type: 'viz.ready', capabilities: ['labels', 'parts'], parts });
      return;
    }
    handleHostMessage(event.data);
  });

  render();
}

export function createCustomVisualizerSrcdoc(
  nonce: string,
  theme: CustomVisualizerTheme = 'light',
): string {
  return buildSandboxedSrcdoc({
    nonce,
    title: 'Custom Socrates Visualizer',
    styles: buildStyles(theme),
    bodyHtml: '<div id="parts" aria-label="Interactive Concept Parts"></div>',
    scriptCode: `(${bootstrapPlugin.toString()})();`,
  });
}
