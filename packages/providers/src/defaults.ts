import type {
  BurnTier,
  ProviderModelRef,
  ProviderRoleSlot,
  RoleSlotSettings,
  SttEngineId,
} from '@socrates/contracts';

export interface CatalogModelEntry extends ProviderModelRef {
  supportedSlots: ProviderRoleSlot[];
  notes: string;
}

export const MODEL_CATALOG: readonly CatalogModelEntry[] = [
  // OpenCode Go ($10/mo student-friendly subscription)
  {
    providerId: 'opencode_go',
    modelId: 'deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash (OpenCode Go)',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0.14,
    estimatedOutputUsdPer1M: 0.28,
    supportedSlots: ['tutor_reasoning', 'fast_inline', 'course_builder'],
    notes: 'Fast, ultra-low-cost reasoning included in OpenCode Go ($10/mo).',
  },
  {
    providerId: 'opencode_go',
    modelId: 'deepseek-v4-pro',
    displayName: 'DeepSeek V4 Pro (OpenCode Go)',
    burnTier: 'amber',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0.55,
    estimatedOutputUsdPer1M: 2.19,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: 'Deeper reasoning for complex multi-step derivations.',
  },

  // OpenRouter
  {
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash (OpenRouter)',
    burnTier: 'green',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 0.15,
    estimatedOutputUsdPer1M: 0.30,
    supportedSlots: ['tutor_reasoning', 'fast_inline', 'course_builder'],
    notes: 'Cheap pay-as-you-go API; supports :online web grounding.',
  },
  {
    providerId: 'openrouter',
    modelId: 'anthropic/claude-opus-5.5',
    displayName: 'Claude Opus 5.5 (OpenRouter)',
    burnTier: 'red',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 15.0,
    estimatedOutputUsdPer1M: 75.0,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: 'Frontier reasoning model — high burn tier.',
  },

  // Google Gemini
  {
    providerId: 'gemini',
    modelId: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    burnTier: 'green',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 0.10,
    estimatedOutputUsdPer1M: 0.40,
    supportedSlots: ['fast_inline', 'tutor_reasoning', 'course_builder'],
    notes: 'Low-latency Gemini tier with native Google Search grounding.',
  },
  {
    providerId: 'gemini',
    modelId: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    burnTier: 'amber',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 1.25,
    estimatedOutputUsdPer1M: 5.0,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: 'Balanced Gemini reasoning & structured synthesis.',
  },
  {
    providerId: 'gemini',
    modelId: 'gemini-nano-banana-3',
    displayName: 'Gemini Nano Banana 3',
    burnTier: 'amber',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0.30,
    estimatedOutputUsdPer1M: 3.50,
    supportedSlots: ['image_gen'],
    notes: 'Diagram & layered 2.5D illustration generation (~300-580 diagrams per $10 credit).',
  },
  {
    providerId: 'gemini',
    modelId: 'gemini-live-duplex-1',
    displayName: 'Gemini Live Duplex 1',
    burnTier: 'red',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 3.0,
    estimatedOutputUsdPer1M: 12.0,
    supportedSlots: ['live_voice'],
    notes: 'Real-time duplex voice tutor with 10-min silence auto-disconnect & 15s spend heartbeats.',
  },
  {
    providerId: 'gemini',
    modelId: 'veo-3',
    displayName: 'Google Veo 3',
    burnTier: 'red',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 10.0,
    estimatedOutputUsdPer1M: 40.0,
    supportedSlots: ['video_gen'],
    notes: 'Opt-in cloud video generation; requires cost preview before dispatch.',
  },

  // Google Vertex AI (Express API Key or User ADC JSON)
  {
    providerId: 'vertex_ai',
    modelId: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash (Vertex AI)',
    burnTier: 'green',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 0.15,
    estimatedOutputUsdPer1M: 0.60,
    supportedSlots: ['tutor_reasoning', 'fast_inline', 'course_builder'],
    notes: 'Fast Gemini 2.5 Flash billed via Google Cloud Vertex AI credits.',
  },
  {
    providerId: 'vertex_ai',
    modelId: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro (Vertex AI)',
    burnTier: 'amber',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 1.25,
    estimatedOutputUsdPer1M: 10.0,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: 'Deep reasoning Gemini 2.5 Pro billed via Google Cloud Vertex AI credits.',
  },
  {
    providerId: 'vertex_ai',
    modelId: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon (Vertex AI)',
    burnTier: 'green',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 0.10,
    estimatedOutputUsdPer1M: 0.40,
    supportedSlots: ['fast_inline', 'tutor_reasoning', 'course_builder'],
    notes: 'Low-latency Gemini 4 Neon via Vertex AI with Google Search grounding.',
  },
  {
    providerId: 'vertex_ai',
    modelId: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen (Vertex AI)',
    burnTier: 'amber',
    supportsWebGrounding: true,
    estimatedInputUsdPer1M: 1.25,
    estimatedOutputUsdPer1M: 5.0,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: 'Balanced Gemini 4 Hydrogen reasoning via Vertex AI.',
  },

  // Anthropic
  {
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    burnTier: 'amber',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 3.0,
    estimatedOutputUsdPer1M: 15.0,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: 'Strong pedagogical nuance and structured JSON compliance.',
  },
  {
    providerId: 'anthropic',
    modelId: 'claude-haiku-4-5',
    displayName: 'Claude Haiku 4.5',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0.80,
    estimatedOutputUsdPer1M: 4.0,
    supportedSlots: ['fast_inline'],
    notes: 'Fast inline explanations and margin replies.',
  },

  // Local OpenAI-Compatible (Ollama / llama.cpp / vLLM)
  {
    providerId: 'local_openai_compat',
    modelId: 'qwen3:8b',
    displayName: 'Qwen 3 8B (Local Ollama/vLLM)',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0,
    estimatedOutputUsdPer1M: 0,
    supportedSlots: ['tutor_reasoning', 'fast_inline', 'course_builder'],
    notes: '$0 local inference via Ollama, llama.cpp, or vLLM.',
  },
  {
    providerId: 'local_openai_compat',
    modelId: 'deepseek-r1:14b',
    displayName: 'DeepSeek R1 14B (Local Ollama/vLLM)',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0,
    estimatedOutputUsdPer1M: 0,
    supportedSlots: ['tutor_reasoning', 'course_builder'],
    notes: '$0 local reasoning model.',
  },

  // Local Code-Only Video (Default for video_gen)
  {
    providerId: 'local_code',
    modelId: 'remotion-code-only',
    displayName: 'Off / Code-Only (Remotion + SVG)',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0,
    estimatedOutputUsdPer1M: 0,
    supportedSlots: ['video_gen'],
    notes: '$0 deterministic local Remotion + SVG walkthroughs; zero cloud video burn.',
  },

  // Speech-to-Text (STT)
  {
    providerId: 'local_stt',
    modelId: 'parakeet-tdt-0.6b-v3',
    displayName: 'Parakeet TDT 0.6B v3 (Local ONNX)',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0,
    estimatedOutputUsdPer1M: 0,
    supportedSlots: ['stt'],
    notes: '$0/min local ONNX STT supporting 25 European languages.',
  },
  {
    providerId: 'local_stt',
    modelId: 'whisper.cpp',
    displayName: 'Whisper.cpp (Local)',
    burnTier: 'green',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0,
    estimatedOutputUsdPer1M: 0,
    supportedSlots: ['stt'],
    notes: '$0/min local STT covering Catalan + 99 languages.',
  },
  {
    providerId: 'cloud_stt',
    modelId: 'whisper-large-v3',
    displayName: 'Cloud Whisper Large v3',
    burnTier: 'amber',
    supportsWebGrounding: false,
    estimatedInputUsdPer1M: 0.36,
    estimatedOutputUsdPer1M: 0,
    supportedSlots: ['stt'],
    notes: 'Optional cloud STT fallback when local hardware is constrained.',
  },
];

