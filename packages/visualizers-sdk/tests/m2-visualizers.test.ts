import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CODE_LAB_PLUGIN_ID,
  THREE_CAD_PLUGIN_ID,
  VisualizerHostController,
  buildBlenderHeadlessCommand,
  compileBlenderAssetScript,
  createCodeLabSrcdoc,
  createThreeCadSrcdoc,
  evaluateSandboxedCode,
  generateCspNonce,
  validate3DAssetProvenance,
} from '../src/index.js';

// ============================================================================
// 1. Carbon #3 Nonce-CSP Compliance for three-cad & code-lab
// ============================================================================
describe('Carbon #3 nonce-CSP compliance for M2 plugins', () => {
  it('createThreeCadSrcdoc enforces strict nonce-CSP with zero inline handlers and zero external scripts', () => {
    const nonce = generateCspNonce();
    const srcdoc = createThreeCadSrcdoc(nonce, 'dark');

    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);
    expect(srcdoc).toContain("connect-src 'none'");
    expect(srcdoc).not.toContain("'self'");
    expect(srcdoc).toContain(`<script nonce="${nonce}">`);
    expect(srcdoc).not.toMatch(/<script[^>]+src=/i);
    expect(srcdoc).not.toMatch(/\son(?:click|load|change|input|mouseover)=/i);

    // Built-in presets & RPC handlers
    expect(srcdoc).toContain('anatomical_heart');
    expect(srcdoc).toContain('cad_drone_assembly');
    expect(srcdoc).toContain('viz.setSlicePlane');
    expect(srcdoc).toContain('viz.setAnimationPhase');
    expect(srcdoc).toContain('viz.toggleLabels');
    expect(srcdoc).toContain('viz.focusCamera');
    expect(srcdoc).toContain('viz.snapshot');
  });

  it('createCodeLabSrcdoc enforces strict nonce-CSP with zero inline handlers and zero external scripts', () => {
    const nonce = generateCspNonce();
    const srcdoc = createCodeLabSrcdoc(nonce, 'light');

    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);
    expect(srcdoc).toContain("connect-src 'none'");
    expect(srcdoc).not.toContain("'self'");
    expect(srcdoc).toContain(`<script nonce="${nonce}">`);
    expect(srcdoc).not.toMatch(/<script[^>]+src=/i);
    expect(srcdoc).not.toMatch(/\son(?:click|load|change|input|mouseover)=/i);

    expect(srcdoc).toContain('code.run');
    expect(srcdoc).toContain('code.runResult');
    expect(srcdoc).toContain('worker.terminate()');
  });
});

// ============================================================================
// 2. VisualizerHostController for three-cad & code-lab
// ============================================================================
interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  onmessage: ((event: { data: unknown }) => void) | null;
}

function makeFakePort(): FakePort {
  return {
    postMessage: vi.fn(),
    close: vi.fn(),
    start: vi.fn(),
    onmessage: null,
  };
}

function makeFakeIframe() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const attrs = new Map<string, string>();
  let srcdoc = '';
  const contentWindow = { postMessage: vi.fn() };
  const iframe = {
    setAttribute(name: string, value: string): void {
      attrs.set(name, value);
    },
    getAttribute(name: string): string | null {
      return attrs.get(name) ?? null;
    },
    addEventListener(type: string, cb: (...args: unknown[]) => void): void {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: (...args: unknown[]) => void): void {
      listeners.get(type)?.delete(cb);
    },
    get srcdoc(): string {
      return srcdoc;
    },
    set srcdoc(value: string) {
      srcdoc = value;
    },
    get contentWindow(): { postMessage: ReturnType<typeof vi.fn> } {
      return contentWindow;
    },
  };
  return {
    iframe,
    getSrcdoc: () => srcdoc,
    dispatchLoad(): void {
      for (const cb of listeners.get('load') ?? []) cb({});
    },
  };
}

