/**
 * @socrates/visualizers-sdk — built-in `three-cad` WebGL2 PBR 3D / CAD / Anatomy visualizer plugin.
 *
 * Hardware-accelerated offline Three.js WebGL2 PBR engine bundled directly into a
 * self-contained Carbon #3 strict nonce-CSP `srcdoc` document (zero network calls,
 * zero external `<script src>`, zero inline event handlers):
 * - Studio softbox PMREM IBL lighting, ACES Filmic tone mapping, 2048px soft shadows, Retina DPR
 * - High-poly organic Anatomical Heart (chambers, inner trabeculae, papillary muscles, animated
 *   valves + chordae tendineae, great vessels, coronary tree, epicardial adipose, Wiggers timing)
 * - High-poly Aerospace UAV CAD Assembly (NACA-2412 swept airfoil wings, 3K twill carbon fiber,
 *   nose EO gimbal turret, internal 6S LiPo + XT60, detailed PCB flight stack, brushless copper motor)
 * - Real GPU clipping planes with glowing cutaway reticle ring, Studio / X-Ray / Wireframe modes,
 *   real GLB/glTF & STL binary loaders, smooth damped OrbitControls + fly-to presets, and
 *   collision-avoidant DOM 3D callout pins with SVG leader lines.
 */
import { buildSandboxedSrcdoc } from '../nonce-csp.js';
import { THREE_CAD_RUNTIME_JS } from './three-cad-bundle.generated.js';
import type { TelemetryChannel, TelemetryPresetId } from './three-telemetry.js';

export const THREE_CAD_PLUGIN_ID = 'three-cad' as const;

export type ThreeCadTheme = 'light' | 'dark';

export type ThreeCadShapeKind =
  | 'ellipsoid'
  | 'box'
  | 'cylinder'
  | 'torus_arc'
  | 'cone'
  | 'valve_ring'
  | 'tube'
  | 'mesh';

export interface ThreeCadPartDefinition {
  id: string;
  label: string;
  shape: ThreeCadShapeKind;
  color: string;
  center: [number, number, number];
  size: [number, number, number];
  rotation?: [number, number, number];
  explodeVector?: [number, number, number];
  description?: string;
  interior?: boolean;
  pulseGroup?: 'atria' | 'ventricles' | 'vessels' | 'rotor' | 'static' | 'valve_av' | 'valve_semi';
  vertices?: number[];
  indices?: number[];
}

export interface ThreeCadSceneDefinition {
  title: string;
  subtitle?: string;
  preset?: 'anatomical_heart' | 'cad_drone_assembly' | 'four_stroke_engine';
  animationKind?: 'cardiac_cycle' | 'exploded_assembly' | 'engine_cycle' | 'orbit_flow' | 'none';
  cutawayEnabled?: boolean;
  parts?: ThreeCadPartDefinition[];
  /** Optional synced telemetry preset (e.g. `heart_ecg_wiggers`, `drone_wind_gust`). */
  telemetryPreset?: TelemetryPresetId;
  /** Optional explicit telemetry channel definitions (override preset channels). */
  telemetryChannels?: TelemetryChannel[];
}

