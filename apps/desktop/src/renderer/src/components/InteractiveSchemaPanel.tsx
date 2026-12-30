import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Camera,
  CheckCircle2,
  Eye,
  Pencil,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  evaluateMathExpression,
  fitQuadraticFromControlPoints,
  gradeCurveMatch,
  resolveCausalState,
  sampleFunctionCurve,
  type CausalSeverityBadge,
  type CausalSvgStatesSchemaDefinition,
  type CurveMatchGradeResult,
  type FunctionCurveSchemaDefinition,
  type InteractiveSchemaDefinition,
  type InteractiveSchemaParameter,
} from '@socrates/visualizers-sdk';

export interface InteractiveSchemaPanelProps {
  schema: InteractiveSchemaDefinition;
  onExerciseResult?: (result: CurveMatchGradeResult) => void;
  className?: string;
}

const SVG_W = 640;
const SVG_H = 400;
const PAD = 38;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function stripLeadingYEquals(raw: string): string {
  return raw.replace(/^\s*y\s*=\s*/i, '');
}

const SVG_NS = 'http://www.w3.org/2000/svg';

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
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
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
  'opacity',
  'transform',
  'text-anchor',
  'dominant-baseline',
  'font-size',
  'font-weight',
  'font-family',
  'letter-spacing',
  'id',
  'class',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'markerWidth',
  'markerHeight',
  'refX',
  'refY',
  'orient',
  'marker-end',
  'marker-start',
  'marker-mid',
  'preserveAspectRatio',
]);

const SVG_ATTR_TO_REACT_PROP: Record<string, string> = {
  class: 'className',
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'stroke-width': 'strokeWidth',
  'stroke-opacity': 'strokeOpacity',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'font-family': 'fontFamily',
  'letter-spacing': 'letterSpacing',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  'marker-end': 'markerEnd',
  'marker-start': 'markerStart',
  'marker-mid': 'markerMid',
};

