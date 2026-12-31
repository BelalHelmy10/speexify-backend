// What each level sounds like, for everything a learner reads or says. The AI
// is told these before it writes, the second reader holds it to them, and the
// sentence lengths are also counted here.
export const LEVELS = {
  A0: { most: 6, guide: "a first-time beginner. Only the most common everyday words and a few fixed phrases (I'm…, I need…, I like…, Where is…?), present only. Sentences of 2 to 5 words. A drawing or the coach makes every new word clear." },
  A1: { most: 9, guide: "a beginner. Common everyday words, be, have, can, the present simple, simple questions. Sentences of up to 8 words, one idea each. No idioms and no phrasal verbs except very common ones such as get up." },
  A2: { most: 13, guide: "elementary. Everyday words about work, home, travel and people, the simple past, going to and will, comparatives, because, but and so. Sentences of up to 12 words. Explain a work word with the picture or an easy word beside it." },
  B1: { most: 18, guide: "intermediate. Common words plus the usual words of the learner's own job, present perfect, first and second conditional, should and have to, when, if, although. Sentences of up to 16 words. No rare idioms, no formal or literary words." },
  B2: { most: 24, guide: "upper intermediate. A wide everyday and work vocabulary, common idioms and phrasal verbs, passives, reported speech, all conditionals, opinions with reasons and examples. It must stretch them: B1 sentences alone are too easy." },
  C1: { most: 32, guide: "advanced. Precise and less common words, natural idioms, tone and politeness, hedging, complex sentences that still sound spoken. Easy phrases such as “I think it is good” are below this level." },
  C2: { most: 40, guide: "near-native. Nuance, irony, register, persuasion and wordplay, as an educated native speaker would say it. Textbook phrases are far below this level." },
};
export const LEVEL_NAMES = Object.keys(LEVELS);

export const levelGuide = (level) => (LEVELS[level]
  ? `Level ${level} is ${LEVELS[level].guide} This is for every word the learner reads or says: phrases, cues, questions, instructions and example answers. Notes for the coach can use any English.`
  : `Choose one level and keep to it everywhere.\n${LEVEL_NAMES.map((l) => `- ${l}: ${LEVELS[l].guide}`).join("\n")}`);

/** The sentences in a text that are longer than the level allows. */
export function longSentences(text, level) {
  const most = LEVELS[level]?.most;
  if (!most) return [];
  return String(text || "").split(/(?<=[.!?…])["”’)]*\s+|\s*[|\n]\s*/)
    .map((s) => s.trim()).filter((s) => s && s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length > most);
}