function threeCadCss(): string {
  return `
* {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", Roboto, sans-serif;
  user-select: none;
  -webkit-font-smoothing: antialiased;
}
#viz-root {
  position: relative;
  width: 100%;
  height: 100%;
  background: radial-gradient(ellipse 85% 75% at 50% 42%, #1a2234 0%, #0d111a 56%, #07090e 100%);
  color: #f4f7fb;
  transition: background 240ms ease, color 240ms ease;
}
#viz-root[data-theme="light"] {
  background: radial-gradient(ellipse 88% 76% at 50% 40%, #ffffff 0%, #eef2f7 62%, #dfe6ef 100%);
  color: #16181d;
}
#viz-stage {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
#viz-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
  cursor: grab;
}
#viz-canvas:active {
  cursor: grabbing;
}
#viz-leaders {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.viz-leader-line {
  stroke-width: 1.15;
  stroke-linecap: round;
  transition: opacity 160ms ease;
}
.viz-leader-dot {
  stroke: rgba(255, 255, 255, 0.92);
  stroke-width: 1.4;
  filter: drop-shadow(0 0 4px rgba(56, 189, 248, 0.55));
}
#viz-pins {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.viz-pin {
  position: absolute;
  top: 0;
  left: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px 4px 7px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(12, 16, 26, 0.76);
  color: #f4f7fb;
  font-size: 11px;
  font-weight: 550;
  letter-spacing: -0.01em;
  white-space: nowrap;
  backdrop-filter: blur(12px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
  cursor: pointer;
  pointer-events: auto;
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease, opacity 160ms ease;
}
#viz-root[data-theme="light"] .viz-pin {
  background: rgba(255, 255, 255, 0.86);
  color: #16181d;
  border-color: rgba(15, 23, 42, 0.14);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.12);
}
.viz-pin:hover,
.viz-pin.is-active {
  border-color: rgba(56, 189, 248, 0.85);
  background: rgba(14, 116, 214, 0.88);
  color: #ffffff;
  box-shadow: 0 6px 20px rgba(14, 165, 233, 0.35);
  z-index: 4;
}
#viz-root[data-theme="light"] .viz-pin:hover,
#viz-root[data-theme="light"] .viz-pin.is-active {
  background: #0071e3;
  color: #ffffff;
  border-color: #0071e3;
}
.viz-pin-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.4);
}
#viz-hud {
  position: absolute;
  top: 12px;
  left: 14px;
  max-width: min(360px, calc(100% - 28px));
  padding: 8px 13px;
  border-radius: 12px;
  background: rgba(10, 14, 23, 0.68);
  border: 1px solid rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(14px);
  pointer-events: none;
}
#viz-root[data-theme="light"] #viz-hud {
  background: rgba(255, 255, 255, 0.78);
  border-color: rgba(15, 23, 42, 0.1);
}
#viz-title {
  font-size: 13px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 1.25;
}
#viz-subtitle {
  font-size: 11px;
  opacity: 0.68;
  margin-top: 2px;
  line-height: 1.3;
}
#viz-status {
  position: absolute;
  bottom: 12px;
  left: 14px;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(10, 14, 23, 0.68);
  border: 1px solid rgba(255, 255, 255, 0.11);
  backdrop-filter: blur(12px);
  font-size: 11px;
  opacity: 0.82;
  pointer-events: none;
}
#viz-root[data-theme="light"] #viz-status {
  background: rgba(255, 255, 255, 0.8);
  border-color: rgba(15, 23, 42, 0.1);
}
#viz-inspector {
  position: absolute;
  bottom: 14px;
  right: 14px;
  width: min(285px, calc(100% - 28px));
  padding: 12px 14px;
  border-radius: 14px;
  background: rgba(12, 16, 26, 0.84);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(16px);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
  z-index: 6;
}
#viz-root[data-theme="light"] #viz-inspector {
  background: rgba(255, 255, 255, 0.92);
  border-color: rgba(15, 23, 42, 0.12);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
}
#viz-inspector.hidden {
  display: none;
}
.viz-insp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.viz-insp-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
#viz-inspector-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
#viz-inspector-title {
  font-size: 12.5px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#viz-inspector-close {
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.6;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 2px 4px;
}
#viz-inspector-close:hover {
  opacity: 1;
}
#viz-inspector-desc {
  margin: 7px 0 10px;
  font-size: 11.5px;
  line-height: 1.48;
  opacity: 0.84;
}
.viz-insp-actions {
  display: flex;
  gap: 6px;
}
.viz-insp-btn {
  flex: 1;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  border-radius: 8px;
  padding: 5px 9px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.viz-insp-btn:hover {
  background: rgba(56, 189, 248, 0.25);
  border-color: rgba(56, 189, 248, 0.6);
}
#viz-root[data-theme="light"] .viz-insp-btn {
  border-color: rgba(15, 23, 42, 0.14);
  background: rgba(15, 23, 42, 0.04);
}
`;
}

function threeCadBodyHtml(theme: ThreeCadTheme): string {
  // Default dark obsidian studio looks dramatically richer for 3D PBR lighting;
  // callers can explicitly toggle light clinical studio via `viz.setBackdrop`.
  const initialTheme = theme === 'light' ? 'dark' : theme;
  return `
<div id="viz-root" data-theme="${initialTheme}">
  <div id="viz-stage"></div>
  <svg id="viz-leaders" aria-hidden="true"></svg>
  <div id="viz-pins"></div>
  <div id="viz-hud">
    <div id="viz-title">Socrates 3D Studio</div>
    <div id="viz-subtitle">Drag to orbit · Scroll to zoom · Double-click a structure to focus</div>
  </div>
  <div id="viz-status">Initializing WebGL2 PBR…</div>
  <aside id="viz-inspector" class="hidden" aria-label="Structure details">
    <div class="viz-insp-head">
      <div class="viz-insp-title-wrap">
        <span id="viz-inspector-dot"></span>
        <span id="viz-inspector-title"></span>
      </div>
      <button id="viz-inspector-close" type="button" aria-label="Close inspector">×</button>
    </div>
    <p id="viz-inspector-desc"></p>
    <div class="viz-insp-actions">
      <button id="viz-inspector-focus" type="button" class="viz-insp-btn">Focus</button>
      <button id="viz-inspector-isolate" type="button" class="viz-insp-btn">Isolate</button>
    </div>
  </aside>
</div>
`;
}

export function createThreeCadSrcdoc(nonce: string, theme: ThreeCadTheme = 'dark'): string {
  return buildSandboxedSrcdoc({
    nonce,
    title: 'Socrates 3D / CAD / Anatomy Studio',
    css: threeCadCss(),
    bodyHtml: threeCadBodyHtml(theme),
    scriptSource: THREE_CAD_RUNTIME_JS,
  });
}
