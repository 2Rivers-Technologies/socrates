import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TELEMETRY_PRESETS,
  buildDefaultPointQuestionsFromParts,
  evaluateTelemetryChannel,
  gradePointToPartAnswer,
  resolveTelemetryChannels,
  sampleTelemetryCurve,
  type PointToPartQuestion,
  type TelemetryChannel,
} from '../src/plugins/three-telemetry.js';
import { createThreeCadSrcdoc } from '../src/plugins/three-cad-viewer.js';
import { generateCspNonce } from '../src/nonce-csp.js';

function channelByWaveform(
  channels: TelemetryChannel[],
  waveform: TelemetryChannel['waveform'],
): TelemetryChannel {
  const found = channels.find((channel) => channel.waveform === waveform);
  if (!found) throw new Error(`missing waveform ${waveform}`);
  return found;
}

describe('W2-E deterministic telemetry presets', () => {
  it('defines the heart_ecg_wiggers preset with ECG, LV pressure and LV volume channels', () => {
    const preset = TELEMETRY_PRESETS.heart_ecg_wiggers;
    expect(preset.channels).toHaveLength(3);
    expect(preset.phaseLabels.map((m) => m.label)).toEqual([
      'P (Atrial Kick)',
      'S1 (Mitral Close)',
      'Systolic Ejection',
      'S2 (Aortic Close)',
      'Diastolic Filling',
    ]);

    const ecg = channelByWaveform(preset.channels, 'ecg_lead_ii');
    expect(ecg.label).toBe('ECG Lead II');
    expect(ecg.unit).toBe('mV');
    expect(ecg.color).toBe('#34d399');
    expect(ecg.min).toBe(-0.4);
    expect(ecg.max).toBe(1.4);

    const pressure = channelByWaveform(preset.channels, 'lv_pressure_mmhg');
    expect(pressure.label).toBe('LV Pressure (Wiggers)');
    expect(pressure.unit).toBe('mmHg');
    expect(pressure.color).toBe('#f87171');
    expect(pressure.min).toBe(0);
    expect(pressure.max).toBe(135);

    const volume = channelByWaveform(preset.channels, 'lv_volume_ml');
    expect(volume.label).toBe('LV Volume (Wiggers)');
    expect(volume.unit).toBe('mL');
    expect(volume.color).toBe('#38bdf8');
    expect(volume.min).toBe(45);
    expect(volume.max).toBe(135);
  });

  it('defines the drone_wind_gust preset with G-force, lift and PID pitch torque channels', () => {
    const preset = TELEMETRY_PRESETS.drone_wind_gust;
    expect(preset.channels).toHaveLength(3);
    expect(preset.phaseLabels.map((m) => m.label)).toEqual([
      'Level Cruise',
      'Gust Onset',
      'Peak Load',
      'PID Recovery',
      'Stabilized',
    ]);

    const g = channelByWaveform(preset.channels, 'wing_g_force');
    expect(g.label).toBe('Wing G-Force');
    expect(g.unit).toBe('G');
    expect(g.color).toBe('#f59e0b');
    expect(g.min).toBe(0.5);
    expect(g.max).toBe(3.5);

    const lift = channelByWaveform(preset.channels, 'wing_lift_n');
    expect(lift.label).toBe('Net Wing Lift');
    expect(lift.unit).toBe('N');
    expect(lift.color).toBe('#38bdf8');
    expect(lift.min).toBe(10);
    expect(lift.max).toBe(70);

    const torque = channelByWaveform(preset.channels, 'pitch_torque_nm');
    expect(torque.label).toBe('Pitch Torque (PID)');
    expect(torque.unit).toBe('N·m');
    expect(torque.color).toBe('#a78bfa');
    expect(torque.min).toBe(-4);
    expect(torque.max).toBe(4);
  });
});