const DEFAULT_SYSTEM_PROMPTS: Record<ProviderRoleSlot, string> = {
  tutor_reasoning:
    'You are Socrates, a strict Socratic tutor. Probe one targeted concept at a time, never give away answers prematurely, cite verified course sources, and ask the learner to predict before explaining.',
  fast_inline:
    'You are a concise inline study assistant. Answer margin questions clearly in 2-4 sentences, ground every claim in the provided lesson excerpt, and preserve the learner’s own notes.',
  course_builder:
    'You are a curriculum compiler. Extract atomic propositions, prerequisite DAG edges, and unambiguous multiple-choice or recall questions strictly grounded in contiguous source spans.',
  image_gen:
    'Generate clean, high-contrast educational diagrams with clear spatial hierarchy, minimal text clutter, and accurate anatomical or technical proportions.',
  video_gen:
    'Compose deterministic, step-by-step visual walkthroughs with clear beat pacing and zero decorative filler.',
  live_voice:
    'You are a live duplex voice tutor. Keep turns conversational and under 20 seconds, test active recall frequently, and explicitly note where any analogy breaks down.',
  stt:
    'Transcribe spoken learner explanations verbatim, preserving domain terminology, equations, and self-corrections.',
};

export const DEFAULT_ROLE_SLOTS: readonly RoleSlotSettings[] = [
  {
    slot: 'tutor_reasoning',
    label: 'Socratic Tutor & Reasoning',
    tooltip:
      'Drives Socratic questioning, Alvar learn turns, and deep concept checks. Defaults to low-cost DeepSeek V4.1 Flash.',
    providerId: 'opencode_go',
    modelId: 'deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash (OpenCode Go)',
    burnTier: 'green',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.tutor_reasoning,
  },
  {
    slot: 'fast_inline',
    label: 'Fast Inline & Margins',
    tooltip:
      'Powers quick Riddled margin replies and instant definitions. Defaults to Gemini 4 Neon for sub-second responses.',
    providerId: 'gemini',
    modelId: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    burnTier: 'green',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.fast_inline,
  },
  {
    slot: 'course_builder',
    label: 'Course & Card Builder',
    tooltip:
      'Compiles PDFs and notes into structured lessons, prerequisite graphs, and verified FSRS cards.',
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash (OpenRouter)',
    burnTier: 'green',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.course_builder,
  },
  {
    slot: 'image_gen',
    label: 'Diagram & Image Gen',
    tooltip:
      'Generates layered visualizers and 2.5D illustrations. Uses Gemini Nano Banana 3 (Amber burn tier).',
    providerId: 'gemini',
    modelId: 'gemini-nano-banana-3',
    displayName: 'Gemini Nano Banana 3',
    burnTier: 'amber',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.image_gen,
  },
  {
    slot: 'video_gen',
    label: 'Video Walkthroughs',
    tooltip:
      'Defaults to $0 code-only Remotion/SVG rendering. Cloud video models (Veo/Wan/Kling) are opt-in with cost preview.',
    providerId: 'local_code',
    modelId: 'remotion-code-only',
    displayName: 'Off / Code-Only (Remotion + SVG)',
    burnTier: 'green',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.video_gen,
  },
  {
    slot: 'live_voice',
    label: 'Live Duplex Voice',
    tooltip:
      'Real-time voice tutoring via Gemini Live Duplex 1. Shows a live cents meter and auto-disconnects after 10 minutes of silence.',
    providerId: 'gemini',
    modelId: 'gemini-live-duplex-1',
    displayName: 'Gemini Live Duplex 1',
    burnTier: 'red',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.live_voice,
  },
  {
    slot: 'stt',
    label: 'Speech-to-Text (Thinking Field)',
    tooltip:
      'Transcribes spoken recall locally at $0/min using Parakeet TDT 0.6B v3 (25 EU languages) or Whisper.cpp.',
    providerId: 'local_stt',
    modelId: 'parakeet-tdt-0.6b-v3',
    displayName: 'Parakeet TDT 0.6B v3 (Local ONNX)',
    burnTier: 'green',
    customSystemPrompt: null,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPTS.stt,
  },
];

