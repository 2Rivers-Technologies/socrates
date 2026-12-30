/**
 * @socrates/visualizers-sdk — deterministic 3D telemetry waveform engine &
 * 3D "Point to the Part" interactive quiz grading.
 *
 * Zero AI, zero network: every waveform is pure closed-form math (or piecewise
 * linear keyframes) synced to the 3D scene's `animationPhase` 0→1, and every
 * quiz answer is graded by deterministic normalized part-id matching.
 */

export type TelemetryWaveformKind =
  | 'ecg_lead_ii'
  | 'lv_pressure_mmhg'
  | 'aortic_pressure_mmhg'
  | 'lv_volume_ml'
  | 'wing_g_force'
  | 'wing_lift_n'
  | 'pitch_torque_nm'
  | 'custom_keyframes';

export interface TelemetryPhaseMarker {
  phase: number;
  label: string;
  color?: string;
}

export interface TelemetryChannel {
  id: string;
  label: string;
  unit: string;
  color: string;
  min: number;
  max: number;
  waveform: TelemetryWaveformKind;
  keyframes?: Array<{ phase: number; value: number }>;
  phaseMarkers?: TelemetryPhaseMarker[];
}

export type TelemetryPresetId = 'heart_ecg_wiggers' | 'drone_wind_gust';

export interface TelemetryPresetDefinition {
  title: string;
  subtitle: string;
  phaseLabels: TelemetryPhaseMarker[];
  channels: TelemetryChannel[];
}

export const TELEMETRY_PRESETS: Record<TelemetryPresetId, TelemetryPresetDefinition> = {
  heart_ecg_wiggers: {
    title: 'Wiggers Cardiac Cycle',
    subtitle: 'ECG Lead II · LV Pressure · LV Volume — synced to the 3D cardiac beat',
    phaseLabels: [
      { phase: 0.12, label: 'P (Atrial Kick)', color: '#34d399' },
      { phase: 0.24, label: 'S1 (Mitral Close)', color: '#f87171' },
      { phase: 0.38, label: 'Systolic Ejection', color: '#fb923c' },
      { phase: 0.54, label: 'S2 (Aortic Close)', color: '#38bdf8' },
      { phase: 0.78, label: 'Diastolic Filling', color: '#a78bfa' },
    ],
    channels: [
      {
        id: 'ecg_lead_ii',
        label: 'ECG Lead II',
        unit: 'mV',
        color: '#34d399',
        min: -0.4,
        max: 1.4,
        waveform: 'ecg_lead_ii',
        phaseMarkers: [
          { phase: 0.125, label: 'P Wave', color: '#34d399' },
          { phase: 0.205, label: 'Q', color: '#34d399' },
          { phase: 0.232, label: 'R', color: '#34d399' },
          { phase: 0.262, label: 'S', color: '#34d399' },
          { phase: 0.565, label: 'T Wave', color: '#34d399' },
        ],
      },
      {
        id: 'lv_pressure',
        label: 'LV Pressure (Wiggers)',
        unit: 'mmHg',
        color: '#f87171',
        min: 0,
        max: 135,
        waveform: 'lv_pressure_mmhg',
        phaseMarkers: [
          { phase: 0.24, label: 'Aortic Opens', color: '#f87171' },
          { phase: 0.38, label: 'Peak Systole', color: '#f87171' },
          { phase: 0.54, label: 'Aortic Closes', color: '#f87171' },
        ],
      },
      {
        id: 'lv_volume',
        label: 'LV Volume (Wiggers)',
        unit: 'mL',
        color: '#38bdf8',
        min: 45,
        max: 135,
        waveform: 'lv_volume_ml',
        phaseMarkers: [
          { phase: 0.14, label: 'EDV (Atrial Kick)', color: '#38bdf8' },
          { phase: 0.52, label: 'ESV', color: '#38bdf8' },
        ],
      },
    ],
  },
  drone_wind_gust: {
    title: 'Fixed-Wing UAV Gust Response',
    subtitle: 'Wing G-Force · Net Wing Lift · Pitch Torque PID — synced to the drone telemetry loop',
    phaseLabels: [
      { phase: 0.05, label: 'Level Cruise', color: '#94a3b8' },
      { phase: 0.16, label: 'Gust Onset', color: '#f59e0b' },
      { phase: 0.43, label: 'Peak Load', color: '#ef4444' },
      { phase: 0.62, label: 'PID Recovery', color: '#a78bfa' },
      { phase: 0.9, label: 'Stabilized', color: '#34d399' },
    ],
    channels: [
      {
        id: 'wing_g_force',
        label: 'Wing G-Force',
        unit: 'G',
        color: '#f59e0b',
        min: 0.5,
        max: 3.5,
        waveform: 'wing_g_force',
        phaseMarkers: [
          { phase: 0.16, label: 'Gust Onset', color: '#f59e0b' },
          { phase: 0.43, label: 'Peak 2.8G', color: '#ef4444' },
          { phase: 0.9, label: '1.0G Trim', color: '#34d399' },
        ],
      },
      {
        id: 'wing_lift',
        label: 'Net Wing Lift',
        unit: 'N',
        color: '#38bdf8',
        min: 10,
        max: 70,
        waveform: 'wing_lift_n',
        phaseMarkers: [
          { phase: 0.05, label: 'Cruise 24N', color: '#38bdf8' },
          { phase: 0.43, label: 'Peak 64N', color: '#ef4444' },
        ],
      },
      {
        id: 'pitch_torque',
        label: 'Pitch Torque (PID)',
        unit: 'N·m',
        color: '#a78bfa',
        min: -4,
        max: 4,
        waveform: 'pitch_torque_nm',
        phaseMarkers: [
          { phase: 0.3, label: 'Nose-Up Gust', color: '#f59e0b' },
          { phase: 0.42, label: 'Elevator Counter-Torque', color: '#a78bfa' },
        ],
      },
    ],
  },
};

