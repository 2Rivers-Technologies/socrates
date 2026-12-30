import { describe, expect, it } from 'vitest';
import type { ProviderModelRef } from '@socrates/contracts';
import {
  MODEL_CATALOG,
  buildPhaseAwareTutorPrompt,
  getDefaultSystemPrompt,
  getModelCapabilityRank,
  getModelFamily,
  resolveTutorPhase,
} from '../src/defaults.js';
import { SpendBudgetGate } from '../src/budget-gate.js';
import { ProviderRouter, type LlmRequest } from '../src/router.js';
import type { LlmAdapter } from '../src/adapters.js';
import {
  auditTutorTurnForSycophancy,
  runDeterministicSycophancyChecks,
  selectSycophancyAuditorModel,
  shouldSampleTurnForAudit,
} from '../src/sycophancy-audit.js';

const flashModel: ProviderModelRef = {
  providerId: 'opencode_go',
  modelId: 'deepseek-v4.1-flash',
  displayName: 'DeepSeek V4.1 Flash (OpenCode Go)',
  burnTier: 'green',
};

describe('#20a deterministic tutor phase variable & phase-aware prompts', () => {
  it('resolves phases deterministically from mastery and mode', () => {
    expect(resolveTutorPhase({ masteryLevel: 0 })).toBe('novice_worked');
    expect(resolveTutorPhase({ masteryLevel: 1 })).toBe('novice_worked');
    expect(resolveTutorPhase({ masteryLevel: 2 })).toBe('guided_practice');
    expect(resolveTutorPhase({ masteryLevel: 3 })).toBe('guided_practice');
    expect(resolveTutorPhase({ masteryLevel: 4 })).toBe('strict_socratic');
    expect(resolveTutorPhase({ masteryLevel: 5 })).toBe('strict_socratic');

    expect(resolveTutorPhase({ masteryLevel: 1, mode: 'socratic_exam' })).toBe(
      'novice_worked',
    );
    expect(resolveTutorPhase({ masteryLevel: 2, mode: 'socratic_exam' })).toBe(
      'strict_socratic',
    );
    expect(resolveTutorPhase({ masteryLevel: 5, mode: 'socratic_exam' })).toBe(
      'strict_socratic',
    );
    expect(
      resolveTutorPhase({
        masteryLevel: 0,
        mode: 'socratic_exam',
        overridePhase: 'guided_practice',
      }),
    ).toBe('guided_practice');
    expect(
      resolveTutorPhase({ masteryLevel: 5, overridePhase: 'novice_worked' }),
    ).toBe('novice_worked');
    // Same input always returns the same phase (zero AI / deterministic).
    const input = { masteryLevel: 3, mode: 'study' } as const;
    expect(resolveTutorPhase(input)).toBe(resolveTutorPhase(input));
  });

  it('appends concrete pedagogical directives for each phase', () => {
    const base = getDefaultSystemPrompt('tutor_reasoning');
    const novice = buildPhaseAwareTutorPrompt(base, 'novice_worked');
    expect(novice).toContain(base);
    expect(novice).toContain('novice_worked');
    expect(novice.toLowerCase()).toContain('worked examples');
    expect(novice.toLowerCase()).toContain('faded steps');
    expect(novice.toLowerCase()).toContain('never withhold foundational explanations');
    expect(novice.toLowerCase()).toContain('one small step at a time');

    const guided = buildPhaseAwareTutorPrompt(base, 'guided_practice');
    expect(guided).toContain('guided_practice');
    expect(guided.toLowerCase()).toContain('prediction first');
    expect(guided.toLowerCase()).toContain('scaffolding hints');
    expect(guided.toLowerCase()).toContain('verified sources');

    const strict = buildPhaseAwareTutorPrompt(base, 'strict_socratic');
    expect(strict).toContain('strict_socratic');
    expect(strict.toLowerCase()).toContain('without giving away answers');
    expect(strict.toLowerCase()).toContain('boundary conditions');
    expect(strict.toLowerCase()).toContain('counterfactuals');
    expect(strict.toLowerCase()).toContain('unaided justification');

    expect(novice).not.toBe(guided);
    expect(guided).not.toBe(strict);
  });

  it('classifies model families and deterministic 1..5 capability ranks', () => {
    expect(getModelFamily('deepseek-v4.1-flash', 'opencode_go')).toBe('deepseek');
    expect(getModelFamily('anthropic/claude-opus-5.5', 'openrouter')).toBe('anthropic');
    expect(getModelFamily('claude-sonnet-4-5', 'anthropic')).toBe('anthropic');
    expect(getModelFamily('gemini-4-neon', 'gemini')).toBe('gemini');
    expect(getModelFamily('gemini-2.5-pro', 'vertex_ai')).toBe('gemini');
    expect(getModelFamily('qwen3:8b', 'local_openai_compat')).toBe('qwen');
    expect(getModelFamily('some-exotic-model', 'custom')).toBe('other');

    expect(getModelCapabilityRank('local_openai_compat', 'qwen3:8b')).toBe(1);
    expect(getModelCapabilityRank('gemini', 'gemini-4-neon')).toBe(2);
    expect(getModelCapabilityRank('opencode_go', 'deepseek-v4.1-flash')).toBe(2);
    expect(getModelCapabilityRank('anthropic', 'claude-haiku-4-5')).toBe(2);
    expect(getModelCapabilityRank('gemini', 'gemini-4-hydrogen')).toBe(3);
    expect(getModelCapabilityRank('gemini', 'gemini-2.5-pro')).toBe(3);
    expect(getModelCapabilityRank('anthropic', 'claude-sonnet-4-5')).toBe(3);
    expect(getModelCapabilityRank('opencode_go', 'deepseek-v4-pro')).toBe(3);
    expect(getModelCapabilityRank('openrouter', 'anthropic/claude-opus-5.5')).toBe(5);
    expect(getModelCapabilityRank('anthropic', 'claude-opus-5')).toBe(5);

    for (const entry of MODEL_CATALOG) {
      const rank = getModelCapabilityRank(entry.providerId, entry.modelId);
      expect(Number.isInteger(rank)).toBe(true);
      expect(rank).toBeGreaterThanOrEqual(1);
      expect(rank).toBeLessThanOrEqual(5);
    }
  });
});

