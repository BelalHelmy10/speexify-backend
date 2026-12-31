// Facts the AI must not guess, copied from the official pages on December 31
// 2026. Check them again when a test announces a change.
// IELTS: "IELTS guide for test takers" (© IELTS 2026), ielts.org.
// TOEFL: ets.org/toefl/test-takers/ibt/about/content.html.
const FACTS = [
  {
    name: "IELTS",
    asks: /\bielts\b|[آاأ]يلتس/i,
    text: `IELTS, from the official 2026 guide:
- Four sections, 2 hours 45 minutes in all. Listening, Reading and Writing are on the same day with no breaks.
- Speaking takes 11 to 14 minutes with an examiner. Part 1 (4 to 5 minutes): general questions about the person and familiar topics such as home, family, work, studies and interests. Part 2 (3 to 4 minutes): a card with a topic, 1 minute to prepare, then up to 2 minutes of speaking, and perhaps one or two questions on the same topic. Part 3 (4 to 5 minutes): more questions connected to the Part 2 topic, about more abstract issues and ideas.
- Listening takes 30 minutes: 4 parts, 40 questions, heard once only. Part 1 is an everyday conversation between two people, Part 2 an everyday monologue, Part 3 a conversation between up to four people in education or training, Part 4 an academic monologue.
- Reading takes 60 minutes: 3 sections, 40 questions. Academic has one long passage in each section. General Training has everyday texts, then work texts, then one longer text.
- Writing takes 60 minutes. Task 1: at least 150 words in about 20 minutes (Academic: describe a graph, table, chart or diagram; General Training: usually a letter). Task 2: at least 250 words in about 40 minutes, discussing a point of view, argument or problem.
- Results are on a scale from 1 to 9. The test is the same for everyone; there is no pass or fail.`,
  },
  {
    name: "TOEFL",
    asks: /\btoefl\b|توفل/i,
    text: `TOEFL iBT, from the official ETS page. The test changed on January 21, 2026, and the older format is no longer used:
- About two hours. Reading: about 30 minutes, 50 items (Complete the Words, Read in Daily Life, Read an Academic Passage). Listening: about 29 minutes, 47 items (Listen and Choose a Response, Listen to a Conversation, Listen to an Announcement, Listen to an Academic Talk). Writing: about 23 minutes, 12 items (Build a Sentence, Write an Email, Write for an Academic Discussion). Speaking: about 8 minutes, 11 items (Listen and Repeat, Take an Interview). Times and items can vary, because the test adapts.
- There are no independent or integrated speaking tasks anymore, and no long essay.
- Each section and the whole test are scored from 1 to 6. For two years after January 2026 there is also a comparable score from 0 to 120.`,
  },
];

/** The official facts a request needs, or an empty string. */
export const factsFor = (...texts) => FACTS.filter((f) => texts.some((t) => f.asks.test(t || ""))).map((f) => f.text).join("\n\n");
export const factsBlock = (...texts) => {
  const facts = factsFor(...texts);
  return facts ? `<official_facts>\n${facts}\n</official_facts>\nUse these official facts exactly. Don't add other numbers, timings or rules about the test.` : "";
};
