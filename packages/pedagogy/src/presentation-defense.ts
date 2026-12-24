import {
  PresentationDefenseStateSchema,
  type PresentationDefenseState,
} from '@socrates/contracts';

const MAX_QA_TURNS = 3;

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'but',
  'by',
  'can',
  'did',
  'do',
  'does',
  'during',
  'for',
  'from',
  'had',
  'has',
  'have',
  'how',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'no',
  'not',
  'of',
  'on',
  'onto',
  'or',
  'so',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'why',
  'will',
  'with',
]);

const POLITE_OR_IDK_ONLY = new Set([
  'idk',
  'i dont know',
  'i do not know',
  'not sure',
  'no idea',
  'pass',
  'skip',
  'makes sense',
  'got it',
  'okay',
  'ok',
  'yeah',
  'i see',
  'understood',
  'right',
]);

function normalizeText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeContentWords(raw: string): string[] {
  const norm = normalizeText(raw);
  if (!norm) return [];
  return norm
    .split(/\s+/)
    .flatMap((tok) => tok.split('-'))
    .map((tok) => tok.trim())
    .filter((tok) => tok.length >= 2 && !STOPWORDS.has(tok));
}

function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4) {
    if (a.startsWith(b) || b.startsWith(a)) {
      const minLen = Math.min(a.length, b.length);
      const maxLen = Math.max(a.length, b.length);
      return maxLen - minLen <= 4;
    }
  }
  return false;
}

function computeRubricCoverageRatio(rubricPoint: string, text: string): number {
  const rubricTokens = tokenizeContentWords(rubricPoint);
  if (rubricTokens.length === 0) return 0;

  const textTokens = tokenizeContentWords(text);
  if (textTokens.length === 0) return 0;

  let matched = 0;
  for (const rTok of rubricTokens) {
    if (textTokens.some((tTok) => tokensMatch(rTok, tTok))) {
      matched += 1;
    }
  }
  return matched / rubricTokens.length;
}

function isRubricPointCovered(rubricPoint: string, text: string): boolean {
  const rubricTokens = tokenizeContentWords(rubricPoint);
  if (rubricTokens.length === 0) return false;
  const ratio = computeRubricCoverageRatio(rubricPoint, text);
  const required = Math.ceil(rubricTokens.length * 0.6);
  return Math.round(ratio * rubricTokens.length) >= required;
}

function extractNeutralAnchor(rubricPoint: string): string {
  const tokens = tokenizeContentWords(rubricPoint);
  if (tokens.length === 0) return 'this step';
  return tokens.slice(0, Math.min(3, tokens.length)).join(' ');
}

function buildMissingPointQuestion(rubricPoint: string, turnIndex: number): string {
  const anchor = extractNeutralAnchor(rubricPoint);
  if (turnIndex === 0) {
    return `You omitted the mechanism around "${anchor}"—what happens there and what drives it?`;
  }
  if (turnIndex === 1) {
    return `Specifically regarding "${anchor}", what is the causal link to the next stage?`;
  }
  return `Under normal conditions, what would fail if "${anchor}" stopped functioning?`;
}

function buildDevilsAdvocateQuestion(coveredPoints: readonly string[]): string {
  const anchor =
    coveredPoints.length > 0
      ? extractNeutralAnchor(coveredPoints[0]!)
      : 'this mechanism';
  return `Devil's advocate: if an acute perturbation disrupted "${anchor}", how would the system compensate or fail?`;
}

function isNonSubstantiveAnswer(answer: string): boolean {
  const norm = normalizeText(answer);
  if (!norm) return true;
  if (POLITE_OR_IDK_ONLY.has(norm)) return true;
  return tokenizeContentWords(answer).length === 0;
}

function computeDefenseScore(
  rubricPoints: readonly string[],
  coveredPoints: readonly string[],
  qaTurns: PresentationDefenseState['qaTurns'],
  allCoveredInitially: boolean,
): number {
  if (rubricPoints.length === 0) {
    if (qaTurns.length === 0) return 100;
    const points = qaTurns.reduce((sum, t) => {
      if (t.verdict === 'pass') return sum + 1;
      if (t.verdict === 'partial') return sum + 0.5;
      return sum;
    }, 0);
    return Math.round((points / qaTurns.length) * 100);
  }

  const baseScore = (coveredPoints.length / rubricPoints.length) * 100;

  if (allCoveredInitially && qaTurns.length > 0) {
    const lastVerdict = qaTurns[qaTurns.length - 1]?.verdict;
    if (lastVerdict === 'partial') return 90;
    if (lastVerdict === 'miss') return 80;
    return 100;
  }

  return Math.max(0, Math.min(100, Math.round(baseScore)));
}

export interface StartPresentationDefenseInput {
  sessionId: string;
  courseId: string;
  lessonUuid?: string | null;
  visualizerId?: string | null;
  rubricPoints: string[];
}