describe('W2-E waveform evaluation & sampling', () => {
  it('reproduces realistic ECG Lead II P-Q-R-S-T morphology and wraps phase', () => {
    const ecg = channelByWaveform(TELEMETRY_PRESETS.heart_ecg_wiggers.channels, 'ecg_lead_ii');
    expect(evaluateTelemetryChannel(ecg, 0.125)).toBeGreaterThan(0.08); // P wave
    expect(evaluateTelemetryChannel(ecg, 0.205)).toBeLessThan(-0.05); // Q dip
    expect(evaluateTelemetryChannel(ecg, 0.232)).toBeGreaterThan(1.0); // R spike
    expect(evaluateTelemetryChannel(ecg, 0.262)).toBeLessThan(-0.15); // S dip
    expect(evaluateTelemetryChannel(ecg, 0.565)).toBeGreaterThan(0.2); // T wave
    expect(evaluateTelemetryChannel(ecg, 0.9)).toBeCloseTo(0, 1); // baseline
    // Wrap: phase 1.232 === phase 0.232, negative phase -0.768 wraps to 0.232.
    expect(evaluateTelemetryChannel(ecg, 1.232)).toBeCloseTo(evaluateTelemetryChannel(ecg, 0.232), 6);
    expect(evaluateTelemetryChannel(ecg, -0.768)).toBeCloseTo(evaluateTelemetryChannel(ecg, 0.232), 6);
  });

  it('reproduces Wiggers LV pressure & volume landmarks', () => {
    const channels = TELEMETRY_PRESETS.heart_ecg_wiggers.channels;
    const pressure = channelByWaveform(channels, 'lv_pressure_mmhg');
    const volume = channelByWaveform(channels, 'lv_volume_ml');

    expect(evaluateTelemetryChannel(pressure, 0.02)).toBeLessThanOrEqual(10);
    expect(evaluateTelemetryChannel(pressure, 0.38)).toBeGreaterThan(115);
    expect(evaluateTelemetryChannel(pressure, 0.38)).toBeLessThanOrEqual(135);
    const p24 = evaluateTelemetryChannel(pressure, 0.24);
    const p28 = evaluateTelemetryChannel(pressure, 0.28);
    const p38 = evaluateTelemetryChannel(pressure, 0.38);
    expect(p24).toBeLessThan(p28);
    expect(p28).toBeLessThan(p38);
    expect(evaluateTelemetryChannel(pressure, 0.58)).toBeLessThan(12);
    expect(evaluateTelemetryChannel(pressure, 0.84)).toBeLessThan(10);

    expect(evaluateTelemetryChannel(volume, 0.14)).toBeGreaterThanOrEqual(118); // atrial kick EDV
    expect(evaluateTelemetryChannel(volume, 0.52)).toBeLessThanOrEqual(52); // ESV
    expect(evaluateTelemetryChannel(volume, 0.52)).toBeGreaterThanOrEqual(45);
    expect(evaluateTelemetryChannel(volume, 0.84)).toBeGreaterThan(115); // passive filling
  });

  it('reproduces drone gust G-force, lift and opposing PID pitch torque response', () => {
    const channels = TELEMETRY_PRESETS.drone_wind_gust.channels;
    const g = channelByWaveform(channels, 'wing_g_force');
    const lift = channelByWaveform(channels, 'wing_lift_n');
    const torque = channelByWaveform(channels, 'pitch_torque_nm');

    expect(evaluateTelemetryChannel(g, 0.05)).toBeCloseTo(1.0, 2);
    expect(evaluateTelemetryChannel(g, 0.43)).toBeGreaterThan(2.7);
    expect(evaluateTelemetryChannel(g, 0.43)).toBeLessThanOrEqual(3.5);
    expect(evaluateTelemetryChannel(g, 0.975)).toBeCloseTo(1.0, 1);

    expect(evaluateTelemetryChannel(lift, 0.05)).toBeCloseTo(24, 0);
    expect(evaluateTelemetryChannel(lift, 0.43)).toBeGreaterThan(60);
    expect(evaluateTelemetryChannel(lift, 0.43)).toBeLessThanOrEqual(70);
    expect(evaluateTelemetryChannel(lift, 0.975)).toBeCloseTo(24, 0);

    expect(evaluateTelemetryChannel(torque, 0.05)).toBeCloseTo(0, 2);
    expect(evaluateTelemetryChannel(torque, 0.3)).toBeGreaterThan(2.5); // nose-up disturbance
    expect(evaluateTelemetryChannel(torque, 0.42)).toBeLessThan(-1.5); // opposing PID counter-torque
    expect(Math.abs(evaluateTelemetryChannel(torque, 0.98))).toBeLessThan(0.2);
  });

  it('supports piecewise-linear custom_keyframes with cyclic interpolation', () => {
    const custom: TelemetryChannel = {
      id: 'custom',
      label: 'Custom',
      unit: 'u',
      color: '#fff',
      min: 0,
      max: 10,
      waveform: 'custom_keyframes',
      keyframes: [
        { phase: 0, value: 0 },
        { phase: 0.5, value: 10 },
        { phase: 1, value: 0 },
      ],
    };
    expect(evaluateTelemetryChannel(custom, 0)).toBeCloseTo(0, 6);
    expect(evaluateTelemetryChannel(custom, 0.25)).toBeCloseTo(5, 6);
    expect(evaluateTelemetryChannel(custom, 0.5)).toBeCloseTo(10, 6);
    expect(evaluateTelemetryChannel(custom, 0.75)).toBeCloseTo(5, 6);
  });

  it('samples every channel inside its declared range and clamps phases to [0,1]', () => {
    const allChannels = [
      ...TELEMETRY_PRESETS.heart_ecg_wiggers.channels,
      ...TELEMETRY_PRESETS.drone_wind_gust.channels,
    ];
    for (const channel of allChannels) {
      const curve = sampleTelemetryCurve(channel, 120);
      expect(curve).toHaveLength(120);
      expect(curve[0].phase).toBe(0);
      expect(curve[curve.length - 1].phase).toBe(1);
      for (let i = 0; i < curve.length; i += 1) {
        expect(curve[i].value).toBeGreaterThanOrEqual(channel.min);
        expect(curve[i].value).toBeLessThanOrEqual(channel.max);
        if (i > 0) expect(curve[i].phase).toBeGreaterThanOrEqual(curve[i - 1].phase);
      }
    }
    expect(sampleTelemetryCurve(allChannels[0], 1)).toHaveLength(1);
  });
});