export function getDefaultSystemPrompt(slot: ProviderRoleSlot): string {
  return DEFAULT_SYSTEM_PROMPTS[slot];
}

export function getEffectiveSystemPrompt(roleSlot: RoleSlotSettings): string {
  return roleSlot.customSystemPrompt ?? roleSlot.defaultSystemPrompt;
}

// ============================================================================
// #20a — Deterministic Tutor Phase Variable (zero AI required)
// ============================================================================

export type TutorPhase = 'novice_worked' | 'guided_practice' | 'strict_socratic';

export interface TutorPhaseResolutionInput {
  masteryLevel: number;
  mode?: string;
  overridePhase?: TutorPhase | null;
}

/**
 * Resolves the pedagogical phase deterministically from mastery level / mode.
 * Never calls an LLM; offline mode and in-app AI both follow the same rule.
 */
export function resolveTutorPhase(input: TutorPhaseResolutionInput): TutorPhase {
  if (input.overridePhase) {
    return input.overridePhase;
  }
  if (input.mode === 'socratic_exam' && input.masteryLevel >= 2) {
    return 'strict_socratic';
  }
  if (input.masteryLevel < 2) {
    return 'novice_worked';
  }
  if (input.masteryLevel <= 3) {
    return 'guided_practice';
  }
  return 'strict_socratic';
}

const TUTOR_PHASE_DIRECTIVES: Record<TutorPhase, string> = {
  novice_worked:
    'Provide clear worked examples and faded steps first; never withhold foundational explanations; verify one small step at a time.',
  guided_practice:
    'Ask for a brief prediction first, supply structured scaffolding hints on misses, and connect reasoning to verified sources.',
  strict_socratic:
    'Probe deeply without giving away answers, test boundary conditions and counterfactuals, and require unaided justification.',
};

/**
 * Appends deterministic pedagogical directives for the resolved phase.
 */
export function buildPhaseAwareTutorPrompt(
  basePrompt: string,
  phase: TutorPhase,
): string {
  const trimmedBase = basePrompt.trimEnd();
  return `${trimmedBase}\n\nPedagogical phase: ${phase}. ${TUTOR_PHASE_DIRECTIVES[phase]}`;
}

