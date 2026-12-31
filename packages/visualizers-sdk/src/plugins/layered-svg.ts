/**
 * @socrates/visualizers-sdk — built-in `layered-svg` visualizer plugin.
 *
 * Renders a sanitized layered SVG inside the sandboxed iframe and exposes
 * `labels` / `parts` capabilities: label toggling (Presentation Defense label
 * stripping), part highlighting, explode offsets, and wheel-zoom / pan.
 */
import { buildSandboxedSrcdoc } from '../nonce-csp.js';

export const LAYERED_SVG_PLUGIN_ID = 'layered-svg' as const;

export type LayeredSvgTheme = 'light' | 'dark';

interface Palette {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  hover: string;
  pulse: string;
  grid: string;
  tooltipBg: string;
  tooltipFg: string;
}

const LIGHT_PALETTE: Palette = {
  bg: '#ffffff',
  fg: '#1c1c1e',
  muted: '#8e8e93',
  accent: '#0a84ff',
  hover: '#ff9f0a',
  pulse: '#ff375f',
  grid: 'rgba(0, 0, 0, 0.05)',
  tooltipBg: 'rgba(28, 28, 30, 0.92)',
  tooltipFg: '#ffffff',
};

const DARK_PALETTE: Palette = {
  bg: '#1c1c1e',
  fg: '#f2f2f7',
  muted: '#98989d',
  accent: '#0a84ff',
  hover: '#ffd60a',
  pulse: '#ff375f',
  grid: 'rgba(255, 255, 255, 0.06)',
  tooltipBg: 'rgba(242, 242, 247, 0.95)',
  tooltipFg: '#1c1c1e',
};

function layeredSvgCss(theme: LayeredSvgTheme): string {
  const p = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  return `
:root {
  --viz-bg: ${p.bg};
  --viz-fg: ${p.fg};
  --viz-muted: ${p.muted};
  --viz-accent: ${p.accent};
  --viz-hover: ${p.hover};
  --viz-pulse: ${p.pulse};
  --viz-grid: ${p.grid};
  --viz-tooltip-bg: ${p.tooltipBg};
  --viz-tooltip-fg: ${p.tooltipFg};
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--viz-bg);
  color: var(--viz-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
#viz-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
#viz-viewport {
  position: absolute;
  inset: 0;
  cursor: grab;
  background: var(--viz-bg);
}
#viz-viewport:active {
  cursor: grabbing;
}
#svg-container {
  width: 100%;
  height: 100%;
}
#svg-container svg {
  width: 100%;
  height: 100%;
  transform-origin: 0 0;
}
.label-hidden {
  display: none !important;
}
[data-part-id], g[id] {
  cursor: pointer;
  transition: stroke 0.15s ease, fill 0.15s ease, opacity 0.15s ease;
}
.highlighted {
  stroke: var(--highlight-color, var(--viz-hover)) !important;
  stroke-width: 2.5 !important;
  filter: drop-shadow(0 0 4px var(--highlight-color, var(--viz-hover)));
}
.pulse {
  animation: viz-pulse 1s ease-in-out infinite;
}
@keyframes viz-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
#viz-tooltip {
  position: absolute;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--viz-tooltip-bg);
  color: var(--viz-tooltip-fg);
  font-size: 12px;
  line-height: 1.3;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.12s ease;
  white-space: nowrap;
  z-index: 10;
}
#viz-tooltip.visible {
  opacity: 1;
}
`;
}

function layeredSvgBodyHtml(): string {
  return `
<div id="viz-root">
  <div id="viz-viewport">
    <div id="svg-container"></div>
  </div>
  <div id="viz-tooltip" role="tooltip"></div>
</div>
`;
}

/**
 * Self-contained sandbox bootstrap. Runs under the nonce with zero network
 * access. The function is serialized via `Function.prototype.toString` and
 * invoked inside the sandboxed `<script>` — it must not close over any
 * module-level runtime values.
 */
