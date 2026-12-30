/**
 * @socrates/contracts — Shared TypeScript contracts for Socrates.
 * Zero runtime dependencies; defines canonical boundaries across Core Engine,
 * Provider Router, Pedagogical State Machines, Visualizer Sandbox RPC, and Electron UI.
 */

// ============================================================================
// 1. AI Provider Slots & Traffic-Light Burn Tiers
// ============================================================================
export type ProviderRoleSlot =
  | 'tutor_reasoning'
  | 'fast_inline'
  | 'course_builder'
  | 'image_gen'
  | 'video_gen'
  | 'live_voice'
  | 'stt';

export type BurnTier = 'green' | 'amber' | 'red';

export type FallbackTier =
  | 'primary_cloud'
  | 'secondary_cheap_api'
  | 'opt_in_local_llm'
  | 'zero_ai_offline';

export interface ProviderModelRef {
  providerId: string;
  modelId: string;
  displayName: string;
  burnTier: BurnTier;
  supportsWebGrounding?: boolean;
  estimatedInputUsdPer1M?: number;
  estimatedOutputUsdPer1M?: number;
}

export interface RoleSlotConfig {
  slot: ProviderRoleSlot;
  fallbackChain: ProviderModelRef[];
  customSystemPrompt?: string;
}

// ============================================================================
// 2. Knowledge Graph & Source-Grounding Contracts
// ============================================================================
export type VerificationStatus = 'verified_source' | 'human_confirmed' | 'unverified';
export type MasteryLevel = 0 | 1 | 2 | 3 | 4 | 5;
export type PropositionKind = 'fact' | 'reasoning_chain' | 'misconception' | 'procedure';

export interface SourceSpanCitation {
  sourceId: string;
  locator: string;
  excerpt: string; // Single contiguous span (no "..." concatenation)
  matchScore: number; // Must be >= 0.85 for auto 'verified_source'
}

// ============================================================================
// 3. Shareable Course Core Manifest (Hard Privacy Boundary)
// ============================================================================
export interface CourseLessonEntry {
  lessonUuid: string; // Immutable UUID (Carbon #11 — survives filename renames)
  order: number;
  title: string;
  relativePath: string; // e.g. 'lessons/01-cardiac-cycle.md'
  conceptIds: string[];
}

export interface CoursePackageManifest {
  schemaVersion: '1.0.0';
  courseUuid: string;
  slug: string;
  title: string;
  domain: string;
  contentVersion: string; // semver
  licence: string;
  authors: string[];
  lessons: CourseLessonEntry[];
}

// ============================================================================
// 4. Deterministic Pedagogical Turn Schemas
// ============================================================================
export interface SocraticTutorTurn {
  question: string;
  targetSubskillId: string;
  verdictOnPrior?: 'pass' | 'partial' | 'miss';
  hintGiven: false; // Schema enforces strict Socratic turn-taking
  explanation?: string; // Unlocked by state machine ONLY after consecutiveMisses >= 2
  devilsAdvocateChallenge?: boolean;
}

// ============================================================================
// 5. Universal Visualizer Plugin RPC (MessageChannelMain Zero-Copy ArrayBuffers)
// ============================================================================
export type VisualizerCapability =
  | 'labels'
  | 'explode'
  | 'steps'
  | '3d'
  | 'parts'
  | 'slice'
  | 'animation'
  | 'code_exec';

export interface VisualizerHostToPlugin {
  'viz.load': {
    mimeType: string;
    bytes: ArrayBuffer;
    metadata: Record<string, unknown>;
    theme: 'light' | 'dark';
  };
  'viz.toggleLabels': { visible: boolean; partIds?: string[] };
  'viz.highlightPart': { partId: string; color?: string; pulse?: boolean };
  'viz.explode': { factor: number };
  'viz.setSlicePlane': { axis: 'x' | 'y' | 'z'; position: number; enabled: boolean };
  'viz.setAnimationPhase': { phase: number; playing: boolean };
  'viz.setStep': { stepIndex: number };
  'viz.focusCamera': { targetPartId?: string; preset?: string };
  'viz.setRenderMode'?: { mode: 'studio' | 'xray' | 'wireframe' };
  'viz.setBackdrop'?: { theme: 'dark' | 'light' };
  'viz.isolatePart'?: { partId: string | null };
  'viz.snapshot': { width: number; height: number };
  'code.run': {
    language: 'python' | 'c' | 'cpp' | 'sql' | 'javascript';
    code: string;
    stdin?: string;
    predictedOutput?: string;
    timeoutMs?: number;
  };
}

export interface VisualizerPluginToHost {
  'viz.ready': {
    capabilities: VisualizerCapability[];
    parts: { id: string; label: string; color?: string; description?: string; interior?: boolean }[];
  };
  'viz.partHover': { partId: string | null; label?: string };
  'viz.partClick': { partId: string; label: string; description?: string };
  'viz.stateChanged': {
    stepIndex?: number;
    explodeFactor?: number;
    labelsVisible?: boolean;
    slicePosition?: number;
    animationPhase?: number;
    animPhase?: number;
    renderMode?: 'studio' | 'xray' | 'wireframe';
    backdrop?: 'dark' | 'light';
    isolatedPartId?: string | null;
    snapshotDataUrl?: string;
  };
  'code.runResult': {
    ok: boolean;
    exitCode: number;
    stdout: string;
    stderr: string;
    durationMs: number;
    timedOut?: boolean;
    predictionMatched?: boolean | null;
  };
}

export * from './ipc.js';
export * from './m1.js';
export * from './m2.js';
export * from './wave2.js';