describe('VisualizerHostController M2 plugins', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mounts three-cad and dispatches setSlicePlane, setAnimationPhase, focusCamera, snapshot, toggleLabels', () => {
    const port1 = makeFakePort();
    const port2 = makeFakePort();
    class FakeMessageChannel {
      port1 = port1;
      port2 = port2;
    }
    vi.stubGlobal('MessageChannel', FakeMessageChannel);

    const fake = makeFakeIframe();
    const host = new VisualizerHostController({
      iframe: fake.iframe as unknown as HTMLIFrameElement,
      plugin: THREE_CAD_PLUGIN_ID,
      theme: 'dark',
    });

    expect(fake.iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(fake.getSrcdoc()).toContain('Anatomical Human Heart');
    fake.dispatchLoad();

    host.setSlicePlane('z', 0.15, true);
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'viz.setSlicePlane',
      axis: 'z',
      position: 0.15,
      enabled: true,
    });

    host.setAnimationPhase(0.5, false);
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'viz.setAnimationPhase',
      phase: 0.5,
      playing: false,
    });

    host.toggleLabels(false);
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'viz.toggleLabels',
      visible: false,
      partIds: undefined,
    });

    host.focusCamera('left_ventricle');
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'viz.focusCamera',
      targetPartId: 'left_ventricle',
      preset: undefined,
    });

    host.snapshot(1024, 768);
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'viz.snapshot',
      width: 1024,
      height: 768,
    });

    host.dispose();
    expect(port1.close).toHaveBeenCalled();
  });

  it('mounts code-lab and dispatches runCode over MessagePort', () => {
    const port1 = makeFakePort();
    const port2 = makeFakePort();
    class FakeMessageChannel {
      port1 = port1;
      port2 = port2;
    }
    vi.stubGlobal('MessageChannel', FakeMessageChannel);

    const fake = makeFakeIframe();
    const host = new VisualizerHostController({
      iframe: fake.iframe as unknown as HTMLIFrameElement,
      plugin: CODE_LAB_PLUGIN_ID,
      theme: 'dark',
    });
    fake.dispatchLoad();

    host.runCode({
      language: 'python',
      code: 'print(2 + 2)',
      predictedOutput: '4',
      timeoutMs: 1000,
    });
    expect(port1.postMessage).toHaveBeenCalledWith({
      type: 'code.run',
      language: 'python',
      code: 'print(2 + 2)',
      predictedOutput: '4',
      timeoutMs: 1000,
    });

    host.dispose();
  });
});

// ============================================================================
// 3. Headless Blender (`bpy`) Script Compiler & Provenance Gate
// ============================================================================
describe('Headless Blender bpy asset pipeline', () => {
  it('flags unverified procedural anatomy and passes verified open atlas', () => {
    const unverified = validate3DAssetProvenance({
      assetId: 'heart-proc',
      title: 'Procedural Heart',
      domain: 'anatomy',
      sourceProvenance: 'procedural_blender',
      sourceCitationId: null,
      baseMeshPath: null,
      outputGlbRelativePath: 'assets/heart.glb',
      parts: [{ id: 'lv', label: 'Left Ventricle', colorHex: '#c84b4b', description: '' }],
      cutawayEnabled: true,
      animationPreset: 'cardiac_cycle',
    });
    expect(unverified.valid).toBe(false);
    expect(unverified.requiresAtlasWarning).toBe(true);
    expect(unverified.recommendation).toContain('verified_open_atlas');

    const verified = validate3DAssetProvenance({
      assetId: 'heart-atlas',
      title: 'Open Anatomy Heart',
      domain: 'anatomy',
      sourceProvenance: 'verified_open_atlas',
      sourceCitationId: 'src-bodyparts3d-heart',
      baseMeshPath: '/data/atlases/heart.glb',
      outputGlbRelativePath: 'assets/heart.glb',
      parts: [{ id: 'lv', label: 'Left Ventricle', colorHex: '#c84b4b', description: '' }],
      cutawayEnabled: true,
      animationPreset: 'cardiac_cycle',
    });
    expect(verified.valid).toBe(true);
    expect(verified.requiresAtlasWarning).toBe(false);
    expect(verified.warnings).toHaveLength(0);
  });

  it('compiles a valid headless bpy script with Principled BSDF, cutaway marker, keyframes, and GLB export', () => {
    const script = compileBlenderAssetScript({
      assetId: 'heart-01',
      title: 'Cardiac Cycle Model',
      domain: 'anatomy',
      sourceProvenance: 'verified_open_atlas',
      sourceCitationId: 'src-open-anatomy',
      baseMeshPath: '/tmp/heart_atlas.glb',
      outputGlbRelativePath: 'build/heart.glb',
      parts: [
        { id: 'left_ventricle', label: 'Left Ventricle', colorHex: '#c83e4d', description: 'Pumps oxygenated blood' },
        { id: 'aorta', label: 'Aorta', colorHex: '#e04f5f', description: 'Main systemic artery' },
      ],
      cutawayEnabled: true,
      animationPreset: 'cardiac_cycle',
    });

    expect(script).toContain('import bpy');
    expect(script).toContain('bpy.ops.import_scene.gltf');
    expect(script).toContain('Principled BSDF');
    expect(script).toContain('"left_ventricle"');
    expect(script).toContain('"aorta"');
    expect(script).toContain('socrates_cutaway_plane');
    expect(script).toContain('keyframe_insert');
    expect(script).toContain('bpy.ops.export_scene.gltf');
    expect(script).toContain('export_format="GLB"');

    const cmd = buildBlenderHeadlessCommand('/tmp/build_heart.py');
    expect(cmd).toEqual({
      command: 'blender',
      args: ['--background', '--python', '/tmp/build_heart.py'],
    });
  });
});