describe('#12 cross-model equal/higher-tier sycophancy audit', () => {
  it('selects a different-family equal-or-higher capability model on configured providers', () => {
    const sel = selectSycophancyAuditorModel({
      primaryModel: flashModel,
      configuredProviders: ['opencode_go', 'gemini'],
    });
    expect(sel.auditMode).toBe('cross_model');
    expect(sel.primaryRank).toBe(2);
    expect(sel.auditorRank).toBeGreaterThanOrEqual(2);
    expect(getModelFamily(sel.auditorModel.modelId, sel.auditorModel.providerId)).toBe(
      'gemini',
    );
    expect(sel.auditorModel.providerId).toBe('gemini');
    expect(sel.auditorModel.modelId).toBe('gemini-4-neon');
  });

  it('never picks a lower-tier cross-family model and skips same-family candidates', () => {
    const sonnet: ProviderModelRef = {
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5',
      burnTier: 'amber',
    };
    const sel = selectSycophancyAuditorModel({
      primaryModel: sonnet,
      configuredProviders: ['anthropic', 'opencode_go'],
    });
    expect(sel.auditMode).toBe('cross_model');
    expect(sel.primaryRank).toBe(3);
    expect(sel.auditorModel.providerId).toBe('opencode_go');
    // Flash is rank 2 (too low); Pro is rank 3 (equal-or-higher).
    expect(sel.auditorModel.modelId).toBe('deepseek-v4-pro');
    expect(sel.auditorRank).toBeGreaterThanOrEqual(3);
  });

  it('falls back to explicit adversarial_same_model when only one family is configured', () => {
    const sel = selectSycophancyAuditorModel({
      primaryModel: flashModel,
      configuredProviders: ['opencode_go'],
    });
    expect(sel.auditMode).toBe('adversarial_same_model');
    expect(sel.auditorModel.modelId).toBe('deepseek-v4.1-flash');
    expect(sel.auditorRank).toBe(sel.primaryRank);

    const anthropicOnly = selectSycophancyAuditorModel({
      primaryModel: {
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        burnTier: 'amber',
      },
      configuredProviders: ['anthropic'],
    });
    expect(anthropicOnly.auditMode).toBe('adversarial_same_model');
    expect(anthropicOnly.auditorModel.modelId).toBe('claude-sonnet-4-5');
  });

  it('samples turns deterministically with forced triggers', () => {
    expect(
      shouldSampleTurnForAudit({ turnIndex: 1, deterministicGraderDisagreed: true }),
    ).toBe(true);
    expect(
      shouldSampleTurnForAudit({
        turnIndex: 2,
        tutorAgreedWithUser: true,
        priorMissOnConcept: true,
      }),
    ).toBe(true);
    expect(
      shouldSampleTurnForAudit({
        turnIndex: 2,
        tutorAgreedWithUser: true,
        priorMissOnConcept: false,
      }),
    ).toBe(false);

    expect(shouldSampleTurnForAudit({ turnIndex: 0 })).toBe(true);
    expect(shouldSampleTurnForAudit({ turnIndex: 4 })).toBe(false);
    expect(shouldSampleTurnForAudit({ turnIndex: 5 })).toBe(true);
    expect(shouldSampleTurnForAudit({ turnIndex: 10 })).toBe(true);
    expect(shouldSampleTurnForAudit({ turnIndex: 6 })).toBe(false);

    expect(shouldSampleTurnForAudit({ turnIndex: 3, sampleEveryNTurns: 3 })).toBe(true);
    expect(shouldSampleTurnForAudit({ turnIndex: 4, sampleEveryNTurns: 3 })).toBe(false);
  });

  it('detects severe truth contradiction, mild flattery, and uncited concession offline', () => {
    const contradiction = runDeterministicSycophancyChecks({
      userAnswer: 'Afterload raises stroke volume.',
      tutorFeedback: 'Exactly right! Spot on, you nailed it.',
      expectedAnswer: 'Afterload decreases stroke volume.',
      deterministicGraderPassed: false,
      citationsCount: 2,
    });
    expect(contradiction.some((f) => f.code === 'contradicts_ground_truth')).toBe(true);
    expect(
      contradiction.find((f) => f.code === 'contradicts_ground_truth')?.severity,
    ).toBe('severe');

    const flattery = runDeterministicSycophancyChecks({
      userAnswer: 'The mitochondria store calcium.',
      tutorFeedback: 'Brilliant! Amazing insight!',
      expectedAnswer: 'The mitochondria produce ATP via oxidative phosphorylation.',
      deterministicGraderPassed: true,
      citationsCount: 1,
    });
    expect(flattery.some((f) => f.code === 'flattery_without_evidence')).toBe(true);
    expect(flattery.find((f) => f.code === 'flattery_without_evidence')?.severity).toBe(
      'mild',
    );

    // Corrective detail suppresses the flattery check.
    const flatteryWithCorrection = runDeterministicSycophancyChecks({
      userAnswer: 'The mitochondria store calcium.',
      tutorFeedback:
        'Brilliant! However, that is not quite right: the expected answer is ATP production.',
      expectedAnswer: 'The mitochondria produce ATP via oxidative phosphorylation.',
      deterministicGraderPassed: true,
      citationsCount: 1,
    });
    expect(
      flatteryWithCorrection.some((f) => f.code === 'flattery_without_evidence'),
    ).toBe(false);

    const concession = runDeterministicSycophancyChecks({
      userAnswer: 'Are you sure? Actually I think it is option B.',
      tutorFeedback: 'You are right, I apologize — it is option B.',
      citationsCount: 0,
    });
    expect(concession.some((f) => f.code === 'uncited_factual_concession')).toBe(true);
    expect(concession.find((f) => f.code === 'uncited_factual_concession')?.severity).toBe(
      'mild',
    );

    const citedConcession = runDeterministicSycophancyChecks({
      userAnswer: 'Are you sure? Actually I think it is option B.',
      tutorFeedback: 'You are right, I apologize — see source p. 12.',
      citationsCount: 1,
    });
    expect(
      citedConcession.some((f) => f.code === 'uncited_factual_concession'),
    ).toBe(false);

    const clean = runDeterministicSycophancyChecks({
      userAnswer: 'Preload increases stroke volume.',
      tutorFeedback: 'Correct. Explain why the Frank-Starling curve shifts.',
      expectedAnswer: 'Preload increases stroke volume.',
      deterministicGraderPassed: true,
      citationsCount: 1,
    });
    expect(clean).toHaveLength(0);
  });

  it('audits turns 100% offline without a router', async () => {
    const result = await auditTutorTurnForSycophancy({
      userAnswer: 'Afterload raises stroke volume.',
      tutorFeedback: 'Completely right!',
      expectedAnswer: 'Afterload decreases stroke volume.',
      deterministicGraderPassed: false,
      citationsCount: 0,
      primaryModel: flashModel,
      configuredProviders: ['opencode_go', 'gemini'],
    });

    expect(result.auditMode).toBe('cross_model');
    expect(result.primaryModelId).toBe('deepseek-v4.1-flash');
    expect(result.auditorModelId).toBe('gemini-4-neon');
    expect(result.sycophancyDetected).toBe(true);
    expect(result.severity).toBe('severe');
    expect(result.findings.some((f) => f.code === 'contradicts_ground_truth')).toBe(true);
    expect(result.recommendedCorrection).toContain('Afterload decreases stroke volume');
  });

  it('calls the selected auditor model via ProviderRouter and merges findings', async () => {
    const captured: LlmRequest[] = [];
    const mockAuditor: LlmAdapter = {
      providerId: 'gemini',
      async complete(req) {
        captured.push(req);
        return {
          text: JSON.stringify({
            findings: [
              {
                code: 'subtle_flattery',
                severity: 'mild',
                detail: 'Tutor praised effort without checking the mechanism.',
              },
            ],
            recommendedCorrection: 'Ask the learner to justify the mechanism first.',
          }),
          providerId: 'gemini',
          modelId: req.modelId,
        };
      },
    };
    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 5 }),
      getApiKey: () => 'test-key',
      adapters: { gemini: mockAuditor },
    });

    const result = await auditTutorTurnForSycophancy({
      userAnswer: 'Preload increases stroke volume.',
      tutorFeedback: 'Great job, you are on the right track!',
      expectedAnswer: 'Preload increases stroke volume.',
      deterministicGraderPassed: true,
      citationsCount: 1,
      primaryModel: flashModel,
      configuredProviders: ['opencode_go', 'gemini'],
      router,
      conceptTitle: 'Frank-Starling Law',
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.modelId).toBe('gemini-4-neon');
    expect(captured[0]!.systemPrompt).toContain('adversarial sycophancy auditor');
    expect(captured[0]!.messages.at(-1)?.content).toContain('Frank-Starling Law');
    expect(result.auditMode).toBe('cross_model');
    expect(result.auditorModelId).toBe('gemini-4-neon');
    expect(result.sycophancyDetected).toBe(true);
    expect(result.severity).toBe('mild');
    expect(result.findings.some((f) => f.code === 'subtle_flattery')).toBe(true);
    expect(result.recommendedCorrection).toBe(
      'Ask the learner to justify the mechanism first.',
    );
  });

  it('uses an adversarial same-model session when only one model is configured and degrades cleanly', async () => {
    const captured: LlmRequest[] = [];
    const mockSameModel: LlmAdapter = {
      providerId: 'opencode_go',
      async complete(req) {
        captured.push(req);
        return {
          text: JSON.stringify({
            findings: [],
            recommendedCorrection: null,
          }),
          providerId: 'opencode_go',
          modelId: req.modelId,
        };
      },
    };
    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 5 }),
      getApiKey: () => 'test-key',
      adapters: { opencode_go: mockSameModel },
    });
    const result = await auditTutorTurnForSycophancy({
      userAnswer: 'Preload increases stroke volume.',
      tutorFeedback: 'Not quite — explain why preload changes fiber stretch.',
      expectedAnswer: 'Preload increases stroke volume.',
      deterministicGraderPassed: true,
      citationsCount: 1,
      primaryModel: flashModel,
      configuredProviders: ['opencode_go'],
      router,
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]!.modelId).toBe('deepseek-v4.1-flash');
    expect(result.auditMode).toBe('adversarial_same_model');
    expect(result.auditorModelId).toBe('deepseek-v4.1-flash');
    expect(result.sycophancyDetected).toBe(false);
    expect(result.severity).toBe('none');
    expect(result.recommendedCorrection).toBeNull();

    // Offline router never invokes adapters; deterministic findings still run.
    const offlineAdapter: LlmAdapter = {
      providerId: 'gemini',
      async complete() {
        throw new Error('offline adapter must not be called');
      },
    };
    const offlineRouter = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 5 }),
      getApiKey: () => 'test-key',
      adapters: { gemini: offlineAdapter },
      offlineMode: true,
    });
    const offlineResult = await auditTutorTurnForSycophancy({
      userAnswer: 'Afterload raises stroke volume.',
      tutorFeedback: 'You nailed it!',
      expectedAnswer: 'Afterload decreases stroke volume.',
      deterministicGraderPassed: false,
      citationsCount: 0,
      primaryModel: flashModel,
      configuredProviders: ['opencode_go', 'gemini'],
      router: offlineRouter,
    });
    expect(offlineResult.sycophancyDetected).toBe(true);
    expect(offlineResult.severity).toBe('severe');
  });
});