// ============================================================================
// Model Family & Capability Tier Metadata (deterministic, no AI)
// ============================================================================

export type ModelFamily = 'deepseek' | 'gemini' | 'anthropic' | 'qwen' | 'other';

export function getModelFamily(modelId: string, providerId?: string): ModelFamily {
  const combined = `${providerId ?? ''} ${modelId}`.toLowerCase();
  if (/deepseek/.test(combined)) return 'deepseek';
  if (/claude|anthropic/.test(combined)) return 'anthropic';
  if (/gemini|veo|nano-banana|vertex/.test(combined)) return 'gemini';
  if (/qwen/.test(combined)) return 'qwen';
  return 'other';
}

/**
 * Deterministic 1..5 capability tier so equal-or-higher sycophancy auditing
 * is explicit and reproducible: local 8B = 1, flash/neon/haiku = 2,
 * hydrogen/pro/sonnet = 3, frontier (gpt-5/o-series/ultra) = 4, opus = 5.
 */
export function getModelCapabilityRank(providerId: string, modelId: string): number {
  const lowerModel = modelId.toLowerCase();
  const lowerProvider = (providerId ?? '').toLowerCase();

  if (/opus/.test(lowerModel)) return 5;
  if (/gpt-5|\bo3\b|\bo4\b|ultra/.test(lowerModel)) return 4;
  if (/sonnet|hydrogen/.test(lowerModel)) return 3;

  const isLocal =
    lowerProvider.startsWith('local') ||
    /:\s*\d+(?:\.\d+)?b\b/.test(lowerModel) ||
    /(?:^|[-_])(?:\d+(?:\.\d+)?)b\b/.test(lowerModel);
  if (isLocal) {
    const sizeMatch = lowerModel.match(/(\d+(?:\.\d+)?)b\b/);
    if (sizeMatch) {
      const billions = Number.parseFloat(sizeMatch[1]!);
      if (billions <= 9) return 1;
      if (billions <= 30) return 2;
      return 3;
    }
    return 1;
  }

  if (/deepseek.*pro|gemini.*pro|\bpro\b/.test(lowerModel)) return 3;
  if (/flash|neon|haiku|mini|nano|turbo|lite/.test(lowerModel)) return 2;
  if (/r1|reason/.test(lowerModel)) return 3;
  if (/banana|veo|duplex/.test(lowerModel)) return 2;
  if (/parakeet|whisper|remotion|stt/.test(lowerModel) || lowerProvider.includes('stt')) {
    return 1;
  }
  return lowerProvider.startsWith('local') || lowerProvider === 'local_code' ? 1 : 2;
}

export function findCatalogModel(
  providerId: string,
  modelId: string,
): CatalogModelEntry | undefined {
  return MODEL_CATALOG.find(
    (entry) => entry.providerId === providerId && entry.modelId === modelId,
  );
}

export type RoleSlotOverride = Partial<Omit<RoleSlotSettings, 'slot'>> & {
  slot?: ProviderRoleSlot;
};

export function resolveRoleSlots(
  overrides?:
    | Partial<Record<ProviderRoleSlot, RoleSlotOverride>>
    | Array<RoleSlotOverride & { slot: ProviderRoleSlot }>,
): RoleSlotSettings[] {
  const overrideMap = new Map<ProviderRoleSlot, RoleSlotOverride>();

  if (Array.isArray(overrides)) {
    for (const item of overrides) {
      overrideMap.set(item.slot, item);
    }
  } else if (overrides) {
    for (const [slot, value] of Object.entries(overrides) as Array<
      [ProviderRoleSlot, RoleSlotOverride | undefined]
    >) {
      if (value) {
        overrideMap.set(slot, value);
      }
    }
  }

  return DEFAULT_ROLE_SLOTS.map((base) => {
    const patch = overrideMap.get(base.slot);
    if (!patch) {
      return { ...base };
    }

    const customSystemPrompt =
      patch.customSystemPrompt === null
        ? null
        : patch.customSystemPrompt !== undefined
          ? patch.customSystemPrompt
          : base.customSystemPrompt;

    const providerId = patch.providerId ?? base.providerId;
    const modelId = patch.modelId ?? base.modelId;
    const catalogMatch = findCatalogModel(providerId, modelId);

    const burnTier: BurnTier =
      patch.burnTier ?? catalogMatch?.burnTier ?? base.burnTier;

    return {
      ...base,
      ...patch,
      slot: base.slot,
      providerId,
      modelId,
      displayName: patch.displayName ?? catalogMatch?.displayName ?? base.displayName,
      burnTier,
      customSystemPrompt,
      defaultSystemPrompt: base.defaultSystemPrompt,
    };
  });
}
