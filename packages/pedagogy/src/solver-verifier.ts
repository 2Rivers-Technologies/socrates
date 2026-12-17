import { z } from 'zod';

export const McqCandidateSchema = z
  .object({
    stem: z.string().min(1),
    options: z.array(z.string().min(1)).min(3).max(5),
    correctIndex: z.number().int().nonnegative(),
    explanation: z.string().min(1),
    includesIdkOption: z.literal(true),
  })
  .refine((val) => val.correctIndex < val.options.length, {
    message: 'correctIndex must be within options bounds',
    path: ['correctIndex'],
  });

export type McqCandidate = z.infer<typeof McqCandidateSchema>;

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
  blindSolveResult: BlindSolveResult;
}

export const BLIND_SOLVER_MIN_CONFIDENCE = 0.7;

export async function verifyMcqWithBlindSolver(
  candidate: McqCandidate,
  blindSolveFn: BlindSolveFn,
): Promise<McqVerificationResult> {
  const parsed = McqCandidateSchema.parse(candidate);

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
      reason: `ambiguous_options: [${blindSolveResult.ambiguousOptions.join(', ')}]`,
      blindSolveResult,
    };
  }

  if (blindSolveResult.chosenIndex !== parsed.correctIndex) {
    return {
      solverVerified: false,
      reason: `key_mismatch: blind_solver=${blindSolveResult.chosenIndex} expected=${parsed.correctIndex}`,
      blindSolveResult,
    };
  }

  if (blindSolveResult.confidence < BLIND_SOLVER_MIN_CONFIDENCE) {
    return {
      solverVerified: false,
      reason: `low_confidence: ${blindSolveResult.confidence.toFixed(2)} < ${BLIND_SOLVER_MIN_CONFIDENCE}`,
      blindSolveResult,
    };
  }

  return {
    solverVerified: true,
    reason: 'verified_unambiguous',
    blindSolveResult,
  };
}