// ============================================================================
// Pure deterministic math helpers
// ============================================================================

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function wrapPhase01(phase01: number): number {
  if (!Number.isFinite(phase01)) return 0;
  const wrapped = phase01 % 1;
  return wrapped < 0 ? wrapped + 1 : wrapped;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

type Keyframe = { phase: number; value: number };
type KeyframeInterp = 'linear' | 'smooth';

/**
 * Evaluates a cyclic keyframe track on phase [0, 1). Segments are linearly (or
 * smoothly) interpolated, including the wrap-around segment from the last
 * keyframe back to the first keyframe of the next cycle.
 */
function normalizeKeyPhase(phase: number): number {
  if (!Number.isFinite(phase)) return 0;
  // Preserve an explicit cycle-end keyframe at phase === 1.
  if (phase === 1) return 1;
  return wrapPhase01(phase);
}

function evalKeyframeTrack(
  keyframes: Keyframe[] | undefined,
  phase: number,
  interpolation: KeyframeInterp,
  fallback = 0,
): number {
  if (!keyframes || keyframes.length === 0) return fallback;
  const sorted = keyframes
    .filter((k) => Number.isFinite(k.phase) && Number.isFinite(k.value))
    .map((k) => ({ phase: normalizeKeyPhase(k.phase), value: k.value }))
    .sort((a, b) => a.phase - b.phase);
  if (sorted.length === 0) return fallback;
  if (sorted.length === 1) return sorted[0].value;

  // Remove duplicate-phase points (last wins deterministically).
  const unique: Keyframe[] = [];
  for (const k of sorted) {
    if (unique.length > 0 && Math.abs(unique[unique.length - 1].phase - k.phase) < 1e-9) {
      unique[unique.length - 1] = k;
    } else {
      unique.push(k);
    }
  }
  if (unique.length === 1) return unique[0].value;

  const p = wrapPhase01(phase);
  const ease = (t: number): number =>
    interpolation === 'smooth' ? smoothstep(t) : clamp(t, 0, 1);

  for (let i = 0; i < unique.length; i += 1) {
    const a = unique[i];
    const b =
      i < unique.length - 1
        ? unique[i + 1]
        : { phase: unique[0].phase + 1, value: unique[0].value };
    const start = a.phase;
    const end = b.phase;
    const localPhase = p < unique[0].phase && i === unique.length - 1 ? p + 1 : p;
    if (localPhase >= start && localPhase <= end) {
      const span = end - start;
      const t = span <= 1e-9 ? 1 : (localPhase - start) / span;
      return lerp(a.value, b.value, ease(t));
    }
  }

  // Fallback: phase lies before the first keyframe and didn't match wrap loop.
  const first = unique[0];
  const last = unique[unique.length - 1];
  const wrapEnd = first.phase + 1;
  const t =
    (p + (p < first.phase ? 1 : 0) - last.phase) /
    Math.max(1e-9, wrapEnd - last.phase);
  return lerp(last.value, first.value, ease(t));
}

/** Realistic ECG Lead II morphology: P, Q, R, S, ST segment, T wave. */
function evalEcgLeadII(p: number): number {
  const bump = (center: number, width: number, amplitude: number): number => {
    const d = (p - center) / width;
    return amplitude * Math.exp(-0.5 * d * d);
  };
  const pWave = bump(0.125, 0.022, 0.13);
  const qDip = bump(0.205, 0.009, -0.12);
  const rSpike = bump(0.232, 0.0095, 1.22);
  const sDip = bump(0.262, 0.011, -0.28);
  const stSegment = bump(0.36, 0.07, 0.028);
  const tWave = bump(0.565, 0.038, 0.3);
  return pWave + qDip + rSpike + sDip + stSegment + tWave;
}

const LV_PRESSURE_KEYFRAMES: Keyframe[] = [
  { phase: 0.0, value: 8 },
  { phase: 0.08, value: 9 },
  { phase: 0.12, value: 10.5 },
  { phase: 0.16, value: 8.5 },
  { phase: 0.22, value: 8 },
  { phase: 0.24, value: 12 },
  { phase: 0.255, value: 38 },
  { phase: 0.27, value: 74 },
  { phase: 0.285, value: 100 },
  { phase: 0.3, value: 112 },
  { phase: 0.34, value: 120 },
  { phase: 0.38, value: 122 },
  { phase: 0.42, value: 118 },
  { phase: 0.46, value: 106 },
  { phase: 0.5, value: 82 },
  { phase: 0.525, value: 50 },
  { phase: 0.54, value: 24 },
  { phase: 0.555, value: 12 },
  { phase: 0.58, value: 8 },
  { phase: 0.64, value: 7 },
  { phase: 0.75, value: 5 },
  { phase: 0.86, value: 5.5 },
  { phase: 0.94, value: 7 },
  { phase: 1.0, value: 8 },
];

const AORTIC_PRESSURE_KEYFRAMES: Keyframe[] = [
  { phase: 0.0, value: 80 },
  { phase: 0.1, value: 79 },
  { phase: 0.2, value: 78 },
  { phase: 0.24, value: 78 },
  { phase: 0.27, value: 95 },
  { phase: 0.3, value: 110 },
  { phase: 0.34, value: 118 },
  { phase: 0.38, value: 121 },
  { phase: 0.42, value: 118 },
  { phase: 0.46, value: 112 },
  { phase: 0.5, value: 100 },
  { phase: 0.52, value: 94 },
  { phase: 0.535, value: 86 },
  { phase: 0.545, value: 92 },
  { phase: 0.57, value: 88 },
  { phase: 0.65, value: 82 },
  { phase: 0.8, value: 79 },
  { phase: 1.0, value: 80 },
];

const LV_VOLUME_KEYFRAMES: Keyframe[] = [
  { phase: 0.0, value: 116 },
  { phase: 0.06, value: 112 },
  { phase: 0.1, value: 111 },
  { phase: 0.14, value: 120 },
  { phase: 0.18, value: 119 },
  { phase: 0.22, value: 116 },
  { phase: 0.25, value: 110 },
  { phase: 0.28, value: 100 },
  { phase: 0.32, value: 86 },
  { phase: 0.36, value: 74 },
  { phase: 0.4, value: 64 },
  { phase: 0.44, value: 57 },
  { phase: 0.48, value: 52 },
  { phase: 0.52, value: 50 },
  { phase: 0.55, value: 52 },
  { phase: 0.58, value: 58 },
  { phase: 0.62, value: 68 },
  { phase: 0.66, value: 82 },
  { phase: 0.7, value: 96 },
  { phase: 0.74, value: 108 },
  { phase: 0.78, value: 116 },
  { phase: 0.84, value: 119 },
  { phase: 0.9, value: 118 },
  { phase: 0.94, value: 114 },
  { phase: 0.96, value: 112 },
  { phase: 1.0, value: 116 },
];

function evalWingGForce(p: number): number {
  if (p < 0.12) return 1.0;
  if (p < 0.35) return lerp(1.0, 1.6, smoothstep((p - 0.12) / 0.23));
  if (p <= 0.5) {
    const peakPhase = 0.43;
    if (p < peakPhase) return lerp(1.6, 2.8, smoothstep((p - 0.35) / (peakPhase - 0.35)));
    return lerp(2.8, 2.65, smoothstep((p - peakPhase) / (0.5 - peakPhase)));
  }
  const t = (p - 0.5) / 0.5;
  const decay = Math.exp(-8 * t);
  const osc = Math.cos(2 * Math.PI * 2.5 * t);
  return 1.0 + 1.65 * decay * osc;
}

function evalWingLiftN(p: number): number {
  if (p < 0.12) return 24;
  if (p < 0.35) return lerp(24, 38, smoothstep((p - 0.12) / 0.23));
  if (p <= 0.5) {
    const peakPhase = 0.43;
    if (p < peakPhase) return lerp(38, 64, smoothstep((p - 0.35) / (peakPhase - 0.35)));
    return lerp(64, 61, smoothstep((p - peakPhase) / (0.5 - peakPhase)));
  }
  const t = (p - 0.5) / 0.5;
  const decay = Math.exp(-8 * t);
  const osc = Math.cos(2 * Math.PI * 2.5 * t);
  return 24 + 37 * decay * osc;
}

function evalPitchTorqueNm(p: number): number {
  if (p < 0.12) return 0;
  if (p < 0.3) return lerp(0, 3.2, smoothstep((p - 0.12) / 0.18));
  if (p < 0.42) return lerp(3.2, -2.4, smoothstep((p - 0.3) / 0.12));
  const t = (p - 0.42) / 0.58;
  const decay = Math.exp(-5.5 * t);
  const osc = Math.cos(2 * Math.PI * 2.2 * t);
  return -2.4 * decay * osc;
}

/**
 * Evaluates a telemetry channel at any phase (wraps into [0, 1)) and clamps to
 * the channel's declared display range. 100% deterministic and offline.
 */
export function evaluateTelemetryChannel(channel: TelemetryChannel, phase01: number): number {
  const p = wrapPhase01(phase01);
  let raw: number;
  switch (channel.waveform) {
    case 'ecg_lead_ii':
      raw = evalEcgLeadII(p);
      break;
    case 'lv_pressure_mmhg':
      raw = evalKeyframeTrack(LV_PRESSURE_KEYFRAMES, p, 'smooth');
      break;
    case 'aortic_pressure_mmhg':
      raw = evalKeyframeTrack(AORTIC_PRESSURE_KEYFRAMES, p, 'smooth');
      break;
    case 'lv_volume_ml':
      raw = evalKeyframeTrack(LV_VOLUME_KEYFRAMES, p, 'smooth');
      break;
    case 'wing_g_force':
      raw = evalWingGForce(p);
      break;
    case 'wing_lift_n':
      raw = evalWingLiftN(p);
      break;
    case 'pitch_torque_nm':
      raw = evalPitchTorqueNm(p);
      break;
    case 'custom_keyframes':
      raw = evalKeyframeTrack(channel.keyframes, p, 'linear', channel.min);
      break;
    default:
      raw = channel.min;
      break;
  }
  return clamp(raw, channel.min, channel.max);
}

/** Samples a channel across one full cycle, including both 0 and 1 endpoints. */
export function sampleTelemetryCurve(
  channel: TelemetryChannel,
  samples = 120,
): Array<{ phase: number; value: number }> {
  const count = Math.max(0, Math.floor(Number.isFinite(samples) ? samples : 120));
  if (count === 0) return [];
  if (count === 1) {
    return [{ phase: 0, value: evaluateTelemetryChannel(channel, 0) }];
  }
  const result: Array<{ phase: number; value: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const phase = i / (count - 1);
    result.push({ phase, value: evaluateTelemetryChannel(channel, phase) });
  }
  return result;
}

/**
 * Resolves the telemetry configuration for a 3D scene definition.
 * Explicit `telemetryChannels` override the preset channels, while built-in
 * presets auto-resolve for `anatomical_heart` and `cad_drone_assembly`.
 */
export function resolveTelemetryChannels(sceneDef: {
  preset?: string;
  telemetryPreset?: TelemetryPresetId;
  telemetryChannels?: TelemetryChannel[];
}): TelemetryPresetDefinition | null {
  if (!sceneDef || typeof sceneDef !== 'object') return null;

  let presetId: TelemetryPresetId | undefined;
  if (
    typeof sceneDef.telemetryPreset === 'string' &&
    Object.prototype.hasOwnProperty.call(TELEMETRY_PRESETS, sceneDef.telemetryPreset)
  ) {
    presetId = sceneDef.telemetryPreset;
  }
  if (!presetId) {
    if (sceneDef.preset === 'anatomical_heart') presetId = 'heart_ecg_wiggers';
    else if (sceneDef.preset === 'cad_drone_assembly') presetId = 'drone_wind_gust';
  }

  const explicitChannels =
    Array.isArray(sceneDef.telemetryChannels) && sceneDef.telemetryChannels.length > 0
      ? sceneDef.telemetryChannels.filter(
          (ch): ch is TelemetryChannel =>
            Boolean(ch) &&
            typeof ch === 'object' &&
            typeof ch.id === 'string' &&
            typeof ch.label === 'string' &&
            typeof ch.waveform === 'string',
        )
      : null;

  if (!presetId && !explicitChannels) return null;

  const preset = presetId ? TELEMETRY_PRESETS[presetId] : null;
  const channelsSource =
    explicitChannels && explicitChannels.length > 0 ? explicitChannels : preset?.channels ?? [];
  const clonedChannels: TelemetryChannel[] = channelsSource.map((ch) => ({
    ...ch,
    keyframes: ch.keyframes ? ch.keyframes.map((k) => ({ ...k })) : undefined,
    phaseMarkers: ch.phaseMarkers ? ch.phaseMarkers.map((m) => ({ ...m })) : undefined,
  }));
  const phaseLabels = preset ? preset.phaseLabels.map((m) => ({ ...m })) : [];

  return {
    title: preset ? preset.title : 'Live 3D Telemetry',
    subtitle: preset
      ? preset.subtitle
      : 'Deterministic multi-channel waveform synced to the 3D animation phase',
    phaseLabels,
    channels: clonedChannels,
  };
}

// ============================================================================
// 3D "Point to the Part" deterministic quiz engine
// ============================================================================

export interface PointToPartQuestion {
  id: string;
  prompt: string;
  targetPartId: string;
  acceptablePartIds?: string[];
  hint?: string;
  explanation: string;
  conceptId?: string;
}

export interface PointToPartGradeResult {
  questionId: string;
  clickedPartId: string;
  expectedPartId: string;
  isCorrect: boolean;
  suggestedFsrsRating: 1 | 3 | 4;
  feedback: string;
}

/** Lowercase alphanumeric/underscore normalization (`left-ventricle` → `left_ventricle`). */
function normalizeTelemetryPartKey(id: string): string {
  return String(id ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function gradePointToPartAnswer(
  question: PointToPartQuestion,
  clickedPartId: string,
  attemptCount = 1,
): PointToPartGradeResult {
  const acceptedKeys = new Set<string>();
  const pushKey = (id: string | undefined): void => {
    if (typeof id !== 'string') return;
    const key = normalizeTelemetryPartKey(id);
    if (key) acceptedKeys.add(key);
  };
  pushKey(question.targetPartId);
  for (const alias of question.acceptablePartIds ?? []) pushKey(alias);

  const clickedKey = normalizeTelemetryPartKey(clickedPartId);
  const isCorrect = clickedKey.length > 0 && acceptedKeys.has(clickedKey);

  const attempts = Math.max(
    1,
    Math.floor(Number.isFinite(attemptCount) ? attemptCount : 1),
  );
  const suggestedFsrsRating: 1 | 3 | 4 = isCorrect ? (attempts <= 1 ? 4 : 3) : 1;

  const explanation = (question.explanation ?? '').trim();
  const hint = (question.hint ?? '').trim();
  let feedback: string;
  if (isCorrect) {
    feedback =
      attempts <= 1
        ? `Correct! ${explanation}`.trim()
        : `Correct on retry — nice recovery. ${explanation}`.trim();
  } else {
    feedback = `Not quite.${hint ? ` Hint: ${hint}` : ''}${explanation ? ` ${explanation}` : ''}`.trim();
  }

  return {
    questionId: question.id,
    clickedPartId,
    expectedPartId: question.targetPartId,
    isCorrect,
    suggestedFsrsRating,
    feedback,
  };
}

/**
 * Deterministically builds a ready-to-play "Point to the Part" quiz deck from
 * any 3D model's parts metadata (zero AI, works 100% offline).
 */
export function buildDefaultPointQuestionsFromParts(
  parts: Array<{ id: string; label: string; description?: string }>,
): PointToPartQuestion[] {
  const questions: PointToPartQuestion[] = [];
  const seen = new Set<string>();
  for (const part of parts ?? []) {
    if (!part || typeof part.id !== 'string') continue;
    const id = part.id.trim();
    if (!id) continue;
    const key = normalizeTelemetryPartKey(id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const label = (typeof part.label === 'string' && part.label.trim()) || id;
    const description = typeof part.description === 'string' ? part.description.trim() : '';
    questions.push({
      id: `point_${key}`,
      prompt: `Point to: ${label}`,
      targetPartId: part.id,
      hint: description ? undefined : `Locate ${label} on the 3D model and click it directly.`,
      explanation: description || `${label} is the target structure on this 3D model.`,
      conceptId: `3d_part_${key}`,
    });
  }
  return questions;
}