const SAFE_LOCAL_URL_REF_RE = /^url\(\s*#[A-Za-z0-9_-]+\s*\)$/i;

function isSafeSvgAttribute(name: string, value: string): boolean {
  if (!name || /^on/i.test(name)) return false;
  if (/^(?:xlink:)?href$/i.test(name)) return false;
  if (!ALLOWED_SVG_ATTRS.has(name)) return false;

  const trimmed = value.trim();
  if (name === 'xmlns') {
    return trimmed === SVG_NS;
  }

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

function parseValidatedSvgRoot(markup: string): Element | null {
  if (typeof markup !== 'string' || !markup.trim()) return null;
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (
    doc.getElementsByTagName('parsererror').length > 0 ||
    doc.getElementsByTagNameNS('*', 'parsererror').length > 0
  ) {
    return null;
  }
  const root = doc.documentElement;
  if (!root || root.localName !== 'svg') return null;
  if (root.namespaceURI && root.namespaceURI !== SVG_NS) return null;
  return root;
}

function cloneValidatedSvgNode(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === 3) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  if (el.namespaceURI && el.namespaceURI !== SVG_NS) return null;
  const tag = el.localName;
  if (!ALLOWED_SVG_TAGS.has(tag)) return null;

  const clone = targetDoc.createElementNS(SVG_NS, tag);
  for (const attr of Array.from(el.attributes)) {
    if (isSafeSvgAttribute(attr.name, attr.value)) {
      clone.setAttribute(attr.name, attr.value);
    }
  }
  for (const child of Array.from(el.childNodes)) {
    const safeChild = cloneValidatedSvgNode(child, targetDoc);
    if (safeChild) clone.appendChild(safeChild);
  }
  return clone;
}

function buildSafeSvgReactNode(node: Node, key: string): React.ReactNode {
  if (node.nodeType === 3) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  if (el.namespaceURI && el.namespaceURI !== SVG_NS) return null;
  const tag = el.localName;
  if (!ALLOWED_SVG_TAGS.has(tag)) return null;

  const props: Record<string, string> = { key };
  for (const attr of Array.from(el.attributes)) {
    if (!isSafeSvgAttribute(attr.name, attr.value)) continue;
    const propName = SVG_ATTR_TO_REACT_PROP[attr.name] ?? attr.name;
    props[propName] = attr.value;
  }

  const children: React.ReactNode[] = [];
  const childNodes = Array.from(el.childNodes);
  for (let i = 0; i < childNodes.length; i += 1) {
    const rendered = buildSafeSvgReactNode(childNodes[i], `${key}-${i}`);
    if (rendered !== null && rendered !== '') {
      children.push(rendered);
    }
  }

  return React.createElement(tag, props, ...children);
}

function renderSanitizedSvgElement(markup: string): React.ReactNode {
  const root = parseValidatedSvgRoot(markup);
  if (!root) return null;
  return buildSafeSvgReactNode(root, 'safe-svg-root');
}

export function sanitizeSvgMarkup(source: string): string {
  if (typeof source !== 'string' || !source.trim()) return '';
  if (
    typeof DOMParser === 'undefined' ||
    typeof document === 'undefined' ||
    typeof XMLSerializer === 'undefined'
  ) {
    // Non-DOM fallback: strip all tags safely instead of regex-patching markup.
    return '';
  }
  const root = parseValidatedSvgRoot(source);
  if (!root) return '';
  const safeClone = cloneValidatedSvgNode(root, document);
  if (!safeClone) return '';
  return new XMLSerializer().serializeToString(safeClone);
}

function niceStep(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const raw = span / 10;
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
  const normalized = raw / magnitude;
  if (normalized < 1.5) return magnitude;
  if (normalized < 3) return 2 * magnitude;
  if (normalized < 7) return 5 * magnitude;
  return 10 * magnitude;
}

function buildPath(
  points: Array<{ x: number; y: number }>,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
): string {
  let d = '';
  let open = false;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      open = false;
      continue;
    }
    const px = mapX(point.x);
    const py = mapY(point.y);
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      open = false;
      continue;
    }
    d += `${open ? 'L' : 'M'} ${px.toFixed(2)} ${py.toFixed(2)} `;
    open = true;
  }
  return d.trim();
}

function initialParamValues(schema: FunctionCurveSchemaDefinition): Record<string, number> {
  const out: Record<string, number> = {};
  for (const parameter of schema.parameters) {
    out[parameter.name] = parameter.defaultValue;
  }
  return out;
}

function computeControlPoints(
  schema: FunctionCurveSchemaDefinition,
  expression: string,
  params: Record<string, number>,
): Array<{ x: number; y: number }> {
  const [x0, x1] = schema.xDomain;
  const [y0, y1] = schema.yDomain;
  const xs = [x0 + (x1 - x0) * 0.2, x0 + (x1 - x0) * 0.5, x0 + (x1 - x0) * 0.8];
  return xs.map((x) => {
    const raw = evaluateMathExpression(expression, { ...params, x });
    const y = Number.isFinite(raw) ? clamp(raw, y0, y1) : clamp(0, y0, y1);
    return { x, y };
  });
}

function applyFittedQuadraticToParams(
  schema: FunctionCurveSchemaDefinition,
  current: Record<string, number>,
  fitted: { a: number; b: number; c: number },
): Record<string, number> {
  const next: Record<string, number> = { ...current };
  for (const parameter of schema.parameters) {
    let candidate: number | null = null;
    if (parameter.name === 'a') candidate = fitted.a;
    else if (parameter.name === 'k' || parameter.name === 'b') candidate = fitted.b;
    else if (parameter.name === 'c') candidate = fitted.c;
    if (candidate !== null && Number.isFinite(candidate)) {
      next[parameter.name] = clamp(candidate, parameter.min, parameter.max);
    }
  }
  return next;
}

// ============================================================================
// Function Curve Drawer / Editor
// ============================================================================

interface FunctionCurveViewProps {
  schema: FunctionCurveSchemaDefinition;
  onExerciseResult?: (result: CurveMatchGradeResult) => void;
}

