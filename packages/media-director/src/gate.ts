import {
  PostVideoGateResultSchema,
  type FilmStoryboard,
  type PostVideoGateResult,
} from '@socrates/contracts';

export function evaluatePostVideoGate(
  storyboard: FilmStoryboard,
  answers: number[],
): PostVideoGateResult {
  const questions = storyboard.verificationGate;
  if (!questions || questions.length < 3) {
    throw new Error(
      `Anti-illusion verification gate requires at least 3 questions (got ${questions?.length ?? 0}).`,
    );
  }

  const totalQuestions = questions.length;
  const requiredCorrect = Math.ceil(totalQuestions * 0.66);

  let correctCount = 0;
  const feedback = questions.map((question, idx) => {
    const selected = answers[idx];
    const isValidIndex =
      typeof selected === 'number' &&
      Number.isInteger(selected) &&
      selected >= 0 &&
      selected < question.options.length;
    const correct = isValidIndex && selected === question.correctIndex;
    if (correct) {
      correctCount++;
    }
    return {
      questionId: question.id,
      correct,
      explanation: question.explanation,
    };
  });

  const passed = correctCount >= requiredCorrect;

  return PostVideoGateResultSchema.parse({
    storyboardId: storyboard.storyboardId,
    passed,
    correctCount,
    totalQuestions,
    masteryUnlocked: passed,
    feedback,
  });
}
