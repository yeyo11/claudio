/** What the model reads for a question the person skipped: the Agent SDK's own example sentence, in English like every text the model reads */
export const SKIPPED_ANSWER = 'The user skipped this question';

/**
 * The input an `AskUserQuestion` is allowed with (Agent SDK reference, `AskUserQuestion`): each
 * question's labels in `answers`; a skip said there in words and marked `unanswered: 'skipped'` in
 * `annotations`, which the server keeps only for a CLI that advertised it can read the mark.
 */
export function questionAnswer(input: Record<string, unknown>, questions: Array<{ question: string }>, valueOf: (question: string) => string[], skipped: ReadonlySet<string>): Record<string, unknown> {
  const answers: Record<string, string> = {};
  const given = input.annotations && typeof input.annotations === 'object' && !Array.isArray(input.annotations) ? (input.annotations as Record<string, unknown>) : {};
  const annotations: Record<string, unknown> = { ...given };
  for (const { question } of questions) {
    const value = valueOf(question);
    if (value.length > 0 || !skipped.has(question)) answers[question] = value.join(', ');
    else {
      answers[question] = SKIPPED_ANSWER;
      const note = given[question];
      annotations[question] = { ...(note && typeof note === 'object' ? note : {}), unanswered: 'skipped' };
    }
  }
  return { ...input, answers, ...(Object.keys(annotations).length > 0 ? { annotations } : {}) };
}