describe('W2-E telemetry resolution & starter packs', () => {
  it('auto-resolves built-in presets for anatomical_heart and cad_drone_assembly', () => {
    const heart = resolveTelemetryChannels({ preset: 'anatomical_heart' });
    expect(heart).not.toBeNull();
    expect(heart!.channels).toHaveLength(3);
    expect(heart!.channels[0].waveform).toBe('ecg_lead_ii');

    const drone = resolveTelemetryChannels({ preset: 'cad_drone_assembly' });
    expect(drone).not.toBeNull();
    expect(drone!.channels).toHaveLength(3);
    expect(drone!.channels[0].waveform).toBe('wing_g_force');

    expect(resolveTelemetryChannels({ preset: 'four_stroke_engine' })).toBeNull();
    expect(resolveTelemetryChannels({})).toBeNull();
  });

  it('honors explicit telemetryPreset and telemetryChannels overrides', () => {
    const explicitChannel: TelemetryChannel = {
      id: 'custom_ch',
      label: 'Custom Channel',
      unit: 'V',
      color: '#ff00aa',
      min: -1,
      max: 1,
      waveform: 'custom_keyframes',
      keyframes: [
        { phase: 0, value: 0 },
        { phase: 0.5, value: 1 },
        { phase: 1, value: 0 },
      ],
    };
    const resolved = resolveTelemetryChannels({
      telemetryPreset: 'drone_wind_gust',
      telemetryChannels: [explicitChannel],
    });
    expect(resolved).not.toBeNull();
    expect(resolved!.channels).toHaveLength(1);
    expect(resolved!.channels[0].id).toBe('custom_ch');
    // Preset labels remain anchored to the resolved preset.
    expect(resolved!.phaseLabels.map((m) => m.label)).toContain('Peak Load');
  });

  it('embeds telemetryPreset and explicit channels in the three starter .3d.json packs', () => {
    const expected = [
      [
        '../../core/starter-packs/mir-cardiology/visuals/cardiac-heart-3d.3d.json',
        'heart_ecg_wiggers',
        'anatomical_heart',
      ],
      [
        '../../core/starter-packs/socrates-feature-showcase/visuals/heart-3d-showcase.3d.json',
        'heart_ecg_wiggers',
        'anatomical_heart',
      ],
      [
        '../../core/starter-packs/socrates-feature-showcase/visuals/drone-cad-3d.3d.json',
        'drone_wind_gust',
        'cad_drone_assembly',
      ],
    ] as const;
    for (const [relativePath, presetId, scenePreset] of expected) {
      const parsed = JSON.parse(
        readFileSync(new URL(relativePath, import.meta.url), 'utf8'),
      ) as {
        preset: string;
        telemetryPreset: string;
        telemetryChannels: TelemetryChannel[];
      };
      expect(parsed.preset).toBe(scenePreset);
      expect(parsed.telemetryPreset).toBe(presetId);
      expect(parsed.telemetryChannels).toHaveLength(3);
      expect(parsed.telemetryChannels).toEqual(TELEMETRY_PRESETS[presetId].channels);
    }
  });
});