function layeredSvgBootstrap(): void {
  'use strict';
  const container = document.getElementById('svg-container') as HTMLElement;
  const viewport = document.getElementById('viz-viewport') as HTMLElement;
  const tooltip = document.getElementById('viz-tooltip') as HTMLElement;

  interface PartInfo {
    id: string;
    label: string;
  }

  let channel: MessagePort | null = null;
  const pendingMessages: Array<Record<string, unknown>> = [];
  let labelsVisible = true;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let hoveredPartId: string | null = null;
  let currentParts: PartInfo[] = [];

  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else {
      pendingMessages.push(message);
    }
  }

  const SVG_NS = ['http', '://www.w3.org/2000/svg'].join('');
  const ALLOWED_SVG_TAGS = new Set<string>([
    'svg',
    'g',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'defs',
    'clipPath',
    'linearGradient',
    'radialGradient',
    'stop',
    'marker',
    'title',
    'desc',
  ]);
  const ALLOWED_SVG_ATTRS = new Set<string>([
    'viewBox',
    'width',
    'height',
    'xmlns',
    'x',
    'y',
    'dx',
    'dy',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'fx',
    'fy',
    'r',
    'rx',
    'ry',
    'd',
    'points',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-miterlimit',
    'clip-path',
    'opacity',
    'transform',
    'text-anchor',
    'dominant-baseline',
    'font-size',
    'font-weight',
    'font-style',
    'font-family',
    'text-decoration',
    'letter-spacing',
    'id',
    'class',
    'offset',
    'stop-color',
    'stop-opacity',
    'gradientUnits',
    'spreadMethod',
    'markerWidth',
    'markerHeight',
    'refX',
    'refY',
    'orient',
    'marker-end',
    'marker-start',
    'marker-mid',
    'preserveAspectRatio',
    'xml:space',
    'data-part-id',
    'data-label',
    'data-explode-x',
    'data-explode-y',
    'aria-label',
    'role',
  ]);
  const SAFE_LOCAL_URL_REF_RE = /^url\(\s*#[A-Za-z0-9_-]+\s*\)$/i;

  function isSafeSvgAttr(name: string, value: string): boolean {
    if (!name || /^on/i.test(name)) return false;
    if (/^(?:xlink:)?href$/i.test(name)) return false;
    if (!ALLOWED_SVG_ATTRS.has(name)) return false;
    const trimmed = value.trim();
    if (name === 'xmlns') return trimmed === SVG_NS;
    const compact = value.replace(/[\u0000-\u0020\u007F]+/g, '').toLowerCase();
    if (
      compact.includes('javascript:') ||
      compact.includes('vbscript:') ||
      compact.includes('file:') ||
      compact.includes('data:')
    ) {
      return false;
    }
    if (/url\s*\(/i.test(value) || compact.includes('url(')) {
      return SAFE_LOCAL_URL_REF_RE.test(trimmed);
    }
    return true;
  }

  function cloneSafeSvgNode(node: Node): Node | null {
    if (node.nodeType === 3) {
      return document.createTextNode(node.textContent || '');
    }
    if (node.nodeType !== 1) return null;
    const el = node as Element;
    if (el.namespaceURI && el.namespaceURI !== SVG_NS) return null;
    const tag = el.localName;
    if (!ALLOWED_SVG_TAGS.has(tag)) return null;
    const clone = document.createElementNS(SVG_NS, tag);
    for (let i = 0; i < el.attributes.length; i += 1) {
      const attr = el.attributes[i];
      if (isSafeSvgAttr(attr.name, attr.value)) {
        clone.setAttribute(attr.name, attr.value);
      }
    }
    for (let i = 0; i < el.childNodes.length; i += 1) {
      const childClone = cloneSafeSvgNode(el.childNodes[i]);
      if (childClone) clone.appendChild(childClone);
    }
    return clone;
  }

  function sanitizeSvg(source: string): Element | null {
    if (typeof source !== 'string' || !source.trim()) return null;
    if (typeof DOMParser === 'undefined') return null;
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    if (
      doc.getElementsByTagName('parsererror').length > 0 ||
      doc.getElementsByTagNameNS('*', 'parsererror').length > 0
    ) {
      return null;
    }
    const root = doc.documentElement;
    if (!root || root.localName !== 'svg') return null;
    if (root.namespaceURI && root.namespaceURI !== SVG_NS) return null;
    return cloneSafeSvgNode(root) as Element | null;
  }

  function closestPartId(el: Element): string | null {
    let node: Element | null = el;
    while (node && node !== container) {
      const dataId = node.getAttribute ? node.getAttribute('data-part-id') : null;
      if (dataId) return dataId;
      if (node.tagName && node.tagName.toLowerCase() === 'g' && node.id && !node.closest('defs')) {
        return node.id;
      }
      node = node.parentElement;
    }
    return null;
  }

  function discoverParts(): PartInfo[] {
    const parts: PartInfo[] = [];
    const seen = new Set<string>();
    container.querySelectorAll('[data-part-id]').forEach((el) => {
      const id = el.getAttribute('data-part-id');
      if (id && !seen.has(id) && !el.closest('defs')) {
        seen.add(id);
        parts.push({ id, label: el.getAttribute('data-label') || el.getAttribute('aria-label') || id });
      }
    });
    container.querySelectorAll('g[id]').forEach((el) => {
      const id = el.getAttribute('id');
      if (id && !seen.has(id) && !el.closest('defs')) {
        seen.add(id);
        parts.push({ id, label: el.getAttribute('data-label') || el.getAttribute('aria-label') || id });
      }
    });
    return parts;
  }

  function partElements(partId: string): Element[] {
    const results: Element[] = [];
    container.querySelectorAll('[data-part-id]').forEach((el) => {
      if (el.getAttribute('data-part-id') === partId) results.push(el);
    });
    const byId = document.getElementById(partId);
    if (byId && container.contains(byId) && results.indexOf(byId) === -1) {
      results.push(byId);
    }
    return results;
  }

  function labelForPart(partId: string): string {
    for (const part of currentParts) {
      if (part.id === partId) return part.label;
    }
    return partId;
  }

  function partIdFromEvent(event: Event): string | null {
    let node = event.target as Element | null;
    while (node && node !== container) {
      const dataId = node.getAttribute ? node.getAttribute('data-part-id') : null;
      if (dataId) return dataId;
      if (node.tagName && node.tagName.toLowerCase() === 'g' && node.id && !node.closest('defs')) {
        return node.id;
      }
      node = node.parentElement;
    }
    return null;
  }

  function applyViewTransform(): void {
    const svg = container.querySelector('svg') as SVGElement | null;
    if (svg) {
      svg.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    }
  }

  function clearHighlights(): void {
    container.querySelectorAll('.highlighted, .pulse').forEach((el) => {
      el.classList.remove('highlighted');
      el.classList.remove('pulse');
      (el as SVGElement).style.removeProperty('--highlight-color');
    });
  }

  function handleLoad(message: any): void {
    let svgText: string;
    if (message.bytes instanceof ArrayBuffer) {
      svgText = new TextDecoder('utf-8').decode(message.bytes);
    } else if (typeof message.bytes === 'string') {
      svgText = message.bytes;
    } else {
      send({ type: 'viz.error', message: 'viz.load requires an ArrayBuffer or UTF-8 string payload' });
      return;
    }
    const safeSvg = sanitizeSvg(svgText);
    if (safeSvg) {
      container.replaceChildren(safeSvg);
    } else {
      const msg = document.createElement('div');
      msg.style.cssText =
        'display:flex;align-items:center;justify-content:center;height:100%;padding:16px;font-size:12px;color:#6e6e73;text-align:center;';
      msg.textContent = 'Unable to render SVG diagram (invalid or unsupported XML markup).';
      container.replaceChildren(msg);
    }
    currentParts = discoverParts();
    applyViewTransform();
    send({ type: 'viz.ready', capabilities: ['labels', 'parts'], parts: currentParts });
    send({ type: 'viz.stateChanged', labelsVisible });
  }

  function handleToggleLabels(message: any): void {
    labelsVisible = message.visible !== false;
    const scope = Array.isArray(message.partIds) ? new Set<string>(message.partIds) : null;
    container.querySelectorAll('text, [data-label]').forEach((el) => {
      const partId = closestPartId(el);
      const inScope = scope === null || (partId !== null && scope.has(partId));
      if (!inScope) return;
      if (labelsVisible) el.classList.remove('label-hidden');
      else el.classList.add('label-hidden');
    });
    send({ type: 'viz.stateChanged', labelsVisible });
  }

  function handleHighlightPart(message: any): void {
    clearHighlights();
    const color = typeof message.color === 'string' ? message.color : 'var(--viz-hover)';
    partElements(message.partId).forEach((el) => {
      el.classList.add('highlighted');
      (el as SVGElement).style.setProperty('--highlight-color', color);
      if (message.pulse) el.classList.add('pulse');
    });
  }

  function handleExplode(message: any): void {
    const factor = typeof message.factor === 'number' ? message.factor : 0;
    container.querySelectorAll('[data-explode-x], [data-explode-y]').forEach((el) => {
      const dx = parseFloat(el.getAttribute('data-explode-x') || '0') * factor;
      const dy = parseFloat(el.getAttribute('data-explode-y') || '0') * factor;
      const style = (el as SVGElement).style;
      style.transition = 'transform 300ms ease';
      style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : '';
    });
    send({ type: 'viz.stateChanged', explodeFactor: factor });
  }

  function handle(message: any): void {
    if (!message || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'viz.load':
        handleLoad(message);
        break;
      case 'viz.toggleLabels':
        handleToggleLabels(message);
        break;
      case 'viz.highlightPart':
        handleHighlightPart(message);
        break;
      case 'viz.explode':
        handleExplode(message);
        break;
      default:
        break;
    }
  }

  function showTooltip(event: PointerEvent, partId: string | null): void {
    if (!partId) {
      hideTooltip();
      return;
    }
    tooltip.textContent = labelForPart(partId);
    tooltip.style.left = `${event.clientX + 12}px`;
    tooltip.style.top = `${event.clientY + 12}px`;
    tooltip.classList.add('visible');
  }

  function hideTooltip(): void {
    tooltip.classList.remove('visible');
  }

  window.addEventListener('message', (event: MessageEvent) => {
    const data: any = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'viz.init') {
      const port = event.ports && event.ports[0];
      if (port) {
        channel = port;
        port.onmessage = (e: MessageEvent) => {
          if (e.data && typeof e.data === 'object') handle(e.data);
        };
        if (typeof port.start === 'function') port.start();
        while (pendingMessages.length > 0) {
          channel.postMessage(pendingMessages.shift()!);
        }
      }
      return;
    }
    if (!channel) handle(data);
  });

  viewport.addEventListener(
    'wheel',
    (event: WheelEvent) => {
      event.preventDefault();
      scale = Math.min(8, Math.max(0.1, scale * (event.deltaY < 0 ? 1.1 : 0.9)));
      applyViewTransform();
    },
    { passive: false },
  );

  viewport.addEventListener('pointerdown', (event: PointerEvent) => {
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    if (typeof viewport.setPointerCapture === 'function') {
      viewport.setPointerCapture(event.pointerId);
    }
  });
  viewport.addEventListener('pointermove', (event: PointerEvent) => {
    if (!dragging) return;
    tx += event.clientX - lastX;
    ty += event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    applyViewTransform();
  });
  viewport.addEventListener('pointerup', () => {
    dragging = false;
  });
  viewport.addEventListener('pointercancel', () => {
    dragging = false;
  });

  container.addEventListener('pointerover', (event: PointerEvent) => {
    const partId = partIdFromEvent(event);
    if (partId === hoveredPartId) return;
    hoveredPartId = partId;
    showTooltip(event, partId);
    send({ type: 'viz.partHover', partId, label: partId ? labelForPart(partId) : undefined });
  });
  container.addEventListener('pointerout', (event: PointerEvent) => {
    const next = event.relatedTarget as Element | null;
    if (next && container.contains(next)) return;
    if (hoveredPartId === null) return;
    hoveredPartId = null;
    hideTooltip();
    send({ type: 'viz.partHover', partId: null });
  });
  container.addEventListener('click', (event: PointerEvent) => {
    const partId = partIdFromEvent(event);
    if (!partId) return;
    send({ type: 'viz.partClick', partId, label: labelForPart(partId) });
  });
}

/** Wrap a serialized bootstrap function so it self-invokes inside the script. */
function wrapBootstrap(fn: () => void): string {
  return `(${fn.toString()})();`;
}

export function createLayeredSvgSrcdoc(nonce: string, theme: LayeredSvgTheme = 'light'): string {
  return buildSandboxedSrcdoc({
    nonce,
    title: 'Layered SVG Visualizer',
    css: layeredSvgCss(theme),
    bodyHtml: layeredSvgBodyHtml(),
    scriptSource: wrapBootstrap(layeredSvgBootstrap),
  });
}
