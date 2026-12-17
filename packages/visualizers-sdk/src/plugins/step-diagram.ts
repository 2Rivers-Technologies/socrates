/**
 * @socrates/visualizers-sdk — built-in `step-diagram` visualizer plugin.
 *
 * Renders a crisp Apple-minimal directed diagram of `nodes` + `edges` and walks
 * through `steps` that highlight active nodes, update a caption and an optional
 * formula banner. Exposes `labels`, `steps` and `parts` capabilities.
 */
import { buildSandboxedSrcdoc } from '../nonce-csp.js';

export const STEP_DIAGRAM_PLUGIN_ID = 'step-diagram' as const;

export type StepDiagramTheme = 'light' | 'dark';

export interface StepDiagramNode {
  id: string;
  label: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  group?: string;
  description?: string;
}

export interface StepDiagramEdge {
  from: string;
  to: string;
  label?: string;
}

export interface StepDiagramStep {
  id: string;
  title: string;
  caption: string;
  highlightNodeIds: string[];
  formula?: string;
}

export interface StepDiagramDefinition {
  title: string;
  subtitle?: string;
  steps: StepDiagramStep[];
  nodes: StepDiagramNode[];
  edges: StepDiagramEdge[];
}

interface Palette {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  edge: string;
  nodeFill: string;
  nodeStroke: string;
  activeStroke: string;
  captionBg: string;
  formulaBg: string;
}

const LIGHT_PALETTE: Palette = {
  bg: '#ffffff',
  fg: '#1c1c1e',
  muted: '#8e8e93',
  accent: '#0a84ff',
  edge: '#c7c7cc',
  nodeFill: '#f2f2f7',
  nodeStroke: '#d1d1d6',
  activeStroke: '#0a84ff',
  captionBg: 'rgba(28, 28, 30, 0.06)',
  formulaBg: 'rgba(10, 132, 255, 0.08)',
};

const DARK_PALETTE: Palette = {
  bg: '#1c1c1e',
  fg: '#f2f2f7',
  muted: '#98989d',
  accent: '#0a84ff',
  edge: '#3a3a3c',
  nodeFill: '#2c2c2e',
  nodeStroke: '#48484a',
  activeStroke: '#0a84ff',
  captionBg: 'rgba(255, 255, 255, 0.06)',
  formulaBg: 'rgba(10, 132, 255, 0.16)',
};

function stepDiagramCss(theme: StepDiagramTheme): string {
  const p = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  return `
:root {
  --viz-bg: ${p.bg};
  --viz-fg: ${p.fg};
  --viz-muted: ${p.muted};
  --viz-accent: ${p.accent};
  --viz-edge: ${p.edge};
  --viz-node-fill: ${p.nodeFill};
  --viz-node-stroke: ${p.nodeStroke};
  --viz-active-stroke: ${p.activeStroke};
  --viz-caption-bg: ${p.captionBg};
  --viz-formula-bg: ${p.formulaBg};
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
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
#viz-header {
  padding: 16px 20px 8px;
  flex: none;
}
#viz-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
#viz-subtitle {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--viz-muted);
}
#viz-canvas {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
}
.node rect {
  fill: var(--viz-node-fill);
  stroke: var(--viz-node-stroke);
  stroke-width: 1.5;
  transition: stroke 0.15s ease, fill 0.15s ease;
}
.node text {
  fill: var(--viz-fg);
  font-size: 13px;
  font-weight: 500;
}
.edge {
  stroke: var(--viz-edge);
  stroke-width: 1.75;
}
.edge-label {
  fill: var(--viz-muted);
  font-size: 11px;
}
.node.active rect {
  stroke: var(--viz-active-stroke);
  stroke-width: 2.5;
  fill: var(--viz-formula-bg);
}
.node.highlighted rect {
  stroke: var(--viz-accent);
  stroke-width: 3;
  filter: drop-shadow(0 0 4px var(--viz-accent));
}
.label-hidden {
  display: none !important;
}
#viz-footer {
  flex: none;
  padding: 8px 20px 16px;
}
#viz-caption {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--viz-caption-bg);
  font-size: 13px;
  line-height: 1.4;
}
#viz-formula {
  margin: 8px 0 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--viz-formula-bg);
  font-size: 14px;
  font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
  text-align: center;
}
`;
}

function stepDiagramBodyHtml(): string {
  return `
<div id="viz-root">
  <div id="viz-header">
    <div id="viz-title"></div>
    <div id="viz-subtitle"></div>
  </div>
  <svg id="viz-canvas" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Step diagram"></svg>
  <div id="viz-footer">
    <div id="viz-caption"></div>
    <div id="viz-formula" style="display:none"></div>
  </div>
</div>
`;
}