describe('W2-E 3D "Point to the Part" deterministic quiz engine', () => {
  const question: PointToPartQuestion = {
    id: 'q-mitral',
    prompt: 'Point to: Mitral Valve',
    targetPartId: 'mitral-valve',
    acceptablePartIds: ['bicuspid_valve'],
    hint: 'Look between the left atrium and left ventricle.',
    explanation: 'The mitral valve guards the LA→LV inflow tract and closes at S1.',
    conceptId: 'cardio:mitral',
  };

  it('normalizes IDs and grades exact + acceptable aliases deterministically', () => {
    const hyphen = gradePointToPartAnswer(question, 'mitral-valve', 1);
    const underscore = gradePointToPartAnswer(question, 'mitral_valve', 1);
    const alias = gradePointToPartAnswer(question, 'Bicuspid Valve', 1);
    expect(hyphen.isCorrect).toBe(true);
    expect(underscore.isCorrect).toBe(true);
    expect(alias.isCorrect).toBe(true);
    expect(underscore.questionId).toBe('q-mitral');
    expect(underscore.expectedPartId).toBe('mitral-valve');
    expect(hyphen.suggestedFsrsRating).toBe(4);
    expect(alias.suggestedFsrsRating).toBe(4);
  });

  it('suggests FSRS 4 first-try, 3 on retry and 1 when incorrect', () => {
    expect(gradePointToPartAnswer(question, 'mitral-valve', 1).suggestedFsrsRating).toBe(4);
    expect(gradePointToPartAnswer(question, 'mitral-valve', 2).suggestedFsrsRating).toBe(3);
    const wrong = gradePointToPartAnswer(question, 'aortic-valve', 1);
    expect(wrong.isCorrect).toBe(false);
    expect(wrong.suggestedFsrsRating).toBe(1);
    expect(wrong.feedback).toContain('Hint');
    expect(wrong.feedback).toContain(question.explanation);
  });

  it('builds a deterministic offline drill deck from any parts metadata', () => {
    const parts = [
      { id: 'left-ventricle', label: 'Left Ventricle (LV)', description: 'Main systemic pump.' },
      { id: 'mitral-valve', label: 'Mitral Valve' },
      { id: 'aortic-valve', label: 'Aortic Valve', description: 'Semilunar outflow valve.' },
    ];
    const deckA = buildDefaultPointQuestionsFromParts(parts);
    const deckB = buildDefaultPointQuestionsFromParts(parts);
    expect(deckA).toEqual(deckB);
    expect(deckA).toHaveLength(3);
    expect(new Set(deckA.map((q) => q.id)).size).toBe(3);
    expect(deckA.map((q) => q.targetPartId)).toEqual([
      'left-ventricle',
      'mitral-valve',
      'aortic-valve',
    ]);
    expect(deckA[0].prompt).toContain('Left Ventricle (LV)');
    expect(deckA[0].explanation).toBe('Main systemic pump.');
    expect(deckA[1].hint).toBeTruthy();
  });
});

describe('W2-E runtime sync hooks', () => {
  it('ships the rebuilt three-cad runtime with animPhase throttling and multi-part quiz highlights', () => {
    const srcdoc = createThreeCadSrcdoc(generateCspNonce(), 'dark');
    expect(srcdoc).toContain('animPhase');
    expect(srcdoc).toContain('viz.quizHighlightParts');
    expect(srcdoc).toContain('viz.setAnimationPhase');
    expect(srcdoc).toContain('viz.partClick');
  });
});
