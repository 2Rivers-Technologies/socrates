import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateSandboxedCode } from '@socrates/visualizers-sdk';
import { ProviderRouter, SpendBudgetGate } from '@socrates/providers';
import {
  CoreRpcRouter,
  SecretsStore,
  SettingsStore,
  SingleWriterQueue,
  ensureDataDirectories,
  gradeConceptualRubric,
  gradeLearnerTurnDeterministically,
  runBootCrashRecovery,
  runMigrations,
  verifyCodeAnswer,
  verifyCodeAnswerAsync,
  verifyMathExpression,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'soc-grader-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Neuro-Symbolic Grader — Symbolic & Numeric Math Engine', () => {
  it('verifies algebraically rearranged equations deterministically', () => {
    const r1 = verifyMathExpression('a = F / m', 'F = m*a');
    expect(r1.applicable).toBe(true);
    expect(r1.verifiedDeterministically).toBe(true);
    expect(r1.verdict).toBe('pass');
    expect(r1.confidence).toBeGreaterThanOrEqual(0.95);

    const r2 = verifyMathExpression('m*a - F = 0', 'F = m*a');
    expect(r2.verdict).toBe('pass');

    const r3 = verifyMathExpression('F / a = m', 'F = ma');
    expect(r3.verdict).toBe('pass');

    const r4 = verifyMathExpression('x = 3', '2*x + 4 = 10');
    expect(r4.verdict).toBe('pass');
  });

  it('verifies LaTeX fractions, implicit multiplication, powers, functions, and Greek symbols', () => {
    const ke = verifyMathExpression('0.5*m*v^2', '\\frac{1}{2} m v^2');
    expect(ke.verdict).toBe('pass');
    expect(ke.verifiedDeterministically).toBe(true);

    const keCompact = verifyMathExpression('\\frac{1}{2}mv^2', '0.5 * m * v^2');
    expect(keCompact.verdict).toBe('pass');

    const keFromEq = verifyMathExpression('0.5 * m * v^2', 'KE = \\frac{1}{2}mv^2');
    expect(keFromEq.verdict).toBe('pass');

    const dist = verifyMathExpression('2x+6', '2(x+3)');
    expect(dist.verdict).toBe('pass');

    const factored = verifyMathExpression('2*(x + 2)', '2x + 4');
    expect(factored.verdict).toBe('pass');

    const trig = verifyMathExpression('2 * sin(theta) * cos(theta)', 'sin(2\\theta)');
    expect(trig.verdict).toBe('pass');

    const circle = verifyMathExpression('pi * r^2', '\\pi r^2');
    expect(circle.verdict).toBe('pass');

    const lnExp = verifyMathExpression('x', 'ln(e^x)');
    expect(lnExp.verdict).toBe('pass');

    const attn = verifyMathExpression('Q*K / sqrt(d_k)', '\\frac{Q \\cdot K}{\\sqrt{d_k}}');
    expect(attn.verdict).toBe('pass');
  });

  it('catches incorrect algebraic manipulations and trivial tautologies deterministically', () => {
    const wrongMul = verifyMathExpression('a = F * m', 'F = m*a');
    expect(wrongMul.applicable).toBe(true);
    expect(wrongMul.verifiedDeterministically).toBe(true);
    expect(wrongMul.verdict).toBe('miss');
    expect(wrongMul.confidence).toBeGreaterThanOrEqual(0.95);

    const wrongConst = verifyMathExpression('2x + 3', '2(x+3)');
    expect(wrongConst.verdict).toBe('miss');

    const tautology = verifyMathExpression('0 = 0', 'F = m*a');
    expect(tautology.verdict).toBe('miss');

    const wrongSign = verifyMathExpression('-0.5 * m * v^2', '\\frac{1}{2}mv^2');
    expect(wrongSign.verdict).toBe('miss');
  });

  it('verifies numeric tolerance (±1%), scientific notation, units, and unit conversions', () => {
    expect(verifyMathExpression('120 mmHg', '120 mmHg').verdict).toBe('pass');
    expect(verifyMathExpression('121 mmHg', '120 mmHg').verdict).toBe('pass'); // ~0.83% <= 1%
    expect(verifyMathExpression('130 mmHg', '120 mmHg').verdict).toBe('miss');

    // Unit conversion within the same physical dimension (including pressure kPa <-> mmHg)
    expect(verifyMathExpression('1 mmol', '1e-3 mol').verdict).toBe('pass');
    expect(verifyMathExpression('1000 ms', '1 s').verdict).toBe('pass');
    expect(verifyMathExpression('16 kPa', '120 mmHg').verdict).toBe('pass');
    expect(verifyMathExpression('9.81 m/s²', '9.8 m/s^2').verdict).toBe('pass');
    expect(verifyMathExpression('50%', '50 %').verdict).toBe('pass');
    expect(verifyMathExpression('60 Hz', '60 Hz').verdict).toBe('pass');

    // Same dimension wrong magnitude (120 kPa != 120 mmHg) -> deterministic miss
    expect(verifyMathExpression('120 kPa', '120 mmHg').verdict).toBe('miss');

    // Incompatible physical dimension -> deterministic unit mismatch
    const wrongUnit = verifyMathExpression('120 m/s', '120 mmHg');
    expect(wrongUnit.verdict).toBe('miss');
    expect(wrongUnit.diagnosticSummary.toLowerCase()).toContain('unit mismatch');

    // Missing required unit -> deterministic partial
    const missingUnit = verifyMathExpression('120', '120 mmHg');
    expect(missingUnit.verdict).toBe('partial');
    expect(missingUnit.missingElements).toContain('unit: mmHg');
  });

  it('safely rejects code-injection payloads without eval()', () => {
    const injected = verifyMathExpression('process.exit(1)', 'F = m*a');
    expect(injected.verdict).toBe('miss');
    expect(injected.verifiedDeterministically).toBe(true);
  });
});

