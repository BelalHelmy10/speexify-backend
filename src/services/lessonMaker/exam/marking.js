// Marks an IELTS-style exercise the way the test does: one mark for each right
// answer, spelling and the word limit count, capital letters don't.
const plain = (value) => String(value ?? "").toLowerCase().replace(/[’‘]/g, "'").replace(/(\d)[,\s](?=\d{3}(?!\d))/g, "$1").replace(/\s+/g, " ").trim().replace(/^[."'(]+|[.,"')]+$/g, "").trim();

export const questionsOf = (exam) => (exam?.parts || []).flatMap((p) => (p.groups || []).flatMap((g) => Array.from({ length: g.to - g.from + 1 }, (_, i) => g.from + i)));
export const isRight = (given, accept) => { const g = plain(given); return Boolean(g) && (accept || []).some((a) => plain(a) === g); };

/** { q1: true, q2: false, … } for Listening and Reading. */
export function markExam(exam, answers = {}) {
  const fields = {};
  for (const part of exam?.parts || []) {
    const key = Object.fromEntries((part.answers || []).map((a) => [a.n, a.accept]));
    for (const group of part.groups || []) {
      // "Choose TWO letters": the two answers can be given in either order.
      const open = group.kind === "choose_two" ? [key[group.from]?.[0], key[group.to]?.[0]].filter(Boolean) : null;
      for (let n = group.from; n <= group.to; n += 1) {
        if (!open) { fields[`q${n}`] = isRight(answers[`q${n}`], key[n]); continue; }
        const at = open.findIndex((a) => isRight(answers[`q${n}`], [a]));
        fields[`q${n}`] = at >= 0;
        if (at >= 0) open.splice(at, 1);
      }
    }
  }
  return fields;
}

/** Everything a learner can fill in. */
export function examFields(exam) {
  const keys = exam?.skill === "writing" ? exam.parts.map((p) => `w${p.n}`) : questionsOf(exam).map((n) => `q${n}`);
  return [...keys.map((key) => ({ key, kind: "text", optional: true })), { key: "startedAt", kind: "text", optional: true }, { key: "finished", kind: "bool" }];
}

/** What a learner gets: no answers and no script before they hand it in, and never where a recording is kept. */
export function examForLearner(exam, { finished = false } = {}) {
  return {
    ...exam,
    parts: exam.parts.map((part) => {
      const { answers, script, sound, doubts, speakers, ...rest } = part; // eslint-disable-line no-unused-vars
      return { ...rest, ...(sound ? { sound: { seconds: sound.seconds } } : {}), ...(finished ? { answers, script } : {}) };
    }),
  };
}
