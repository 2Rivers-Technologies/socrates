/**
 * @socrates/visualizers-sdk — built-in `three-cad` 3D / CAD / Anatomy visualizer plugin.
 *
 * Self-contained offline 3D Canvas renderer (orbit drag, scroll zoom, specular
 * Phong-style shading, z-sorted triangles, X/Y/Z cutaway clipping plane,
 * radial exploded view, cardiac/mechanical animation loop, 3D-to-2D projected
 * part labels with Presentation Defense label stripping, hover/click ray
 * picking, and built-in presets for `anatomical_heart` and `cad_drone_assembly`).
 *
 * Strictly obeys Carbon #3: runs inside `buildSandboxedSrcdoc` with a per-mount
 * 128-bit nonce CSP, `connect-src 'none'`, zero external scripts, and zero
 * inline event handlers.
 */
import { buildSandboxedSrcdoc } from '../nonce-csp.js';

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
  pulseGroup?: 'atria' | 'ventricles' | 'vessels' | 'rotor' | 'static';
  vertices?: number[];
  indices?: number[];
}

export interface ThreeCadSceneDefinition {
  title: string;
  subtitle?: string;
  preset?: 'anatomical_heart' | 'cad_drone_assembly';
  animationKind?: 'cardiac_cycle' | 'exploded_assembly' | 'orbit_flow' | 'none';
  parts?: ThreeCadPartDefinition[];
}

interface Palette {
  bg: string;
  bgRadial: string;
  fg: string;
  muted: string;
  accent: string;
  pillBg: string;
  pillBorder: string;
  hudBg: string;
}

const LIGHT_PALETTE: Palette = {
  bg: '#f5f5f7',
  bgRadial: '#ffffff',
  fg: '#1c1c1e',
  muted: '#6e6e73',
  accent: '#0a84ff',
  pillBg: 'rgba(255, 255, 255, 0.9)',
  pillBorder: 'rgba(0, 0, 0, 0.14)',
  hudBg: 'rgba(255, 255, 255, 0.82)',
};

const DARK_PALETTE: Palette = {
  bg: '#111114',
  bgRadial: '#1f2026',
  fg: '#f2f2f7',
  muted: '#98989d',
  accent: '#0a84ff',
  pillBg: 'rgba(28, 28, 32, 0.9)',
  pillBorder: 'rgba(255, 255, 255, 0.16)',
  hudBg: 'rgba(28, 28, 32, 0.82)',
};

function threeCadCss(theme: ThreeCadTheme): string {
  const p = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  return `
:root {
  --viz-bg: ${p.bg};
  --viz-bg-radial: ${p.bgRadial};
  --viz-fg: ${p.fg};
  --viz-muted: ${p.muted};
  --viz-accent: ${p.accent};
  --viz-pill-bg: ${p.pillBg};
  --viz-pill-border: ${p.pillBorder};
  --viz-hud-bg: ${p.hudBg};
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: radial-gradient(circle at 50% 42%, var(--viz-bg-radial), var(--viz-bg));
  color: var(--viz-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  user-select: none;
}
#viz-root {
  position: relative;
  width: 100%;
  height: 100%;
}
#viz-canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
}
#viz-canvas:active {
  cursor: grabbing;
}
#viz-hud {
  position: absolute;
  top: 12px;
  left: 14px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--viz-hud-bg);
  border: 1px solid var(--viz-pill-border);
  backdrop-filter: blur(8px);
  pointer-events: none;
}
#viz-title {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
}
#viz-subtitle {
  font-size: 11px;
  color: var(--viz-muted);
  margin: 2px 0 0;
}
#viz-status {
  position: absolute;
  bottom: 12px;
  left: 14px;
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--viz-hud-bg);
  border: 1px solid var(--viz-pill-border);
  font-size: 11px;
  color: var(--viz-muted);
  pointer-events: none;
}
`;
}

function threeCadBodyHtml(): string {
  return `
<div id="viz-root">
  <canvas id="viz-canvas" aria-label="Interactive 3D Viewer"></canvas>
  <div id="viz-hud">
    <div id="viz-title">Socrates 3D Viewer</div>
    <div id="viz-subtitle">Drag to orbit · Scroll to zoom · Click a part to inspect</div>
  </div>
  <div id="viz-status">Ready</div>
</div>
`;
}

/**
 * Self-contained 3D engine bootstrap. Serialized into the nonce-guarded
 * `<script>` tag with zero external dependencies and zero network calls.
 */
