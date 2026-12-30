import { z } from 'zod';

export const QuestionOriginSchema = z.enum([
  'official_key',
  'textbook_source',
  'ai_generated',
  'unknown',
]);

export type QuestionOrigin = z.infer<typeof QuestionOriginSchema>;

export const McqCandidateSchema = z
  .object({
    stem: z.string().min(1),
    options: z.array(z.string().min(1)).min(3).max(5),
    correctIndex: z.number().int().nonnegative(),
    explanation: z.string().min(1),
    includesIdkOption: z.literal(true),
    origin: QuestionOriginSchema.optional().default('unknown'),
    upstreamConfidence: z.number().min(0).max(1).optional(),
  })
  .refine((val) => val.correctIndex < val.options.length, {
    message: 'correctIndex must be within options bounds',
    path: ['correctIndex'],
  });

/** Input shape accepts an omitted origin; parsed output defaults to 'unknown'. */
export type McqCandidate = z.input<typeof McqCandidateSchema>;

export interface BlindSolvePrompt {
  stem: string;
  options: string[];
}

export const BlindSolveResultSchema = z.object({
  chosenIndex: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(1),
  ambiguousOptions: z.array(z.number().int().nonnegative()),
  reasoning: z.string(),
});

export type BlindSolveResult = z.infer<typeof BlindSolveResultSchema>;

export type BlindSolveFn = (
  prompt: BlindSolvePrompt,
) => Promise<BlindSolveResult> | BlindSolveResult;

export interface McqVerificationResult {
  solverVerified: boolean;
  reason: string;
  blindSolveResult: BlindSolveResult | null;
  bypassed?: boolean;
}

export interface McqVerificationOptions {
  origin?: QuestionOrigin;
  upstreamConfidence?: number;
}

const McqVerificationOptionsSchema = z.object({
  origin: QuestionOriginSchema.optional(),
  upstreamConfidence: z.number().min(0).max(1).optional(),
});

export const BLIND_SOLVER_MIN_CONFIDENCE = 0.7;
export const HIGH_CONFIDENCE_BYPASS_THRESHOLD = 0.85;

export async function verifyMcqWithBlindSolver(
  candidate: McqCandidate,
  blindSolveFn: BlindSolveFn,
  options?: McqVerificationOptions,
): Promise<McqVerificationResult> {
  const parsed = McqCandidateSchema.parse(candidate);
  const parsedOptions = McqVerificationOptionsSchema.parse(options ?? {});
  const origin: QuestionOrigin = parsedOptions.origin ?? parsed.origin ?? 'unknown';
  const upstreamConfidence =
    parsedOptions.upstreamConfidence ?? parsed.upstreamConfidence;

  // Trusted official/textbook keys bypass the blind solver entirely.
  if (origin === 'official_key' || origin === 'textbook_source') {
    return {
      solverVerified: true,
      bypassed: true,
      reason: 'bypassed_trusted_origin',
      blindSolveResult: null,
    };
  }

  // High-confidence non-AI items skip the solver to avoid over-specification
  // degradation (4-6 pp) documented for strong upstream confidence.
  if (
    origin !== 'ai_generated' &&
    upstreamConfidence !== undefined &&
    upstreamConfidence >= HIGH_CONFIDENCE_BYPASS_THRESHOLD
  ) {
    return {
      solverVerified: true,
      bypassed: true,
      reason: 'bypassed_high_confidence',
      blindSolveResult: null,
    };
  }

  // Strictly omit correctIndex and explanation so the solver is truly blind.
  const blindPrompt: BlindSolvePrompt = {
    stem: parsed.stem,
    options: [...parsed.options],
  };

  const rawResult = await blindSolveFn(blindPrompt);
  const blindSolveResult = BlindSolveResultSchema.parse(rawResult);

  if (blindSolveResult.ambiguousOptions.length > 0) {
    return {
      solverVerified: false,
      bypassed: false,
      reason: `ambiguous_options: [${blindSolveResult.ambiguousOptions.join(', ')}]`,
      blindSolveResult,
    };
  }

  if (blindSolveResult.chosenIndex !== parsed.correctIndex) {
    return {
      solverVerified: false,
      bypassed: false,
      reason: `key_mismatch: blind_solver=${blindSolveResult.chosenIndex} expected=${parsed.correctIndex}`,
      blindSolveResult,
    };
  }

  if (blindSolveResult.confidence < BLIND_SOLVER_MIN_CONFIDENCE) {
    return {
      solverVerified: false,
      bypassed: false,
      reason: `low_confidence: ${blindSolveResult.confidence.toFixed(2)} < ${BLIND_SOLVER_MIN_CONFIDENCE}`,
      blindSolveResult,
    };
  }

  return {
    solverVerified: true,
    bypassed: false,
    reason: 'verified_unambiguous',
    blindSolveResult,
  };
}