describe('Neuro-Symbolic Grader — Code Verification Engine', () => {
  it('executes deterministic Python test assertions via injected runCodeFn (Code Lab hook)', async () => {
    const runCodeFn = async (
      req: Parameters<NonNullable<Parameters<typeof verifyCodeAnswerAsync>[0]['runCodeFn']>>[0],
    ) => {
      const res = await evaluateSandboxedCode({
        language: req.language,
        code: req.code,
        stdin: req.stdin,
        testCases: req.testCases?.map((tc, i) => ({
          id: `tc-${i}`,
          name: tc.name,
          input: tc.input ?? '',
          expectedStdout: tc.expectedStdout,
          hidden: false,
        })),
      });
      return {
        ok: res.ok,
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        testResults: res.testResults,
      };
    };

    const passRes = await verifyCodeAnswerAsync({
      language: 'python',
      referenceText: 'Print the sum of 1..n from stdin',
      learnerInput: '```python\nn = int(input())\nprint(n * (n + 1) // 2)\n```',
      testAssertions: [
        { name: 'n=5', input: '5', expectedStdout: '15' },
        { name: 'n=10', input: '10', expectedStdout: '55' },
      ],
      runCodeFn,
    });
    expect(passRes.applicable).toBe(true);
    expect(passRes.verifiedDeterministically).toBe(true);
    expect(passRes.verdict).toBe('pass');
    expect(passRes.matchedElements).toHaveLength(2);

    const failRes = await verifyCodeAnswerAsync({
      language: 'python',
      referenceText: 'Print the sum of 1..n from stdin',
      learnerInput: '```python\nn = int(input())\nprint(n * 2)\n```',
      testAssertions: [
        { name: 'n=5', input: '5', expectedStdout: '15' },
        { name: 'n=10', input: '10', expectedStdout: '55' },
      ],
      runCodeFn,
    });
    expect(failRes.verdict).toBe('miss');
    expect(failRes.verifiedDeterministically).toBe(true);
    expect(failRes.missingElements).toHaveLength(2);

    // Also verify synchronous runCodeFn hook via unified gradeLearnerTurnDeterministically
    const syncRes = gradeLearnerTurnDeterministically({
      domainHint: 'code',
      codeLanguage: 'python',
      referenceText: 'Print 42',
      learnerInput: '```python\nprint(42)\n```',
      expectedOutput: '42',
      runCodeFn: () => ({ ok: true, stdout: '42\n', stderr: '' }),
    });
    expect(syncRes.strategy).toBe('code');
    expect(syncRes.verifiedDeterministically).toBe(true);
    expect(syncRes.verdict).toBe('pass');
  });

  it('verifies predicted code output without requiring runtime execution', () => {
    const ok = verifyCodeAnswer({
      learnerInput: '42',
      referenceText: 'Predict stdout of print(6 * 7)',
      expectedOutput: '42',
    });
    expect(ok.verdict).toBe('pass');
    expect(ok.verifiedDeterministically).toBe(true);

    const wrong = verifyCodeAnswer({
      learnerInput: '41',
      referenceText: 'Predict stdout of print(6 * 7)',
      expectedOutput: '42',
    });
    expect(wrong.verdict).toBe('miss');
    expect(wrong.verifiedDeterministically).toBe(true);
  });
});