const NODE_DEFAULT_WIDTH = 168;
const NODE_DEFAULT_HEIGHT = 52;

/**
 * Self-contained sandbox bootstrap (serialized and invoked under the nonce).
 */
function stepDiagramBootstrap(): void {
  'use strict';
  const canvas = document.querySelector('#viz-canvas') as SVGSVGElement;
  const titleEl = document.getElementById('viz-title') as HTMLElement;
  const subtitleEl = document.getElementById('viz-subtitle') as HTMLElement;
  const captionEl = document.getElementById('viz-caption') as HTMLElement;
  const formulaEl = document.getElementById('viz-formula') as HTMLElement;

  let channel: MessagePort | null = null;
  let definition: StepDiagramDefinition | null = null;
  let currentStepIndex = 0;
  let labelsVisible = true;
  let hoveredPartId: string | null = null;

  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  }

  function svgEl(tag: string): SVGElement {
    return document.createElementNS('http://www.w3.org/2000/svg', tag);
  }

  function nodeById(id: string): StepDiagramNode | undefined {
    if (!definition) return undefined;
    for (const node of definition.nodes) {
      if (node.id === id) return node;
    }
    return undefined;
  }

  function nodeW(node: StepDiagramNode): number {
    return node.width || NODE_DEFAULT_WIDTH;
  }

  function nodeH(node: StepDiagramNode): number {
    return node.height || NODE_DEFAULT_HEIGHT;
  }

  function edgePoints(from: StepDiagramNode, to: StepDiagramNode) {
    const fx = from.x + nodeW(from) / 2;
    const fy = from.y + nodeH(from) / 2;
    const tx = to.x + nodeW(to) / 2;
    const ty = to.y + nodeH(to) / 2;
    const dx = tx - fx;
    const dy = ty - fy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    return {
      x1: fx + ux * 14,
      y1: fy + uy * 14,
      x2: tx - ux * 22,
      y2: ty - uy * 22,
      mx: (fx + tx) / 2,
      my: (fy + ty) / 2,
    };
  }

  function render(): void {
    if (!definition) return;
    canvas.innerHTML = '';

    const defs = svgEl('defs');
    const marker = svgEl('marker');
    marker.setAttribute('id', 'viz-arrow');
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '9');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto-start-reverse');
    const markerPath = svgEl('path');
    markerPath.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
    markerPath.setAttribute('fill', 'var(--viz-edge)');
    marker.appendChild(markerPath);
    defs.appendChild(marker);
    canvas.appendChild(defs);

    definition.edges.forEach((edge) => {
      const from = nodeById(edge.from);
      const to = nodeById(edge.to);
      if (!from || !to) return;
      const pts = edgePoints(from, to);
      const line = svgEl('line');
      line.setAttribute('x1', String(pts.x1));
      line.setAttribute('y1', String(pts.y1));
      line.setAttribute('x2', String(pts.x2));
      line.setAttribute('y2', String(pts.y2));
      line.setAttribute('marker-end', 'url(#viz-arrow)');
      line.classList.add('edge');
      canvas.appendChild(line);
      if (edge.label) {
        const label = svgEl('text');
        label.setAttribute('x', String(pts.mx));
        label.setAttribute('y', String(pts.my - 6));
        label.setAttribute('text-anchor', 'middle');
        label.classList.add('edge-label');
        label.textContent = edge.label;
        canvas.appendChild(label);
      }
    });

    definition.nodes.forEach((node) => {
      const g = svgEl('g');
      g.setAttribute('data-part-id', node.id);
      g.setAttribute('id', node.id);
      g.setAttribute('transform', `translate(${node.x}, ${node.y})`);
      g.classList.add('node');
      const rect = svgEl('rect');
      rect.setAttribute('width', String(nodeW(node)));
      rect.setAttribute('height', String(nodeH(node)));
      rect.setAttribute('rx', '10');
      rect.setAttribute('ry', '10');
      const label = svgEl('text');
      label.setAttribute('x', String(nodeW(node) / 2));
      label.setAttribute('y', String(nodeH(node) / 2 + 5));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('data-label', node.label);
      label.textContent = node.label;
      g.appendChild(rect);
      g.appendChild(label);
      canvas.appendChild(g);
    });

    applyActiveStep();
  }

  function applyActiveStep(): void {
    if (!definition || definition.steps.length === 0) return;
    const step = definition.steps[currentStepIndex] || definition.steps[0];
    if (!step) return;
    captionEl.textContent = step.caption || step.title || '';
    if (step.formula) {
      formulaEl.textContent = step.formula;
      formulaEl.style.display = 'block';
    } else {
      formulaEl.style.display = 'none';
    }
    const active = new Set<string>(step.highlightNodeIds || []);
    canvas.querySelectorAll('[data-part-id]').forEach((el) => {
      const id = el.getAttribute('data-part-id');
      if (id && active.has(id)) el.classList.add('active');
      else el.classList.remove('active');
    });
  }

  function partIdFromEvent(event: Event): string | null {
    let node = event.target as Element | null;
    while (node && node !== canvas) {
      const id = node.getAttribute ? node.getAttribute('data-part-id') : null;
      if (id) return id;
      node = node.parentElement;
    }
    return null;
  }

  function labelForPart(partId: string): string {
    const node = nodeById(partId);
    return node ? node.label : partId;
  }

  function handleLoad(message: any): void {
    let jsonText: string;
    if (message.bytes instanceof ArrayBuffer) {
      jsonText = new TextDecoder('utf-8').decode(message.bytes);
    } else if (typeof message.bytes === 'string') {
      jsonText = message.bytes;
    } else {
      send({ type: 'viz.error', message: 'viz.load requires a JSON StepDiagramDefinition payload' });
      return;
    }
    const parsed = JSON.parse(jsonText) as StepDiagramDefinition;
    definition = parsed;
    titleEl.textContent = parsed.title || '';
    subtitleEl.textContent = parsed.subtitle || '';
    subtitleEl.style.display = parsed.subtitle ? 'block' : 'none';
    currentStepIndex = 0;
    render();
    const parts = parsed.nodes.map((node) => ({ id: node.id, label: node.label }));
    send({ type: 'viz.ready', capabilities: ['labels', 'steps', 'parts'], parts });
    send({ type: 'viz.stateChanged', stepIndex: 0, labelsVisible });
  }

  function handleSetStep(message: any): void {
    const idx = typeof message.stepIndex === 'number' ? message.stepIndex : 0;
    currentStepIndex = Math.max(0, idx);
    applyActiveStep();
    send({ type: 'viz.stateChanged', stepIndex: currentStepIndex });
  }

  function handleToggleLabels(message: any): void {
    labelsVisible = message.visible !== false;
    canvas.querySelectorAll('text, [data-label]').forEach((el) => {
      if (labelsVisible) el.classList.remove('label-hidden');
      else el.classList.add('label-hidden');
    });
    send({ type: 'viz.stateChanged', labelsVisible });
  }

  function handleHighlightPart(message: any): void {
    canvas.querySelectorAll('.highlighted').forEach((el) => el.classList.remove('highlighted'));
    canvas.querySelectorAll('[data-part-id]').forEach((el) => {
      if (el.getAttribute('data-part-id') === message.partId) el.classList.add('highlighted');
    });
  }

  function handle(message: any): void {
    if (!message || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'viz.load':
        handleLoad(message);
        break;
      case 'viz.setStep':
        handleSetStep(message);
        break;
      case 'viz.toggleLabels':
        handleToggleLabels(message);
        break;
      case 'viz.highlightPart':
        handleHighlightPart(message);
        break;
      default:
        break;
    }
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
      }
      return;
    }
    if (!channel) handle(data);
  });

  canvas.addEventListener('pointerover', (event: PointerEvent) => {
    const partId = partIdFromEvent(event);
    if (partId === hoveredPartId) return;
    hoveredPartId = partId;
    send({ type: 'viz.partHover', partId, label: partId ? labelForPart(partId) : undefined });
  });
  canvas.addEventListener('pointerout', (event: PointerEvent) => {
    const next = event.relatedTarget as Element | null;
    if (next && canvas.contains(next)) return;
    if (hoveredPartId === null) return;
    hoveredPartId = null;
    send({ type: 'viz.partHover', partId: null });
  });
  canvas.addEventListener('click', (event: PointerEvent) => {
    const partId = partIdFromEvent(event);
    if (!partId) return;
    send({ type: 'viz.partClick', partId, label: labelForPart(partId) });
  });
}

function wrapBootstrap(fn: () => void): string {
  return `(${fn.toString()})();`;
}

export function createStepDiagramSrcdoc(nonce: string, theme: StepDiagramTheme = 'light'): string {
  return buildSandboxedSrcdoc({
    nonce,
    title: 'Step Diagram Visualizer',
    css: stepDiagramCss(theme),
    bodyHtml: stepDiagramBodyHtml(),
    scriptSource: wrapBootstrap(stepDiagramBootstrap),
  });
}
