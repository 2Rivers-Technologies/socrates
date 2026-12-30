import type * as THREE from 'three';
import type { TelemetryChannel, TelemetryPresetId } from '../plugins/three-telemetry.js';

export type TelemetryPreset = TelemetryPresetId;
export type {
  TelemetryChannel,
  TelemetryPhaseMarker,
  TelemetryPresetId,
  TelemetryWaveformKind,
} from '../plugins/three-telemetry.js';

export type RenderMode = 'studio' | 'xray' | 'wireframe';
export type BackdropTheme = 'dark' | 'light';
export type SliceAxis = 'x' | 'y' | 'z';
export type ScenePreset = 'anatomical_heart' | 'cad_drone_assembly' | 'four_stroke_engine';
export type AnimationKind =
  | 'cardiac_cycle'
  | 'exploded_assembly'
  | 'engine_cycle'
  | 'orbit_flow'
  | 'none';

export interface ScenePartMeta {
  id: string;
  label: string;
  shape?: string;
  color?: string;
  center?: [number, number, number];
  size?: [number, number, number];
  rotation?: [number, number, number];
  explodeVector?: [number, number, number];
  description?: string;
  interior?: boolean;
  pulseGroup?: 'atria' | 'ventricles' | 'vessels' | 'rotor' | 'static' | 'valve_av' | 'valve_semi';
  vertices?: number[];
  indices?: number[];
}

export interface ScenePayload {
  title: string;
  subtitle?: string;
  preset?: ScenePreset;
  animationKind?: AnimationKind;
  cutawayEnabled?: boolean;
  parts?: ScenePartMeta[];
  /** Optional synced left-side telemetry preset id (auto-resolves for heart / drone). */
  telemetryPreset?: TelemetryPreset;
  /** Optional explicit telemetry channel definitions (override preset channels). */
  telemetryChannels?: TelemetryChannel[];
}

export interface ManagedPart {
  id: string;
  label: string;
  color: string;
  description: string;
  interior: boolean;
  pulseGroup: 'atria' | 'ventricles' | 'vessels' | 'rotor' | 'static' | 'valve_av' | 'valve_semi';
  group: THREE.Group;
  basePosition: THREE.Vector3;
  explodeVector: THREE.Vector3;
  anchorLocal: THREE.Vector3;
  meshes: THREE.Mesh[];
  wireOverlays: THREE.LineSegments[];
  originalMaterials: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
  /** Optional custom per-frame animation hook (e.g. valve leaflets, spinning props, 4-stroke kinematics). */
  animate?: (phase: number, dt: number, elapsed: number) => void;
}

export interface BuiltScene {
  root: THREE.Group;
  parts: ManagedPart[];
  defaultCameraPos: THREE.Vector3;
  defaultTarget: THREE.Vector3;
  animationKind: AnimationKind;
  sliceRadius: number;
  floorY?: number;
  /** Optional warm subsurface backlight color (used for living organic tissue). */
  subsurfaceTint?: number;
}

export function normalizePartKey(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}