describe('Neuro-Symbolic Grader — Conceptual Rubric & Polarity Inversion Engine', () => {
  it('catches causal polarity inversion even when 4+ content words overlap', () => {
    const result = gradeLearnerTurnDeterministically({
      referenceText: 'Increased preload increases stroke volume via the Frank-Starling mechanism.',
      learnerInput: 'Increased preload decreases stroke volume via the Frank-Starling mechanism.',
      conceptTitle: 'Frank-Starling Law',
    });
    expect(result.strategy).toBe('conceptual_rubric');
    expect(result.polarityInversion).toBe(true);
    expect(result.verifiedDeterministically).toBe(true);
    expect(result.verdict).toBe('miss');
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('catches valve-state reversal and explicit negation inversion', () => {
    const valveOpen = gradeLearnerTurnDeterministically({
      referenceText: 'During isovolumetric contraction, the mitral valve closes and ventricular pressure rises.',
      learnerInput: 'During isovolumetric contraction, the mitral valve opens and ventricular pressure rises.',
    });
    expect(valveOpen.polarityInversion).toBe(true);
    expect(valveOpen.verdict).toBe('miss');

    const explicitNeg = gradeLearnerTurnDeterministically({
      referenceText: 'Increased preload increases stroke volume.',
      learnerInput: 'Increased preload does not increase stroke volume.',
    });
    expect(explicitNeg.polarityInversion).toBe(true);
    expect(explicitNeg.verdict).toBe('miss');
  });

  it('handles multi-clause trade-offs and negated references without false positives', () => {
    const tradeoffRef =
      'Larger BPE vocabularies shorten tokenized sequence length and reduce attention compute per document at the cost of a larger embedding matrix.';

    const goodTradeoff = gradeLearnerTurnDeterministically({
      referenceText: tradeoffRef,
      learnerInput:
        'Larger BPE vocabularies shorten sequence length and reduce attention compute while requiring a larger embedding matrix.',
    });
    expect(goodTradeoff.polarityInversion).toBe(false);
    expect(goodTradeoff.verdict).toBe('pass');

    const invertedTradeoff = gradeLearnerTurnDeterministically({
      referenceText: tradeoffRef,
      learnerInput: 'Larger BPE vocabularies increase sequence length and reduce attention compute.',
    });
    expect(invertedTradeoff.polarityInversion).toBe(true);
    expect(invertedTradeoff.verdict).toBe('miss');

    // Reference explicitly negates increasing contractility
    const nitroRef =
      'Venodilators such as nitroglycerin reduce venous return and LVEDP, relieving pulmonary edema without directly increasing contractility.';
    const goodNitro = gradeConceptualRubric({
      referenceText: nitroRef,
      learnerInput:
        'Nitroglycerin reduces venous return and LVEDP, relieving pulmonary edema and does not increase contractility.',
    });
    expect(goodNitro.polarityInversion).toBe(false);
    expect(goodNitro.verdict).toBe('pass');

    const badNitro = gradeConceptualRubric({
      referenceText: nitroRef,
      learnerInput:
        'Nitroglycerin reduces venous return and LVEDP while directly increasing contractility.',
    });
    expect(badNitro.polarityInversion).toBe(true);
    expect(badNitro.verdict).toBe('miss');
  });

  it('supports Spanish MIR (accented & accent-folded) and Ukrainian Cyrillic conceptual rubrics', () => {
    const spanishRef =
      'Durante la contracción isovolumétrica, la válvula mitral permanece cerrada y la presión ventricular aumenta rápidamente.';

    // Accentless fast-typing Spanish response passes
    const spanishPass = gradeLearnerTurnDeterministically({
      referenceText: spanishRef,
      learnerInput:
        'En la contraccion isovolumetrica la valvula mitral esta cerrada y aumenta la presion ventricular.',
    });
    expect(spanishPass.polarityInversion).toBe(false);
    expect(spanishPass.verdict).toBe('pass');

    // Spanish polarity inversion caught
    const spanishInvert = gradeLearnerTurnDeterministically({
      referenceText: spanishRef,
      learnerInput:
        'Durante la contracción isovolumétrica, la válvula mitral permanece abierta y la presión ventricular disminuye.',
    });
    expect(spanishInvert.polarityInversion).toBe(true);
    expect(spanishInvert.verdict).toBe('miss');

    // Ukrainian Cyrillic cardiology rubric
    const ukrRef =
      "Збільшення переднавантаження збільшує ударний об'єм за законом Франка-Старлінга.";
    const ukrPass = gradeLearnerTurnDeterministically({
      referenceText: ukrRef,
      learnerInput:
        "Збільшення переднавантаження збільшує ударний об'єм серця за законом Франка-Старлінга.",
    });
    expect(ukrPass.polarityInversion).toBe(false);
    expect(ukrPass.verdict).toBe('pass');

    const ukrInvert = gradeLearnerTurnDeterministically({
      referenceText: ukrRef,
      learnerInput:
        "Збільшення переднавантаження зменшує ударний об'єм за законом Франка-Старлінга.",
    });
    expect(ukrInvert.polarityInversion).toBe(true);
    expect(ukrInvert.verdict).toBe('miss');
  });

  it('produces partial verdicts with structured matched & missing rubric elements', () => {
    const partial = gradeConceptualRubric({
      referenceText:
        'S1 marks closure of the mitral and tricuspid AV valves at systole onset, whereas S2 marks closure of the aortic and pulmonic semilunar valves at diastole onset.',
      learnerInput: 'S1 marks closure of the mitral and tricuspid AV valves at systole onset.',
    });
    expect(partial.polarityInversion).toBe(false);
    expect(partial.verdict).toBe('partial');
    expect(partial.matchedElements.length).toBeGreaterThanOrEqual(1);
    expect(partial.missingElements.length).toBeGreaterThanOrEqual(1);

    // Contrasting clause inversion (S1 mapped to diastole) IS still caught!
    const invertedS1 = gradeConceptualRubric({
      referenceText:
        'S1 marks closure of the mitral and tricuspid AV valves at systole onset, whereas S2 marks closure of the aortic and pulmonic semilunar valves at diastole onset.',
      learnerInput: 'S1 marks closure of the mitral and tricuspid AV valves at diastole onset.',
    });
    expect(invertedS1.polarityInversion).toBe(true);
    expect(invertedS1.verdict).toBe('miss');
  });
});

describe('CoreRpcRouter — Neuro-Symbolic Pre-Grader Wiring in #submitStudyTurn', () => {
  function createTestRouter(opts?: { offlineMode?: boolean; fakeLlmVerdict?: 'pass' | 'miss' }) {
    const dataDir = makeTempDir('soc-router-grader-');
    const paths = ensureDataDirectories(dataDir);
    const mig = runMigrations({ dataDir });
    const writerQueue = new SingleWriterQueue(paths.dbPath);
    const recovery = runBootCrashRecovery(writerQueue, dataDir);
    const secretsStore = new SecretsStore();
    const settingsStore = new SettingsStore(dataDir);
    settingsStore.update({ offlineMode: opts?.offlineMode ?? true });

    let capturedPrompt = '';
    const budgetGate = new SpendBudgetGate({ monthlyCapUsd: 25 });
    const providerRouter = new ProviderRouter({
      budgetGate,
      getApiKey: () => (opts?.offlineMode === false ? 'sk-test-key' : null),
      offlineMode: opts?.offlineMode ?? true,
    });

    if (opts?.offlineMode === false) {
      secretsStore.inject({ opencode_go: 'sk-test-key' });
      // Stub completeText & completeStructured so no real network calls happen
      providerRouter.completeText = (async () => ({
        text: 'State Newton second law.',
        tierUsed: 'primary_cloud' as const,
        offlineFallback: false,
        providerId: 'opencode_go' as const,
        modelId: 'test-model',
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
      })) as typeof providerRouter.completeText;

      providerRouter.completeStructured = (async (req) => {
        const msg = req.messages.map((m) => m.content).join('\n');
        capturedPrompt = capturedPrompt ? `${capturedPrompt}\n---\n${msg}` : msg;
        return {
          data: {
            verdict: opts.fakeLlmVerdict ?? 'pass',
            feedbackMd: 'LLM coaching response.',
            nextQuestion: 'Next question?',
          },
          rawText: '{}',
          tierUsed: 'primary_cloud' as const,
          offlineFallback: false,
          providerId: 'opencode_go' as const,
          modelId: 'test-model',
          usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
        };
      }) as typeof providerRouter.completeStructured;
    }

    const router = new CoreRpcRouter({
      dataDir,
      dbPath: paths.dbPath,
      appliedMigrations: mig.appliedMigrations,
      recovery,
      startedAtMs: Date.now(),
      writerQueue,
      secretsStore,
      settingsStore,
      budgetGate,
      providerRouter,
      onShutdownRequested: () => undefined,
    });

    return {
      router,
      writerQueue,
      getCapturedPrompt: () => capturedPrompt,
    };
  }

  async function seedConceptAndProp(
    writerQueue: SingleWriterQueue,
    conceptTitle: string,
    statement: string,
  ): Promise<string> {
    const conceptId = `concept-${randomUUID()}`;
    const propId = `prop-${randomUUID()}`;
    const now = new Date().toISOString();
    await writerQueue.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, created_at, updated_at)
         VALUES (?, ?, ?, 'test', 0, ?, ?)`,
      ).run(conceptId, `test.${conceptId}`, conceptTitle, now, now);
      db.prepare(
        `INSERT INTO propositions (id, concept_id, kind, statement, verification_status, created_at, updated_at)
         VALUES (?, ?, 'fact', ?, 'human_confirmed', ?, ?)`,
      ).run(propId, conceptId, statement, now, now);
    });
    return conceptId;
  }

  it('catches polarity inversion offline in study.submitTurn and includes diagnostic feedback', async () => {
    const { router, writerQueue } = createTestRouter({ offlineMode: true });
    try {
      const conceptId = await seedConceptAndProp(
        writerQueue,
        'Frank-Starling Law',
        'Increased preload increases stroke volume via myocardial sarcomere stretch.',
      );

      const startRes = await router.handleRawMessage({
        id: '1',
        method: 'study.startSession',
        params: { conceptId, mode: 'alvar_learn' },
      });
      expect(startRes.ok).toBe(true);
      const sessionId = (startRes.result as { sessionId: string }).sessionId;

      const turnRes = await router.handleRawMessage({
        id: '2',
        method: 'study.submitTurn',
        params: {
          sessionId,
          learnerInput: 'Increased preload decreases stroke volume via myocardial sarcomere stretch.',
          statedConfidence: 0.9,
          action: 'answer',
        },
      });
      expect(turnRes.ok).toBe(true);
      const turn = turnRes.result as {
        verdict: string;
        highConfidenceMisconception: boolean;
        feedbackMd: string;
      };
      expect(turn.verdict).toBe('miss');
      expect(turn.highConfidenceMisconception).toBe(true);
      expect(turn.feedbackMd.toLowerCase()).toContain('polarity reversal');
    } finally {
      writerQueue.close();
    }
  });

  it('enforces binding deterministic verdict even when online LLM tries to override it', async () => {
    // Configure mock LLM to erroneously return 'pass' on wrong math `a = F * m`
    const { router, writerQueue, getCapturedPrompt } = createTestRouter({
      offlineMode: false,
      fakeLlmVerdict: 'pass',
    });
    try {
      const conceptId = await seedConceptAndProp(writerQueue, 'Newton Second Law', 'F = m*a');

      const startRes = await router.handleRawMessage({
        id: '1',
        method: 'study.startSession',
        params: { conceptId, mode: 'alvar_learn' },
      });
      expect(startRes.ok).toBe(true);
      const sessionId = (startRes.result as { sessionId: string }).sessionId;

      const wrongMathTurn = await router.handleRawMessage({
        id: '2',
        method: 'study.submitTurn',
        params: {
          sessionId,
          learnerInput: 'a = F * m',
          statedConfidence: 0.85,
          action: 'answer',
        },
      });
      expect(wrongMathTurn.ok).toBe(true);
      const result = wrongMathTurn.result as {
        verdict: string;
        highConfidenceMisconception: boolean;
      };
      // Deterministic symbolic math engine MUST override LLM's false 'pass'!
      expect(result.verdict).toBe('miss');
      expect(result.highConfidenceMisconception).toBe(true);
      expect(getCapturedPrompt()).toContain('BINDING GROUND TRUTH');
      expect(getCapturedPrompt()).toContain('Verdict: miss');
    } finally {
      writerQueue.close();
    }
  });
});