const FunctionCurveView: React.FC<FunctionCurveViewProps> = ({
  schema,
  onExerciseResult,
}) => {
  const [params, setParams] = useState<Record<string, number>>(() =>
    initialParamValues(schema),
  );
  const [exprInput, setExprInput] = useState<string>(schema.expression);
  const [ghost, setGhost] = useState<{
    expression: string;
    params: Record<string, number>;
  } | null>(null);
  const [freehandMode, setFreehandMode] = useState(false);
  const [freehand, setFreehand] = useState<Array<{ x: number; y: number }>>([]);
  const [drawing, setDrawing] = useState(false);
  const [controlPoints, setControlPoints] = useState<Array<{ x: number; y: number }>>(
    () => computeControlPoints(schema, schema.expression, initialParamValues(schema)),
  );
  const [dragControlIndex, setDragControlIndex] = useState<number | null>(null);
  const [gradeResult, setGradeResult] = useState<CurveMatchGradeResult | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingControlRef = useRef<number | null>(null);
  const idPrefix = useMemo(() => `schema-${Math.random().toString(36).slice(2, 9)}`, []);

  // Reset local state whenever the schema definition changes.
  useEffect(() => {
    const defaults = initialParamValues(schema);
    setParams(defaults);
    setExprInput(schema.expression);
    setGhost(null);
    setFreehand([]);
    setDrawing(false);
    setDragControlIndex(null);
    draggingControlRef.current = null;
    setControlPoints(computeControlPoints(schema, schema.expression, defaults));
    setGradeResult(null);
  }, [schema]);

  useEffect(() => {
    if (draggingControlRef.current !== null) return;
    setControlPoints(computeControlPoints(schema, exprInput, params));
  }, [schema, exprInput, params]);

  const xDomain = schema.xDomain;
  const yDomain = schema.yDomain;
  const [x0, x1] = xDomain;
  const [y0, y1] = yDomain;

  const mapX = (x: number): number => PAD + ((x - x0) / (x1 - x0)) * (SVG_W - PAD * 2);
  const mapY = (y: number): number =>
    SVG_H - PAD - ((y - y0) / (y1 - y0)) * (SVG_H - PAD * 2);

  const mapSvgToMath = (
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = ((clientX - rect.left) / rect.width) * SVG_W;
    const py = ((clientY - rect.top) / rect.height) * SVG_H;
    const mathX = x0 + ((px - PAD) / (SVG_W - PAD * 2)) * (x1 - x0);
    const mathY = y0 + (((SVG_H - PAD - py) / (SVG_H - PAD * 2)) * (y1 - y0));
    return {
      x: clamp(mathX, x0, x1),
      y: clamp(mathY, y0, y1),
    };
  };

  const curvePoints = useMemo(
    () => sampleFunctionCurve(exprInput, params, xDomain, 181),
    [exprInput, params, xDomain],
  );

  const hasValidCurve = useMemo(
    () => curvePoints.some((point) => Number.isFinite(point.y)),
    [curvePoints],
  );

  const ghostPoints = useMemo(() => {
    if (!ghost || schema.showGhostPrior === false) return null;
    return sampleFunctionCurve(ghost.expression, ghost.params, xDomain, 181);
  }, [ghost, schema.showGhostPrior, xDomain]);

  const curvePath = useMemo(
    () => buildPath(curvePoints, mapX, mapY),
    [curvePoints, xDomain, yDomain],
  );
  const ghostPath = useMemo(
    () => (ghostPoints ? buildPath(ghostPoints, mapX, mapY) : ''),
    [ghostPoints, xDomain, yDomain],
  );
  const freehandPath = useMemo(
    () => buildPath(freehand, mapX, mapY),
    [freehand, xDomain, yDomain],
  );

  const commitParameter = (parameter: InteractiveSchemaParameter, value: number): void => {
    setGhost({ expression: exprInput, params: { ...params } });
    setParams((prev) => ({ ...prev, [parameter.name]: value }));
    setGradeResult(null);
  };

  const commitExpression = (raw: string): void => {
    const cleaned = stripLeadingYEquals(raw);
    setGhost({ expression: exprInput, params: { ...params } });
    setExprInput(cleaned);
    setGradeResult(null);
  };

  const snapshotGhost = (): void => {
    setGhost({ expression: exprInput, params: { ...params } });
  };

  const resetAll = (): void => {
    const defaults = initialParamValues(schema);
    setParams(defaults);
    setExprInput(schema.expression);
    setGhost(null);
    setFreehand([]);
    setFreehandMode(false);
    setDrawing(false);
    setDragControlIndex(null);
    draggingControlRef.current = null;
    setControlPoints(computeControlPoints(schema, schema.expression, defaults));
    setGradeResult(null);
  };

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (!freehandMode) return;
    const point = mapSvgToMath(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    setDrawing(true);
    setFreehand([point]);
    setGradeResult(null);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Pointer capture is best-effort (jsdom / older browsers).
    }
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (dragControlIndex !== null) {
      const point = mapSvgToMath(event.clientX, event.clientY);
      if (!point) return;
      const updated = controlPoints.map((cp, index) =>
        index === dragControlIndex ? { x: point.x, y: point.y } : cp,
      );
      setControlPoints(updated);
      const fitted = fitQuadraticFromControlPoints(updated);
      if (fitted) {
        setParams((prev) => applyFittedQuadraticToParams(schema, prev, fitted));
      }
      setGradeResult(null);
      return;
    }
    if (freehandMode && drawing) {
      const point = mapSvgToMath(event.clientX, event.clientY);
      if (!point) return;
      setFreehand((prev) => {
        if (prev.length >= 400) return prev;
        const last = prev[prev.length - 1];
        if (last && Math.hypot(point.x - last.x, point.y - last.y) < (x1 - x0) / 600) {
          return prev;
        }
        return [...prev, point];
      });
    }
  };

  const finishPointer = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (dragControlIndex !== null) {
      draggingControlRef.current = null;
      setDragControlIndex(null);
    }
    if (drawing) {
      setDrawing(false);
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // best-effort
      }
    }
  };

  const handleControlPointDown = (
    index: number,
    event: React.PointerEvent<SVGCircleElement>,
  ): void => {
    event.stopPropagation();
    event.preventDefault();
    setGhost({ expression: exprInput, params: { ...params } });
    setDragControlIndex(index);
    draggingControlRef.current = index;
    setGradeResult(null);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // best-effort
    }
  };

  const handleCheckCurveMatch = (): void => {
    const target = schema.targetExercise;
    if (!target) return;
    const userPoints =
      freehand.length >= 2
        ? freehand
        : curvePoints.filter((point) => Number.isFinite(point.y));
    const result = gradeCurveMatch({
      userPoints,
      targetExpression: target.targetExpression,
      targetParams: target.targetParams,
      domain: schema.xDomain,
      toleranceRmse: target.toleranceRmse,
    });
    setGradeResult(result);
    onExerciseResult?.(result);
  };

  const xStep = niceStep(x1 - x0);
  const yStep = niceStep(y1 - y0);
  const xGrid: number[] = [];
  const yGrid: number[] = [];
  for (let gx = Math.ceil(x0 / xStep) * xStep; gx <= x1 + 1e-9 && xGrid.length < 80; gx += xStep) {
    xGrid.push(Math.round(gx * 1e6) / 1e6);
  }
  for (let gy = Math.ceil(y0 / yStep) * yStep; gy <= y1 + 1e-9 && yGrid.length < 80; gy += yStep) {
    yGrid.push(Math.round(gy * 1e6) / 1e6);
  }

  const showGhost = schema.showGhostPrior !== false;

  return (
    <div className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {showGhost && (
          <button
            type="button"
            onClick={snapshotGhost}
            className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#1D1D1F] hover:border-[#0071E3]/40 hover:text-[#0071E3] cursor-pointer transition-colors"
          >
            <Camera className="h-3.5 w-3.5" />
            Snapshot Ghost
          </button>
        )}
        {schema.allowFreehandDraw && (
          <button
            type="button"
            aria-pressed={freehandMode}
            onClick={() => setFreehandMode((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium cursor-pointer transition-colors ${
              freehandMode
                ? 'border-[#0071E3] bg-[#0071E3] text-white'
                : 'border-black/[0.1] bg-white text-[#1D1D1F] hover:border-[#0071E3]/40 hover:text-[#0071E3]'
            }`}
          >
            <Pencil className="h-3.5 w-3.5" />
            {freehandMode ? 'Drawing…' : 'Freehand Draw'}
          </button>
        )}
        {freehand.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setFreehand([]);
              setGradeResult(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#1D1D1F] hover:border-[#FF3B30]/40 hover:text-[#FF3B30] cursor-pointer transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Drawing
          </button>
        )}
        <button
          type="button"
          onClick={resetAll}
          className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#1D1D1F] hover:border-[#0071E3]/40 hover:text-[#0071E3] cursor-pointer transition-colors"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
        {showGhost && ghost && (
          <span className="inline-flex items-center gap-1 text-[10px] text-[#6E6E73]">
            <Eye className="h-3 w-3" /> ghost = prior state (dashed)
          </span>
        )}
      </div>

      <div className="rounded-2xl border border-black/[0.06] bg-[#FBFBFD] overflow-hidden">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label="Interactive coordinate plane"
          data-testid="curve-svg"
          className={`w-full h-auto block touch-none select-none ${
            freehandMode ? 'cursor-crosshair' : ''
          }`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          onPointerLeave={finishPointer}
        >
          {/* Gridlines */}
          {xGrid.map((gx) => (
            <line
              key={`gx-${gx}`}
              x1={mapX(gx)}
              y1={PAD}
              x2={mapX(gx)}
              y2={SVG_H - PAD}
              stroke="rgba(0, 0, 0, 0.06)"
              strokeWidth={1}
            />
          ))}
          {yGrid.map((gy) => (
            <line
              key={`gy-${gy}`}
              x1={PAD}
              y1={mapY(gy)}
              x2={SVG_W - PAD}
              y2={mapY(gy)}
              stroke="rgba(0, 0, 0, 0.06)"
              strokeWidth={1}
            />
          ))}
          {/* Axes */}
          <line
            data-testid="x-axis"
            x1={PAD}
            y1={mapY(0)}
            x2={SVG_W - PAD}
            y2={mapY(0)}
            stroke="rgba(0, 0, 0, 0.3)"
            strokeWidth={1.5}
          />
          <line
            data-testid="y-axis"
            x1={mapX(0)}
            y1={PAD}
            x2={mapX(0)}
            y2={SVG_H - PAD}
            stroke="rgba(0, 0, 0, 0.3)"
            strokeWidth={1.5}
          />
          {/* Axis tick labels */}
          {xGrid.map((gx) => (
            <text
              key={`lx-${gx}`}
              x={mapX(gx)}
              y={clamp(mapY(0) + 14, PAD, SVG_H - 8)}
              textAnchor="middle"
              fontSize={10}
              fill="#8E8E93"
            >
              {formatNumber(gx)}
            </text>
          ))}
          {yGrid.map((gy) => (
            <text
              key={`ly-${gy}`}
              x={clamp(mapX(0) - 7, 4, SVG_W - 8)}
              y={mapY(gy) + 3.5}
              textAnchor="end"
              fontSize={10}
              fill="#8E8E93"
            >
              {formatNumber(gy)}
            </text>
          ))}
          {/* Ghost prior state (dashed) */}
          {showGhost && ghost && ghostPath && (
            <path
              data-testid="ghost-curve"
              d={ghostPath}
              fill="none"
              stroke="#8E8E93"
              strokeWidth={1.8}
              strokeDasharray="6 5"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.8}
            />
          )}
          {/* Live curve */}
          {curvePath && (
            <path
              data-testid="main-curve"
              d={curvePath}
              fill="none"
              stroke="#0071E3"
              strokeWidth={2.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {/* Freehand learner prediction */}
          {freehandPath && (
            <path
              data-testid="freehand-curve"
              d={freehandPath}
              fill="none"
              stroke="#FF9F0A"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {/* Draggable control points */}
          {schema.allowControlPointDrag &&
            controlPoints.map((point, index) => (
              <circle
                key={`cp-${index}`}
                data-testid={`control-point-${index}`}
                cx={mapX(point.x)}
                cy={mapY(point.y)}
                r={7}
                fill="#FFFFFF"
                stroke="#0071E3"
                strokeWidth={2.5}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(event) => handleControlPointDown(index, event)}
              />
            ))}
        </svg>
      </div>

      {!hasValidCurve && (
        <div className="rounded-xl border border-[#FF9500]/30 bg-[#FF9500]/[0.08] px-3 py-2 text-[11px] text-[#B35C00]">
          Expression could not be evaluated — check the syntax (e.g. <span className="font-mono">a*x^2 + k*x + c</span>).
        </div>
      )}

      {/* Live formula input */}
      <div className="flex items-center gap-2 rounded-xl border border-black/[0.1] bg-white px-3 py-2 focus-within:border-[#0071E3]">
        <span className="font-mono text-xs text-[#6E6E73] shrink-0">y =</span>
        <input
          type="text"
          data-testid="formula-input"
          aria-label="Function expression"
          value={exprInput}
          onChange={(event) => commitExpression(event.target.value)}
          spellCheck={false}
          className="w-full bg-transparent font-mono text-xs text-[#1D1D1F] focus:outline-none"
        />
      </div>

      {/* Parameter sliders */}
      <div className="grid gap-3 sm:grid-cols-2">
        {schema.parameters.map((parameter) => {
          const value = params[parameter.name] ?? parameter.defaultValue;
          const inputId = `${idPrefix}-${parameter.name}`;
          return (
            <div key={parameter.name} className="rounded-xl border border-black/[0.06] bg-white p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={inputId} className="text-[11px] font-medium text-[#1D1D1F]">
                  {parameter.label}
                </label>
                <span className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0071E3] tabular-nums shrink-0">
                  {parameter.name} = {formatNumber(value)}
                  {parameter.unit ? ` ${parameter.unit}` : ''}
                </span>
              </div>
              <input
                id={inputId}
                data-testid={`param-slider-${parameter.name}`}
                type="range"
                aria-label={parameter.label}
                min={parameter.min}
                max={parameter.max}
                step={parameter.step}
                value={value}
                onChange={(event) => commitParameter(parameter, Number(event.target.value))}
                className="w-full accent-[#0071E3] cursor-pointer"
              />
              <div className="flex justify-between text-[9px] text-[#8E8E93] font-mono">
                <span>{formatNumber(parameter.min)}</span>
                <span>{formatNumber(parameter.max)}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Curve-matching exercise */}
      {schema.targetExercise && (
        <div className="rounded-2xl border border-[#0071E3]/15 bg-[#0071E3]/[0.04] p-3.5 space-y-3">
          <div className="flex items-start gap-2">
            <Activity className="h-4 w-4 text-[#0071E3] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0071E3]">
                Curve Matching Exercise
              </div>
              <div className="text-xs text-[#1D1D1F]">{schema.targetExercise.prompt}</div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCheckCurveMatch}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] cursor-pointer transition-colors"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Check Curve Match
            </button>
            {freehand.length >= 2 && (
              <span className="text-[10px] text-[#6E6E73]">
                Grading your freehand drawing ({freehand.length} points).
              </span>
            )}
          </div>
          {gradeResult && (
            <div
              data-testid="curve-match-result"
              className={`rounded-xl border px-3 py-2.5 text-xs space-y-1 ${
                gradeResult.passed
                  ? 'border-[#34C759]/30 bg-[#34C759]/[0.08] text-[#1D6B2E]'
                  : 'border-[#FF3B30]/25 bg-[#FF3B30]/[0.06] text-[#A8241C]'
              }`}
            >
              <div className="flex items-start gap-1.5 font-medium">
                {gradeResult.passed ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                )}
                <span>{gradeResult.feedback}</span>
              </div>
              <div className="font-mono text-[10px] opacity-80">
                RMSE {gradeResult.rmse.toFixed(3)} · max error {gradeResult.maxError.toFixed(3)} · matched{' '}
                {Math.round(gradeResult.matchedFraction * 100)}%
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Causal Layered-SVG State Slider
// ============================================================================

interface CausalStatesViewProps {
  schema: CausalSvgStatesSchemaDefinition;
}

const SEVERITY_COLORS: Record<CausalSeverityBadge, string> = {
  normal: '#34C759',
  mild: '#FFCC00',
  moderate: '#FF9500',
  severe: '#FF3B30',
};

const SEVERITY_CLASSES: Record<CausalSeverityBadge, string> = {
  normal: 'bg-[#34C759]/12 text-[#248A3D]',
  mild: 'bg-[#FFCC00]/18 text-[#8A6D00]',
  moderate: 'bg-[#FF9500]/15 text-[#B35C00]',
  severe: 'bg-[#FF3B30]/10 text-[#C4271D]',
};

const CausalStatesView: React.FC<CausalStatesViewProps> = ({ schema }) => {
  const [sliderValue, setSliderValue] = useState<number>(schema.slider.defaultValue);

  useEffect(() => {
    setSliderValue(schema.slider.defaultValue);
  }, [schema]);

  const resolved = useMemo(
    () => resolveCausalState(schema, sliderValue),
    [schema, sliderValue],
  );

  const rawSvgMarkup = resolved?.state.svgMarkup ?? '';
  const safeSvgElement = useMemo(
    () => renderSanitizedSvgElement(rawSvgMarkup),
    [rawSvgMarkup],
  );

  if (!resolved) {
    return (
      <div className="p-5 text-xs text-[#6E6E73]">
        No causal states are defined for this schema.
      </div>
    );
  }

  const state = resolved.state;
  const severityColor = SEVERITY_COLORS[state.severityBadge] ?? '#0071E3';
  const percent = Math.round(resolved.overallProgress * 100);

  return (
    <div className="p-4 sm:p-5 space-y-4">
      <style>{`
        @keyframes schemaChainIn {
          from { opacity: 0; transform: translateY(4px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .schema-chain-item-animated {
          animation: schemaChainIn 260ms ease-out both;
        }
      `}</style>

      {/* State heading + severity badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          data-testid="causal-state-label"
          aria-live="polite"
          className="text-sm font-semibold text-[#1D1D1F]"
        >
          {state.label}
        </div>
        <span
          data-testid="severity-badge"
          className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
            SEVERITY_CLASSES[state.severityBadge] ?? SEVERITY_CLASSES.normal
          }`}
        >
          {state.severityBadge}
        </span>
      </div>

      {/* Live SVG schematic */}
      <div
        data-testid="causal-svg"
        className="rounded-2xl border border-black/[0.06] bg-[#FBFBFD] overflow-hidden p-2 [&>svg]:w-full [&>svg]:h-auto [&>svg]:block"
      >
        {safeSvgElement}
      </div>

      {/* Large tactile slider with severity track */}
      <div className="rounded-2xl border border-black/[0.06] bg-white p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="causal-state-slider" className="text-xs font-medium text-[#1D1D1F]">
            {schema.slider.label}
          </label>
          <span
            data-testid="causal-slider-value"
            className="rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
            style={{ backgroundColor: `${severityColor}1F`, color: severityColor }}
          >
            {formatNumber(sliderValue)}
            {schema.slider.unit ? ` ${schema.slider.unit}` : ''}
          </span>
        </div>

        <div className="relative h-8 flex items-center">
          <div className="absolute left-0 right-0 h-2.5 rounded-full overflow-hidden bg-[#E5E5EA]">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.max(percent, 2)}%`,
                background: 'linear-gradient(to right, #34C759 0%, #FFCC00 35%, #FF9500 65%, #FF3B30 100%)',
              }}
            />
          </div>
          <div
            className="absolute h-5 w-5 -translate-x-1/2 rounded-full border-2 border-white shadow-md pointer-events-none transition-all duration-150"
            style={{
              left: `${percent}%`,
              backgroundColor: severityColor,
            }}
          />
          <input
            id="causal-state-slider"
            data-testid="causal-slider"
            type="range"
            aria-label={schema.slider.label}
            aria-valuetext={`${formatNumber(sliderValue)}${schema.slider.unit ? ` ${schema.slider.unit}` : ''}`}
            min={schema.slider.min}
            max={schema.slider.max}
            step={schema.slider.step}
            value={sliderValue}
            onChange={(event) => setSliderValue(Number(event.target.value))}
            className="relative z-10 w-full h-8 opacity-0 cursor-pointer"
          />
        </div>

        <div className="flex justify-between text-[10px] text-[#8E8E93] font-mono">
          <span>
            {formatNumber(schema.slider.min)}
            {schema.slider.unit ? ` ${schema.slider.unit}` : ''}
          </span>
          <span>
            {formatNumber(schema.slider.max)}
            {schema.slider.unit ? ` ${schema.slider.unit}` : ''}
          </span>
        </div>
      </div>

      {/* Animated causal chain breadcrumbs */}
      <div data-testid="causal-chain" className="rounded-2xl border border-black/[0.06] bg-[#FBFBFD] p-3.5 space-y-2">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
          Defect Severity → Shunt Hemodynamics → Downstream Organ Effect
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {state.causalChain.map((item, index) => (
            <React.Fragment key={`${state.id}-${index}`}>
              {index > 0 && <ArrowRight className="h-3 w-3 text-[#8E8E93] shrink-0" />}
              <span
                className="schema-chain-item-animated rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 text-[11px] leading-snug text-[#1D1D1F]"
                style={{ animationDelay: `${index * 80}ms` }}
              >
                {item}
              </span>
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* Clinical / system notes */}
      <div
        data-testid="clinical-notes"
        className="rounded-2xl border border-black/[0.06] bg-white p-3.5 space-y-1"
      >
        <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
          Clinical / System Notes
        </div>
        <p className="text-xs leading-relaxed text-[#1D1D1F]">{state.clinicalOrSystemNotes}</p>
      </div>
    </div>
  );
};

// ============================================================================
// Public Panel Component
// ============================================================================

export const InteractiveSchemaPanel: React.FC<InteractiveSchemaPanelProps> = ({
  schema,
  onExerciseResult,
  className = '',
}) => {
  return (
    <div
      data-testid="interactive-schema-panel"
      data-mode={schema.mode}
      className={`apple-card rounded-2xl overflow-hidden my-5 ${className}`}
    >
      <div className="flex items-start gap-2.5 border-b border-black/[0.06] px-4 sm:px-5 py-3.5">
        <Activity className="h-4 w-4 text-[#0071E3] shrink-0 mt-0.5" />
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[#1D1D1F]">{schema.title}</h3>
            <span className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[10px] font-medium text-[#0071E3] shrink-0">
              {schema.mode === 'function_curve' ? 'Function Curve' : 'Causal States'}
            </span>
          </div>
          {schema.subtitle && (
            <p className="text-[11px] leading-relaxed text-[#6E6E73]">{schema.subtitle}</p>
          )}
        </div>
      </div>

      {schema.mode === 'function_curve' ? (
        <FunctionCurveView schema={schema} onExerciseResult={onExerciseResult} />
      ) : (
        <CausalStatesView schema={schema} />
      )}
    </div>
  );
};

export default InteractiveSchemaPanel;