export function startPresentationDefense(
  input: StartPresentationDefenseInput,
): PresentationDefenseState {
  const rubricPoints = input.rubricPoints
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  return PresentationDefenseStateSchema.parse({
    sessionId: input.sessionId,
    courseId: input.courseId,
    lessonUuid: input.lessonUuid ?? null,
    visualizerId: input.visualizerId ?? null,
    labelsStripped: true,
    phase: 'presenting',
    rubricPoints,
    coveredPoints: [],
    missingPoints: [...rubricPoints],
    learnerPresentation: '',
    currentQuestion: null,
    qaTurns: [],
    scorePercent: 0,
  });
}

export function submitLearnerPresentation(
  state: PresentationDefenseState,
  transcript: string,
): PresentationDefenseState {
  if (state.phase !== 'presenting') {
    throw new Error(
      `Cannot submit learner presentation in phase "${state.phase}"`,
    );
  }

  const coveredPoints: string[] = [];
  const missingPoints: string[] = [];

  for (const point of state.rubricPoints) {
    if (isRubricPointCovered(point, transcript)) {
      coveredPoints.push(point);
    } else {
      missingPoints.push(point);
    }
  }

  const currentQuestion =
    missingPoints.length > 0
      ? buildMissingPointQuestion(missingPoints[0]!, 0)
      : buildDevilsAdvocateQuestion(coveredPoints);

  const scorePercent =
    state.rubricPoints.length > 0
      ? Math.round((coveredPoints.length / state.rubricPoints.length) * 100)
      : 100;

  return PresentationDefenseStateSchema.parse({
    ...state,
    labelsStripped: true,
    phase: 'socratic_qa',
    coveredPoints,
    missingPoints,
    learnerPresentation: transcript,
    currentQuestion,
    qaTurns: [],
    scorePercent,
  });
}

export function submitDefenseAnswer(
  state: PresentationDefenseState,
  answer: string,
): PresentationDefenseState {
  if (state.phase !== 'socratic_qa' || !state.currentQuestion) {
    throw new Error(
      `Cannot submit defense answer in phase "${state.phase}"`,
    );
  }

  const allCoveredBeforeTurn = state.missingPoints.length === 0;
  let nextCovered = [...state.coveredPoints];
  let nextMissing = [...state.missingPoints];
  let verdict: 'pass' | 'partial' | 'miss';
  let feedback: string;

  if (!allCoveredBeforeTurn) {
    const targetPoint = nextMissing[0]!;
    if (isNonSubstantiveAnswer(answer)) {
      verdict = 'miss';
      feedback = 'No mechanism provided for the missing rubric point.';
    } else if (isRubricPointCovered(targetPoint, answer)) {
      verdict = 'pass';
      feedback = 'Accurate—you closed that gap in the mechanism.';
      nextMissing = nextMissing.slice(1);
      nextCovered.push(targetPoint);
    } else {
      const ratio = computeRubricCoverageRatio(targetPoint, answer);
      if (ratio >= 0.3 && answer.trim().length >= 15) {
        verdict = 'partial';
        feedback =
          'Partially addressed, though key causal details are still missing.';
        // Rotate to allow probing other missing points if any exist
        if (nextMissing.length > 1) {
          nextMissing = [...nextMissing.slice(1), targetPoint];
        }
      } else {
        verdict = 'miss';
        feedback = 'Missed the core mechanism required for this rubric point.';
        if (nextMissing.length > 1) {
          nextMissing = [...nextMissing.slice(1), targetPoint];
        }
      }
    }
  } else {
    // Devil's-advocate edge-case defense
    const contentTokens = tokenizeContentWords(answer);
    if (isNonSubstantiveAnswer(answer)) {
      verdict = 'miss';
      feedback = 'Defense did not address the devil’s-advocate edge case.';
    } else if (contentTokens.length >= 3 && answer.trim().length >= 20) {
      verdict = 'pass';
      feedback = 'Strong defense under devil’s-advocate edge-case pressure.';
    } else {
      verdict = 'partial';
      feedback = 'Plausible start, but the failure/compensation boundary needs more precision.';
    }
  }

  const nextQaTurns: PresentationDefenseState['qaTurns'] = [
    ...state.qaTurns,
    {
      question: state.currentQuestion,
      answer,
      verdict,
      feedback,
    },
  ];

  const shouldComplete =
    nextQaTurns.length >= MAX_QA_TURNS || nextMissing.length === 0;

  const nextPhase: PresentationDefenseState['phase'] = shouldComplete
    ? 'completed'
    : 'socratic_qa';

  const nextQuestion = shouldComplete
    ? null
    : buildMissingPointQuestion(nextMissing[0]!, nextQaTurns.length);

  const scorePercent = computeDefenseScore(
    state.rubricPoints,
    nextCovered,
    nextQaTurns,
    allCoveredBeforeTurn,
  );

  return PresentationDefenseStateSchema.parse({
    ...state,
    labelsStripped: true,
    phase: nextPhase,
    coveredPoints: nextCovered,
    missingPoints: nextMissing,
    currentQuestion: nextQuestion,
    qaTurns: nextQaTurns,
    scorePercent,
  });
}