// ============================================================================
// 4. Tier 1 Sandboxed Code Lab Deterministic Evaluator
// ============================================================================
describe('evaluateSandboxedCode multi-language runner', () => {
  it('executes Python with def/for/print and checks predictionMatched', async () => {
    const res = await evaluateSandboxedCode({
      language: 'python',
      code: [
        'def square(n):',
        '    return n * n',
        'total = 0',
        'for i in range(1, 5):',
        '    total += square(i)',
        'print(total)',
      ].join('\n'),
      predictedOutput: '30',
    });

    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('30');
    expect(res.predictionMatched).toBe(true);
    expect(res.socraticHint).toBeNull();
  });

  it('executes C with #include <stdio.h> and printf, and provides Socratic hint on missing semicolon', async () => {
    const okRes = await evaluateSandboxedCode({
      language: 'c',
      code: [
        '#include <stdio.h>',
        'int add(int a, int b) {',
        '  return a + b;',
        '}',
        'int main() {',
        '  int sum = 0;',
        '  for (int i = 1; i <= 3; i++) {',
        '    sum += add(i, 1);',
        '  }',
        '  printf("sum=%d\\n", sum);',
        '  return 0;',
        '}',
      ].join('\n'),
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.stdout).toBe('sum=9');

    const errRes = await evaluateSandboxedCode({
      language: 'c',
      code: [
        '#include <stdio.h>',
        'int main() {',
        '  int x = 5',
        '  printf("%d", x);',
        '  return 0;',
        '}',
      ].join('\n'),
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.stderr).toContain("expected ';'");
    expect(errRes.socraticHint).toBeTruthy();
    expect(errRes.socraticHint).toContain('?');
  });

  it('executes JavaScript and terminates infinite loops with timedOut=true', async () => {
    const okRes = await evaluateSandboxedCode({
      language: 'javascript',
      code: 'const nums = [1, 2, 3]; console.log(nums.reduce((a, b) => a + b, 0));',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.stdout).toBe('6');

    const loopRes = await evaluateSandboxedCode({
      language: 'javascript',
      code: 'while (true) {}',
      timeoutMs: 80,
    });
    expect(loopRes.ok).toBe(false);
    expect(loopRes.timedOut).toBe(true);
    expect(loopRes.socraticHint).toContain('?');
  });

  it('executes SQL CREATE TABLE / INSERT / SELECT ... WHERE', async () => {
    const res = await evaluateSandboxedCode({
      language: 'sql',
      code: [
        'CREATE TABLE chambers (id INT, name TEXT, pressure INT);',
        "INSERT INTO chambers VALUES (1, 'Left Ventricle', 120), (2, 'Right Ventricle', 25);",
        'SELECT name, pressure FROM chambers WHERE pressure > 50;',
      ].join('\n'),
    });
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('Left Ventricle|120');
  });

  it('grades hidden test cases and flags prediction mismatches with Socratic hints', async () => {
    const res = await evaluateSandboxedCode({
      language: 'python',
      code: 'x = int(input())\nprint(x * 2)',
      stdin: '4',
      predictedOutput: '9', // intentional wrong prediction
      testCases: [
        { id: 't1', name: 'double 4', input: '4', expectedStdout: '8', hidden: false },
        { id: 't2', name: 'hidden case', input: '10', expectedStdout: '20', hidden: true },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.predictionMatched).toBe(false);
    expect(res.testResults).toHaveLength(2);
    expect(res.testResults[0].passed).toBe(true);
    expect(res.testResults[1].expected).toBe('[hidden]');
    expect(res.testResults[1].passed).toBe(true);
    expect(res.socraticHint).toContain('predicted output');
  });
});