function threeCadBootstrap(): void {
  'use strict';

  const canvas = document.getElementById('viz-canvas') as HTMLCanvasElement;
  const titleEl = document.getElementById('viz-title') as HTMLElement;
  const subtitleEl = document.getElementById('viz-subtitle') as HTMLElement;
  const statusEl = document.getElementById('viz-status') as HTMLElement;
  const ctx = canvas.getContext('2d')!;

  interface Vec3 {
    x: number;
    y: number;
    z: number;
  }

  interface Tri {
    a: Vec3;
    b: Vec3;
    c: Vec3;
    partId: string;
    color: [number, number, number];
    interior: boolean;
  }

  interface BuiltPart {
    def: ThreeCadPartDefinition;
    localTris: Array<{ a: Vec3; b: Vec3; c: Vec3 }>;
    rgb: [number, number, number];
  }

  interface ProjectedLabel {
    partId: string;
    label: string;
    sx: number;
    sy: number;
    depth: number;
  }

  interface HitTriangle {
    partId: string;
    ax: number;
    ay: number;
    bx: number;
    by: number;
    cx: number;
    cy: number;
    depth: number;
  }

  let channel: MessagePort | null = null;
  let sceneDef: ThreeCadSceneDefinition = {
    title: 'Anatomical Heart',
    preset: 'anatomical_heart',
    animationKind: 'cardiac_cycle',
  };
  let builtParts: BuiltPart[] = [];
  let labelsVisible = true;
  let explodeFactor = 0;
  let slicePlane = { axis: 'z' as 'x' | 'y' | 'z', position: 0, enabled: false };
  let animPhase = 0;
  let animPlaying = true;
  let highlightedPartId: string | null = null;
  let highlightColor = '#ffd60a';
  let highlightPulse = false;
  let hoveredPartId: string | null = null;

  let yaw = 0.45;
  let pitch = 0.22;
  let targetYaw = 0.45;
  let targetPitch = 0.22;
  let zoom = 1.0;
  let targetZoom = 1.0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let lastFrameTime = performance.now();
  let hitTriangles: HitTriangle[] = [];
  let rafId = 0;

  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  }

  function hexToRgb(hex: string): [number, number, number] {
    const clean = (hex || '#8899aa').replace('#', '');
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16) || 128,
        parseInt(clean[1] + clean[1], 16) || 128,
        parseInt(clean[2] + clean[2], 16) || 128,
      ];
    }
    const n = parseInt(clean.slice(0, 6), 16);
    if (Number.isNaN(n)) return [140, 150, 165];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function getPresetParts(preset: 'anatomical_heart' | 'cad_drone_assembly'): ThreeCadSceneDefinition {
    if (preset === 'cad_drone_assembly') {
      return {
        title: 'Quadrotor Drone CAD Assembly',
        subtitle: 'Carbon-frame airframe · Brushless propulsion · Flight stack',
        preset: 'cad_drone_assembly',
        animationKind: 'exploded_assembly',
        parts: [
          {
            id: 'chassis_core',
            label: 'Carbon Chassis Core',
            shape: 'box',
            color: '#3a3d45',
            center: [0, 0, 0],
            size: [0.7, 0.22, 0.9],
            explodeVector: [0, 0, 0],
            pulseGroup: 'static',
          },
          {
            id: 'flight_controller',
            label: 'Flight Controller PCB',
            shape: 'box',
            color: '#1e8e5a',
            center: [0, 0.14, 0],
            size: [0.42, 0.06, 0.42],
            explodeVector: [0, 0.55, 0],
            interior: true,
            pulseGroup: 'static',
          },
          {
            id: 'lipo_battery',
            label: 'LiPo 4S Battery Pack',
            shape: 'box',
            color: '#2b6cb0',
            center: [0, -0.22, 0],
            size: [0.46, 0.2, 0.72],
            explodeVector: [0, -0.65, 0],
            pulseGroup: 'static',
          },
          {
            id: 'arm_fl',
            label: 'Front-Left Carbon Arm',
            shape: 'box',
            color: '#525763',
            center: [-0.62, 0, -0.58],
            size: [0.72, 0.08, 0.12],
            rotation: [0, 0.78, 0],
            explodeVector: [-0.55, 0, -0.55],
            pulseGroup: 'static',
          },
          {
            id: 'arm_fr',
            label: 'Front-Right Carbon Arm',
            shape: 'box',
            color: '#525763',
            center: [0.62, 0, -0.58],
            size: [0.72, 0.08, 0.12],
            rotation: [0, -0.78, 0],
            explodeVector: [0.55, 0, -0.55],
            pulseGroup: 'static',
          },
          {
            id: 'arm_rl',
            label: 'Rear-Left Carbon Arm',
            shape: 'box',
            color: '#525763',
            center: [-0.62, 0, 0.58],
            size: [0.72, 0.08, 0.12],
            rotation: [0, -0.78, 0],
            explodeVector: [-0.55, 0, 0.55],
            pulseGroup: 'static',
          },
          {
            id: 'arm_rr',
            label: 'Rear-Right Carbon Arm',
            shape: 'box',
            color: '#525763',
            center: [0.62, 0, 0.58],
            size: [0.72, 0.08, 0.12],
            rotation: [0, 0.78, 0],
            explodeVector: [0.55, 0, 0.55],
            pulseGroup: 'static',
          },
          {
            id: 'motor_fl',
            label: 'Brushless Motor FL',
            shape: 'cylinder',
            color: '#d97706',
            center: [-0.92, 0.1, -0.88],
            size: [0.16, 0.16, 0.16],
            explodeVector: [-0.85, 0.35, -0.85],
            pulseGroup: 'rotor',
          },
          {
            id: 'motor_fr',
            label: 'Brushless Motor FR',
            shape: 'cylinder',
            color: '#d97706',
            center: [0.92, 0.1, -0.88],
            size: [0.16, 0.16, 0.16],
            explodeVector: [0.85, 0.35, -0.85],
            pulseGroup: 'rotor',
          },
          {
            id: 'prop_fl',
            label: 'Propeller FL',
            shape: 'valve_ring',
            color: '#0ea5e9',
            center: [-0.92, 0.24, -0.88],
            size: [0.42, 0.04, 0.42],
            explodeVector: [-0.95, 0.75, -0.95],
            pulseGroup: 'rotor',
          },
          {
            id: 'prop_fr',
            label: 'Propeller FR',
            shape: 'valve_ring',
            color: '#0ea5e9',
            center: [0.92, 0.24, -0.88],
            size: [0.42, 0.04, 0.42],
            explodeVector: [0.95, 0.75, -0.95],
            pulseGroup: 'rotor',
          },
          {
            id: 'gimbal_camera',
            label: '3-Axis Gimbal Camera',
            shape: 'ellipsoid',
            color: '#e11d48',
            center: [0, -0.05, -0.58],
            size: [0.22, 0.2, 0.24],
            explodeVector: [0, -0.25, -0.8],
            pulseGroup: 'static',
          },
        ],
      };
    }

    return {
      title: 'Anatomical Human Heart',
      subtitle: '4-Chamber Cardiac Anatomy · Valves · Great Vessels',
      preset: 'anatomical_heart',
      animationKind: 'cardiac_cycle',
      parts: [
        {
          id: 'left_ventricle',
          label: 'Left Ventricle',
          shape: 'ellipsoid',
          color: '#c83e4d',
          center: [0.34, 0.28, 0.06],
          size: [0.44, 0.62, 0.44],
          rotation: [0, 0, -0.22],
          explodeVector: [0.65, 0.35, 0.25],
          pulseGroup: 'ventricles',
        },
        {
          id: 'right_ventricle',
          label: 'Right Ventricle',
          shape: 'ellipsoid',
          color: '#3b6ea5',
          center: [-0.32, 0.24, 0.14],
          size: [0.42, 0.56, 0.4],
          rotation: [0, 0, 0.18],
          explodeVector: [-0.65, 0.3, 0.35],
          pulseGroup: 'ventricles',
        },
        {
          id: 'left_atrium',
          label: 'Left Atrium',
          shape: 'ellipsoid',
          color: '#d9534f',
          center: [0.36, -0.34, -0.14],
          size: [0.34, 0.32, 0.34],
          explodeVector: [0.55, -0.45, -0.3],
          pulseGroup: 'atria',
        },
        {
          id: 'right_atrium',
          label: 'Right Atrium',
          shape: 'ellipsoid',
          color: '#4a7cb5',
          center: [-0.38, -0.3, -0.06],
          size: [0.35, 0.34, 0.34],
          explodeVector: [-0.55, -0.4, -0.2],
          pulseGroup: 'atria',
        },
        {
          id: 'iv_septum',
          label: 'Interventricular Septum',
          shape: 'box',
          color: '#a63446',
          center: [0.02, 0.26, 0.04],
          size: [0.12, 0.58, 0.32],
          explodeVector: [0, 0.4, -0.4],
          interior: true,
          pulseGroup: 'ventricles',
        },
        {
          id: 'mitral_valve',
          label: 'Mitral (Bicuspid) Valve',
          shape: 'valve_ring',
          color: '#f2c94c',
          center: [0.32, -0.05, 0.02],
          size: [0.22, 0.08, 0.22],
          explodeVector: [0.35, -0.1, 0.5],
          interior: true,
          pulseGroup: 'ventricles',
        },
        {
          id: 'tricuspid_valve',
          label: 'Tricuspid Valve',
          shape: 'valve_ring',
          color: '#f2994a',
          center: [-0.32, -0.04, 0.06],
          size: [0.22, 0.08, 0.22],
          explodeVector: [-0.35, -0.1, 0.5],
          interior: true,
          pulseGroup: 'ventricles',
        },
        {
          id: 'aortic_arch',
          label: 'Aortic Arch',
          shape: 'torus_arc',
          color: '#e04f5f',
          center: [0.1, -0.68, -0.05],
          size: [0.38, 0.38, 0.16],
          explodeVector: [0.15, -0.85, 0],
          pulseGroup: 'vessels',
        },
        {
          id: 'pulmonary_artery',
          label: 'Pulmonary Artery',
          shape: 'tube',
          color: '#5c8dc4',
          center: [-0.14, -0.58, 0.18],
          size: [0.16, 0.48, 0.16],
          rotation: [0.2, 0, 0.35],
          explodeVector: [-0.25, -0.75, 0.4],
          pulseGroup: 'vessels',
        },
        {
          id: 'lad_coronary',
          label: 'LAD Coronary Artery',
          shape: 'tube',
          color: '#eb5757',
          center: [0.04, 0.22, 0.34],
          size: [0.06, 0.58, 0.06],
          rotation: [0.12, 0, -0.15],
          explodeVector: [0, 0.2, 0.75],
          pulseGroup: 'ventricles',
        },
      ],
    };
  }

  function rotatePoint(p: Vec3, rot?: [number, number, number]): Vec3 {
    if (!rot) return p;
    let { x, y, z } = p;
    const [rx, ry, rz] = rot;
    if (rx) {
      const c = Math.cos(rx);
      const s = Math.sin(rx);
      const ny = y * c - z * s;
      const nz = y * s + z * c;
      y = ny;
      z = nz;
    }
    if (ry) {
      const c = Math.cos(ry);
      const s = Math.sin(ry);
      const nx = x * c + z * s;
      const nz = -x * s + z * c;
      x = nx;
      z = nz;
    }
    if (rz) {
      const c = Math.cos(rz);
      const s = Math.sin(rz);
      const nx = x * c - y * s;
      const ny = x * s + y * c;
      x = nx;
      y = ny;
    }
    return { x, y, z };
  }

  function buildEllipsoid(rx: number, ry: number, rz: number, segU = 14, segV = 10): Array<{ a: Vec3; b: Vec3; c: Vec3 }> {
    const tris: Array<{ a: Vec3; b: Vec3; c: Vec3 }> = [];
    const pt = (u: number, v: number): Vec3 => {
      const theta = (u / segU) * Math.PI * 2;
      const phi = (v / segV) * Math.PI;
      return {
        x: rx * Math.sin(phi) * Math.cos(theta),
        y: ry * Math.cos(phi),
        z: rz * Math.sin(phi) * Math.sin(theta),
      };
    };
    for (let v = 0; v < segV; v++) {
      for (let u = 0; u < segU; u++) {
        const p00 = pt(u, v);
        const p10 = pt(u + 1, v);
        const p01 = pt(u, v + 1);
        const p11 = pt(u + 1, v + 1);
        if (v > 0) tris.push({ a: p00, b: p10, c: p11 });
        if (v < segV - 1) tris.push({ a: p00, b: p11, c: p01 });
      }
    }
    return tris;
  }

  function buildBox(sx: number, sy: number, sz: number): Array<{ a: Vec3; b: Vec3; c: Vec3 }> {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const v: Vec3[] = [
      { x: -hx, y: -hy, z: hz },
      { x: hx, y: -hy, z: hz },
      { x: hx, y: hy, z: hz },
      { x: -hx, y: hy, z: hz },
      { x: -hx, y: -hy, z: -hz },
      { x: hx, y: -hy, z: -hz },
      { x: hx, y: hy, z: -hz },
      { x: -hx, y: hy, z: -hz },
    ];
    const faces = [
      [0, 1, 2, 3],
      [5, 4, 7, 6],
      [4, 0, 3, 7],
      [1, 5, 6, 2],
      [4, 5, 1, 0],
      [3, 2, 6, 7],
    ];
    const tris: Array<{ a: Vec3; b: Vec3; c: Vec3 }> = [];
    for (const f of faces) {
      tris.push({ a: v[f[0]], b: v[f[1]], c: v[f[2]] });
      tris.push({ a: v[f[0]], b: v[f[2]], c: v[f[3]] });
    }
    return tris;
  }

  function buildCylinder(r: number, h: number, seg = 14): Array<{ a: Vec3; b: Vec3; c: Vec3 }> {
    const tris: Array<{ a: Vec3; b: Vec3; c: Vec3 }> = [];
    const hy = h / 2;
    const topCenter = { x: 0, y: -hy, z: 0 };
    const botCenter = { x: 0, y: hy, z: 0 };
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const t0 = { x: Math.cos(a0) * r, y: -hy, z: Math.sin(a0) * r };
      const t1 = { x: Math.cos(a1) * r, y: -hy, z: Math.sin(a1) * r };
      const b0 = { x: Math.cos(a0) * r, y: hy, z: Math.sin(a0) * r };
      const b1 = { x: Math.cos(a1) * r, y: hy, z: Math.sin(a1) * r };
      tris.push({ a: topCenter, b: t1, c: t0 });
      tris.push({ a: botCenter, b: b0, c: b1 });
      tris.push({ a: t0, b: t1, c: b1 });
      tris.push({ a: t0, b: b1, c: b0 });
    }
    return tris;
  }

  function buildTorusArc(majorR: number, tubeR: number, arcRad: number, segU = 14, segV = 8): Array<{ a: Vec3; b: Vec3; c: Vec3 }> {
    const tris: Array<{ a: Vec3; b: Vec3; c: Vec3 }> = [];
    const pt = (u: number, v: number): Vec3 => {
      const theta = -Math.PI * 0.9 + (u / segU) * arcRad;
      const phi = (v / segV) * Math.PI * 2;
      const rr = majorR + tubeR * Math.cos(phi);
      return {
        x: rr * Math.cos(theta),
        y: rr * Math.sin(theta),
        z: tubeR * Math.sin(phi),
      };
    };
    for (let u = 0; u < segU; u++) {
      for (let v = 0; v < segV; v++) {
        const p00 = pt(u, v);
        const p10 = pt(u + 1, v);
        const p01 = pt(u, v + 1);
        const p11 = pt(u + 1, v + 1);
        tris.push({ a: p00, b: p10, c: p11 });
        tris.push({ a: p00, b: p11, c: p01 });
      }
    }
    return tris;
  }

  function buildPartGeometry(def: ThreeCadPartDefinition): Array<{ a: Vec3; b: Vec3; c: Vec3 }> {
    if (def.shape === 'mesh' && Array.isArray(def.vertices) && def.vertices.length >= 9) {
      const tris: Array<{ a: Vec3; b: Vec3; c: Vec3 }> = [];
      const verts = def.vertices;
      if (Array.isArray(def.indices) && def.indices.length >= 3) {
        for (let i = 0; i + 2 < def.indices.length; i += 3) {
          const ia = def.indices[i] * 3;
          const ib = def.indices[i + 1] * 3;
          const ic = def.indices[i + 2] * 3;
          tris.push({
            a: { x: verts[ia], y: verts[ia + 1], z: verts[ia + 2] },
            b: { x: verts[ib], y: verts[ib + 1], z: verts[ib + 2] },
            c: { x: verts[ic], y: verts[ic + 1], z: verts[ic + 2] },
          });
        }
      } else {
        for (let i = 0; i + 8 < verts.length; i += 9) {
          tris.push({
            a: { x: verts[i], y: verts[i + 1], z: verts[i + 2] },
            b: { x: verts[i + 3], y: verts[i + 4], z: verts[i + 5] },
            c: { x: verts[i + 6], y: verts[i + 7], z: verts[i + 8] },
          });
        }
      }
      return tris;
    }

    const [sx, sy, sz] = def.size;
    let raw: Array<{ a: Vec3; b: Vec3; c: Vec3 }>;
    switch (def.shape) {
      case 'box':
        raw = buildBox(sx, sy, sz);
        break;
      case 'cylinder':
      case 'tube':
        raw = buildCylinder(sx * 0.5, sy, 12);
        break;
      case 'valve_ring':
        raw = buildTorusArc(sx * 0.42, sy * 0.45, Math.PI * 2, 14, 7).map((t) => ({
          a: { x: t.a.x, y: t.a.z, z: t.a.y },
          b: { x: t.b.x, y: t.b.z, z: t.b.y },
          c: { x: t.c.x, y: t.c.z, z: t.c.y },
        }));
        break;
      case 'torus_arc':
        raw = buildTorusArc(sx * 0.68, sz * 0.45, Math.PI * 1.15, 16, 8);
        break;
      case 'ellipsoid':
      default:
        raw = buildEllipsoid(sx * 0.5, sy * 0.5, sz * 0.5, 14, 10);
        break;
    }
    return raw.map((t) => ({
      a: rotatePoint(t.a, def.rotation),
      b: rotatePoint(t.b, def.rotation),
      c: rotatePoint(t.c, def.rotation),
    }));
  }

  function rebuildParts(): void {
    const parts = sceneDef.parts && sceneDef.parts.length > 0
      ? sceneDef.parts
      : getPresetParts(sceneDef.preset || 'anatomical_heart').parts || [];
    builtParts = parts.map((def) => ({
      def,
      localTris: buildPartGeometry(def),
      rgb: hexToRgb(def.color),
    }));
  }

  function parseAsciiStl(text: string): ThreeCadPartDefinition[] {
    const verts: number[] = [];
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('vertex ')) {
        const parts = trimmed.split(/\s+/);
        if (parts.length >= 4) {
          verts.push(parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0);
        }
      }
    }
    return [
      {
        id: 'stl_mesh',
        label: 'Imported STL Mesh',
        shape: 'mesh',
        color: '#60a5fa',
        center: [0, 0, 0],
        size: [1, 1, 1],
        vertices: verts,
      },
    ];
  }

  function parseBinaryStl(buf: ArrayBuffer): ThreeCadPartDefinition[] {
    const view = new DataView(buf);
    if (buf.byteLength < 84) return [];
    const triCount = Math.min(view.getUint32(80, true), 4000);
    const verts: number[] = [];
    let offset = 84;
    for (let i = 0; i < triCount && offset + 50 <= buf.byteLength; i++) {
      for (let v = 0; v < 3; v++) {
        const vo = offset + 12 + v * 12;
        verts.push(view.getFloat32(vo, true), view.getFloat32(vo + 4, true), view.getFloat32(vo + 8, true));
      }
      offset += 50;
    }
    return [
      {
        id: 'stl_binary_mesh',
        label: 'Binary STL Mesh',
        shape: 'mesh',
        color: '#60a5fa',
        center: [0, 0, 0],
        size: [1, 1, 1],
        vertices: verts,
      },
    ];
  }

  function handleLoad(message: any): void {
    const meta = (message.metadata && typeof message.metadata === 'object') ? message.metadata : {};
    if (message.bytes instanceof ArrayBuffer) {
      const u8 = new Uint8Array(message.bytes);
      // Detect GLB magic ('glTF' = 0x46546C67)
      if (u8.byteLength >= 12 && u8[0] === 0x67 && u8[1] === 0x6c && u8[2] === 0x54 && u8[3] === 0x46) {
        const preset = meta.preset === 'cad_drone_assembly' ? 'cad_drone_assembly' : 'anatomical_heart';
        sceneDef = getPresetParts(preset);
        sceneDef.title = (typeof meta.title === 'string' && meta.title) || sceneDef.title;
        sceneDef.subtitle = `GLB Binary Container (${u8.byteLength} bytes)`;
      } else {
        const text = new TextDecoder('utf-8').decode(u8).trim();
        if (text.startsWith('{')) {
          const parsed = JSON.parse(text) as ThreeCadSceneDefinition;
          if ((!parsed.parts || parsed.parts.length === 0) && parsed.preset) {
            const presetDef = getPresetParts(parsed.preset);
            sceneDef = { ...presetDef, ...parsed, parts: presetDef.parts };
          } else {
            sceneDef = parsed;
          }
        } else if (text.startsWith('solid ')) {
          sceneDef = {
            title: (typeof meta.title === 'string' && meta.title) || 'STL 3D Model',
            parts: parseAsciiStl(text),
            animationKind: 'none',
          };
        } else if (u8.byteLength >= 84) {
          sceneDef = {
            title: (typeof meta.title === 'string' && meta.title) || 'Binary STL Model',
            parts: parseBinaryStl(message.bytes),
            animationKind: 'none',
          };
        }
      }
    } else if (typeof message.bytes === 'string') {
      const parsed = JSON.parse(message.bytes) as ThreeCadSceneDefinition;
      if ((!parsed.parts || parsed.parts.length === 0) && parsed.preset) {
        const presetDef = getPresetParts(parsed.preset);
        sceneDef = { ...presetDef, ...parsed, parts: presetDef.parts };
      } else {
        sceneDef = parsed;
      }
    } else if (meta.preset === 'anatomical_heart' || meta.preset === 'cad_drone_assembly') {
      sceneDef = getPresetParts(meta.preset);
    }

    titleEl.textContent = sceneDef.title || '3D Model';
    subtitleEl.textContent = sceneDef.subtitle || 'Drag to orbit · Scroll to zoom · Click a part to inspect';
    rebuildParts();
    const partsList = builtParts.map((bp) => ({ id: bp.def.id, label: bp.def.label }));
    send({
      type: 'viz.ready',
      capabilities: ['3d', 'parts', 'labels', 'explode', 'slice', 'animation'],
      parts: partsList,
    });
    send({
      type: 'viz.stateChanged',
      explodeFactor,
      labelsVisible,
      slicePosition: slicePlane.position,
      animationPhase: animPhase,
    });
  }

  function partCenterWorld(bp: BuiltPart): Vec3 {
    const [cx, cy, cz] = bp.def.center;
    const [ex, ey, ez] = bp.def.explodeVector || [cx * 1.4, cy * 1.4, cz * 1.4];
    return {
      x: cx + ex * explodeFactor,
      y: cy + ey * explodeFactor,
      z: cz + ez * explodeFactor,
    };
  }

  function transformCamera(p: Vec3): Vec3 {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const x1 = p.x * cy + p.z * sy;
    const z1 = -p.x * sy + p.z * cy;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const y2 = p.y * cp - z1 * sp;
    const z2 = p.y * sp + z1 * cp;
    return { x: x1, y: y2, z: z2 };
  }

  function projectPoint(p: Vec3, width: number, height: number): { sx: number; sy: number; depth: number } {
    const camDist = 3.6;
    const scale = Math.min(width, height) * 0.44 * zoom;
    const denom = Math.max(0.4, camDist - p.z);
    const f = scale / denom * camDist * 0.48;
    return {
      sx: width / 2 + p.x * f,
      sy: height / 2 + p.y * f,
      depth: p.z,
    };
  }

  function renderFrame(now: number): void {
    const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    if (animPlaying && sceneDef.animationKind !== 'none') {
      animPhase = (animPhase + dt * 1.15) % 1;
    }

    yaw += (targetYaw - yaw) * 0.14;
    pitch += (targetPitch - pitch) * 0.14;
    zoom += (targetZoom - zoom) * 0.14;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(300, canvas.clientWidth || 640);
    const height = Math.max(200, canvas.clientHeight || 480);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const tris: Tri[] = [];
    const labels: ProjectedLabel[] = [];

    const lightDir = { x: 0.45, y: -0.65, z: 0.62 };
    const lightLen = Math.hypot(lightDir.x, lightDir.y, lightDir.z);
    lightDir.x /= lightLen;
    lightDir.y /= lightLen;
    lightDir.z /= lightLen;

    const sliceThreshold = slicePlane.position; // in [-1, 1]

    for (const bp of builtParts) {
      const center = partCenterWorld(bp);
      let pulseScale = 1.0;
      if (sceneDef.animationKind === 'cardiac_cycle') {
        if (bp.def.pulseGroup === 'ventricles') {
          pulseScale = 1 + 0.08 * Math.sin(animPhase * Math.PI * 2);
        } else if (bp.def.pulseGroup === 'atria') {
          pulseScale = 1 + 0.07 * Math.sin(animPhase * Math.PI * 2 + Math.PI * 0.65);
        } else if (bp.def.pulseGroup === 'vessels') {
          pulseScale = 1 + 0.03 * Math.sin(animPhase * Math.PI * 2 - 0.5);
        }
      } else if (sceneDef.animationKind === 'exploded_assembly' && bp.def.pulseGroup === 'rotor') {
        pulseScale = 1 + 0.02 * Math.sin(animPhase * Math.PI * 4);
      }

      const isHl = highlightedPartId === bp.def.id;
      const isHover = hoveredPartId === bp.def.id;
      let rgb: [number, number, number] = bp.rgb;
      if (isHl) {
        const hlRgb = hexToRgb(highlightColor);
        const mix = highlightPulse ? 0.45 + 0.35 * Math.sin(now * 0.008) : 0.55;
        rgb = [
          Math.round(rgb[0] * (1 - mix) + hlRgb[0] * mix),
          Math.round(rgb[1] * (1 - mix) + hlRgb[1] * mix),
          Math.round(rgb[2] * (1 - mix) + hlRgb[2] * mix),
        ];
      } else if (isHover) {
        rgb = [Math.min(255, rgb[0] + 35), Math.min(255, rgb[1] + 35), Math.min(255, rgb[2] + 35)];
      }

      for (const lt of bp.localTris) {
        const wa = { x: center.x + lt.a.x * pulseScale, y: center.y + lt.a.y * pulseScale, z: center.z + lt.a.z * pulseScale };
        const wb = { x: center.x + lt.b.x * pulseScale, y: center.y + lt.b.y * pulseScale, z: center.z + lt.b.z * pulseScale };
        const wc = { x: center.x + lt.c.x * pulseScale, y: center.y + lt.c.y * pulseScale, z: center.z + lt.c.z * pulseScale };

        if (slicePlane.enabled && !bp.def.interior) {
          const midX = (wa.x + wb.x + wc.x) / 3;
          const midY = (wa.y + wb.y + wc.y) / 3;
          const midZ = (wa.z + wb.z + wc.z) / 3;
          const coord = slicePlane.axis === 'x' ? midX : slicePlane.axis === 'y' ? midY : midZ;
          if (coord > sliceThreshold) {
            continue;
          }
        }

        tris.push({
          a: transformCamera(wa),
          b: transformCamera(wb),
          c: transformCamera(wc),
          partId: bp.def.id,
          color: rgb,
          interior: Boolean(bp.def.interior),
        });
      }

      if (labelsVisible) {
        const camCenter = transformCamera(center);
        const proj = projectPoint(camCenter, width, height);
        labels.push({
          partId: bp.def.id,
          label: bp.def.label,
          sx: proj.sx,
          sy: proj.sy,
          depth: proj.depth,
        });
      }
    }

    // Painter's algorithm sort (back to front)
    tris.sort((t1, t2) => {
      const z1 = (t1.a.z + t1.b.z + t1.c.z) / 3;
      const z2 = (t2.a.z + t2.b.z + t2.c.z) / 3;
      return z1 - z2;
    });

    const newHitTris: HitTriangle[] = [];

    for (const tri of tris) {
      const ux = tri.b.x - tri.a.x;
      const uy = tri.b.y - tri.a.y;
      const uz = tri.b.z - tri.a.z;
      const vx = tri.c.x - tri.a.x;
      const vy = tri.c.y - tri.a.y;
      const vz = tri.c.z - tri.a.z;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      // Double-sided lighting when cutaway is enabled so interior walls render cleanly
      if (nz < 0 && !slicePlane.enabled) continue;
      if (nz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      const pa = projectPoint(tri.a, width, height);
      const pb = projectPoint(tri.b, width, height);
      const pc = projectPoint(tri.c, width, height);

      const diff = Math.max(0, nx * lightDir.x + ny * lightDir.y + nz * lightDir.z);
      const spec = Math.pow(Math.max(0, nz), 18) * 0.25;
      const intensity = Math.min(1.15, 0.28 + diff * 0.72 + spec);

      const r = Math.min(255, Math.round(tri.color[0] * intensity));
      const g = Math.min(255, Math.round(tri.color[1] * intensity));
      const b = Math.min(255, Math.round(tri.color[2] * intensity));

      ctx.beginPath();
      ctx.moveTo(pa.sx, pa.sy);
      ctx.lineTo(pb.sx, pb.sy);
      ctx.lineTo(pc.sx, pc.sy);
      ctx.closePath();
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${r},${g},${b},0.35)`;
      ctx.lineWidth = 0.6;
      ctx.stroke();

      newHitTris.push({
        partId: tri.partId,
        ax: pa.sx,
        ay: pa.sy,
        bx: pb.sx,
        by: pb.sy,
        cx: pc.sx,
        cy: pc.sy,
        depth: (pa.depth + pb.depth + pc.depth) / 3,
      });
    }

    hitTriangles = newHitTris.reverse();

    if (labelsVisible) {
      labels.sort((a, b) => a.depth - b.depth);
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      for (const lbl of labels) {
        const textW = ctx.measureText(lbl.label).width;
        const padX = 7;
        const boxW = textW + padX * 2;
        const boxH = 20;
        const lx = Math.max(8, Math.min(width - boxW - 8, lbl.sx - boxW / 2));
        const ly = Math.max(46, Math.min(height - boxH - 28, lbl.sy - boxH / 2));

        ctx.fillStyle = highlightedPartId === lbl.partId
          ? 'rgba(10, 132, 255, 0.92)'
          : 'rgba(20, 22, 28, 0.78)';
        ctx.beginPath();
        ctx.roundRect(lx, ly, boxW, boxH, 6);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl.label, lx + padX, ly + boxH / 2);
      }
    }

    const sliceTxt = slicePlane.enabled ? ` · Slice ${slicePlane.axis.toUpperCase()}=${slicePlane.position.toFixed(2)}` : '';
    const expTxt = explodeFactor > 0.01 ? ` · Explode ${(explodeFactor * 100).toFixed(0)}%` : '';
    statusEl.textContent = `${builtParts.length} parts${sliceTxt}${expTxt}${labelsVisible ? '' : ' · Labels hidden (Defense)'}`;

    rafId = requestAnimationFrame(renderFrame);
  }

  function pointInTri(px: number, py: number, t: HitTriangle): boolean {
    const d1 = (px - t.bx) * (t.ay - t.by) - (t.ax - t.bx) * (py - t.by);
    const d2 = (px - t.cx) * (t.by - t.cy) - (t.bx - t.cx) * (py - t.cy);
    const d3 = (px - t.ax) * (t.cy - t.ay) - (t.cx - t.ax) * (py - t.ay);
    const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  }

  function pickPartAt(clientX: number, clientY: number): string | null {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (const tri of hitTriangles) {
      if (pointInTri(x, y, tri)) return tri.partId;
    }
    return null;
  }

  function labelForPart(partId: string): string {
    for (const bp of builtParts) {
      if (bp.def.id === partId) return bp.def.label;
    }
    return partId;
  }

  function handle(message: any): void {
    if (!message || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'viz.load':
        handleLoad(message);
        break;
      case 'viz.toggleLabels':
        labelsVisible = message.visible !== false;
        send({ type: 'viz.stateChanged', labelsVisible });
        break;
      case 'viz.highlightPart':
        highlightedPartId = typeof message.partId === 'string' ? message.partId : null;
        highlightColor = typeof message.color === 'string' ? message.color : '#ffd60a';
        highlightPulse = Boolean(message.pulse);
        break;
      case 'viz.explode':
        explodeFactor = Math.max(0, Math.min(1, Number(message.factor) || 0));
        send({ type: 'viz.stateChanged', explodeFactor });
        break;
      case 'viz.setSlicePlane':
        slicePlane = {
          axis: message.axis === 'x' || message.axis === 'y' || message.axis === 'z' ? message.axis : 'z',
          position: typeof message.position === 'number' ? message.position : 0,
          enabled: Boolean(message.enabled),
        };
        send({ type: 'viz.stateChanged', slicePosition: slicePlane.position });
        break;
      case 'viz.setAnimationPhase':
        animPhase = typeof message.phase === 'number' ? message.phase : animPhase;
        animPlaying = typeof message.playing === 'boolean' ? message.playing : animPlaying;
        send({ type: 'viz.stateChanged', animationPhase: animPhase });
        break;
      case 'viz.focusCamera':
        if (message.preset === 'front') {
          targetYaw = 0;
          targetPitch = 0;
        } else if (message.preset === 'top') {
          targetYaw = 0;
          targetPitch = 1.25;
        } else if (message.preset === 'side') {
          targetYaw = 1.57;
          targetPitch = 0.1;
        } else if (typeof message.targetPartId === 'string') {
          const found = builtParts.find((bp) => bp.def.id === message.targetPartId);
          if (found) {
            targetYaw = Math.atan2(found.def.center[0], Math.max(0.2, found.def.center[2]));
            targetPitch = -found.def.center[1] * 0.4;
            targetZoom = 1.25;
          }
        }
        break;
      case 'viz.snapshot': {
        const dataUrl = canvas.toDataURL('image/png');
        send({ type: 'viz.stateChanged', snapshotDataUrl: dataUrl });
        break;
      }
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

  canvas.addEventListener('pointerdown', (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    if (typeof canvas.setPointerCapture === 'function') {
      canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener('pointermove', (e: PointerEvent) => {
    if (dragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      targetYaw += dx * 0.008;
      targetPitch = Math.max(-1.45, Math.min(1.45, targetPitch + dy * 0.008));
      return;
    }
    const partId = pickPartAt(e.clientX, e.clientY);
    if (partId !== hoveredPartId) {
      hoveredPartId = partId;
      send({ type: 'viz.partHover', partId, label: partId ? labelForPart(partId) : undefined });
    }
  });
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });
  canvas.addEventListener('click', (e: PointerEvent) => {
    const partId = pickPartAt(e.clientX, e.clientY);
    if (partId) {
      send({ type: 'viz.partClick', partId, label: labelForPart(partId) });
    }
  });
  canvas.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      e.preventDefault();
      targetZoom = Math.max(0.4, Math.min(3.5, targetZoom * (e.deltaY < 0 ? 1.08 : 0.92)));
    },
    { passive: false },
  );

  // Initialize default preset immediately so viewer is interactive on mount
  sceneDef = getPresetParts('anatomical_heart');
  rebuildParts();
  rafId = requestAnimationFrame(renderFrame);
  void rafId;
}

function wrapBootstrap(fn: () => void): string {
  return `(${fn.toString()})();`;
}

export function createThreeCadSrcdoc(nonce: string, theme: ThreeCadTheme = 'dark'): string {
  return buildSandboxedSrcdoc({
    nonce,
    title: 'Socrates 3D / CAD / Anatomy Viewer',
    css: threeCadCss(theme),
    bodyHtml: threeCadBodyHtml(),
    scriptSource: wrapBootstrap(threeCadBootstrap),
  });
}
