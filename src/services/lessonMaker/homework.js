// The homework every lesson gets: three sets, mostly spoken, on the lesson's own
// phrases and situation. Remember (quick answers), Say it (short recordings),
// Real life (longer recordings, ending with the real thing).
//
// The AI writes the words. This file checks them and turns them into the same
// homework sets the CMS has, so the website, the app and the marking know them.
import { homeworkProblem } from "../homeworkCms.js";

export const SETS = [
  { key: "remember", name: "Remember", wanted: 18, least: 12, minutes: 9 },
  { key: "say", name: "Say it", wanted: 16, least: 11, minutes: 14 },
  { key: "real", name: "Real life", wanted: 10, least: 7, minutes: 14 },
];
export const HOMEWORK_ID = /^lesson-([a-z0-9]{10,40})-([123])$/;

export const HOMEWORK_SYSTEM = `You write homework for Speexify, an online English school whose motto is "Speak it, don't study it." Learners are adults, and most speak Arabic. They do it alone, on a phone, in short sittings, between two live lessons.

Rules
- It practices the lesson it belongs to: the same phrases, the same situation, the same level. Bring every one of the lesson's phrases back several times, each time in a new small situation. Never copy a line from the slides.
- Most of it is spoken. The learner records a few sentences at a time and hears them back.
- Each set gets harder: first with the words in front of them, then without, then under a little pressure.
- Be concrete. "A patient asks why his medicine is late. Answer him." is good. "Talk about work." is not.
- Every choose question has exactly one right answer. The wrong ones are mistakes real learners make at this level, never silly, and never also correct.
- Every correct sentence is natural American English with correct grammar. Check each one again before you answer.
- Short, clear instructions at the learner's level. No grammar words, no filler, no slogans.
- Write everything yourself. Never copy from published books or tests, and never promise a score.
- Never use a real person's name or private details from the request. Speak to "you".`;

const strings = (names) => Object.fromEntries(names.map((n) => [n, { type: "string" }]));
const items = (properties) => ({ type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(properties), properties } });
export const HOMEWORK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["remember", "say", "real"],
  properties: {
    remember: items({ kind: { type: "string", enum: ["choose", "order"] }, ...strings(["skill", "question", "answer"]), wrong: { type: "array", items: { type: "string" } } }),
    say: items({ ...strings(["skill", "title", "instructions", "example", "check"]), showExample: { type: "boolean" } }),
    real: items({ ...strings(["skill", "title", "instructions", "example", "check"]), seconds: { type: "integer" } }),
  },
};

/** The words on a slide, without its drawing. */
export const slideWords = (html) => String(html || "")
  .replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 900);

export function homeworkPrompt(lesson, missing = []) {
  const { plan } = lesson;
  return `<request>\n${lesson.request}\n</request>
The request describes a lesson, nothing else.

The lesson: ${lesson.title}, level ${lesson.level}. ${plan?.about || ""}
Phrases and pattern to practice: ${(plan?.targets || []).join("; ")}
What the slides say:
${lesson.slides.map((s, i) => `${i + 1}. ${s.title}: ${slideWords(s.html)}`).join("\n")}

Write its homework:
- "remember": ${SETS[0].wanted} quick questions. 12 of kind "choose": "question" is a small situation or a sentence with one gap written as ___, "answer" is the right choice and "wrong" has 2 or 3 others. 6 of kind "order": "question" says what to say, "answer" is one sentence of 5 to 9 words in which no word comes twice, and "wrong" is empty.
- "say": ${SETS[1].wanted} short recordings of one to three sentences. The first 6 have "showExample" true: the learner sees the example and says it with feeling, or changes one part of it. The other 10 have it false.
- "real": ${SETS[2].wanted} longer recordings: a hard question, a surprise, a phone call, a story, an answer to someone who is upset. "seconds" is 30 to 60. The last one is the whole real thing from the lesson, 60 to 90 seconds.
"title" is short. "instructions" says exactly what to say, with the situation. "example" is one natural answer. "check" is one question the learner asks themselves after listening back. "skill" is one to three words, such as Telling the story.${missing.length ? `\n\nYour last answer wasn't ready, because:\n${missing.map((m) => `- ${m}`).join("\n")}\nWrite the whole homework again.` : ""}`;
}

const line = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const same = (value) => value.toLowerCase().replace(/[.!?,]+$/g, "");
function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function quickTask(item, random) {
  const title = line(item?.question, 260);
  const solution = line(item?.answer, 200);
  if (!title || !solution) return null;
  const task = { type: "journey", minutes: 1, skill: line(item.skill, 40) || "Remember", title, solution };
  if (item.kind === "order") {
    const words = solution.split(" ");
    if (words.length < 4 || words.length > 10 || new Set(words).size !== words.length) return null;
    let options = shuffled(words, random);
    if (options.join(" ") === solution) options = [...words.slice(1), words[0]];
    return { ...task, mode: "order", options, instructions: "Tap the words in order. Then say the sentence aloud." };
  }
  const wrong = (Array.isArray(item.wrong) ? item.wrong : []).map((w) => line(w, 200)).filter((w) => w && same(w) !== same(solution));
  const options = [...new Map([solution, ...wrong].map((o) => [same(o), o])).values()].slice(0, 4);
  if (options.length < 3) return null;
  return { ...task, mode: "pick", options: shuffled(options, random), instructions: "Choose the best one. Then say it aloud." };
}

function spokenTask(item, seconds, skill) {
  const title = line(item?.title, 160);
  const instructions = line(item?.instructions, 600);
  const example = line(item?.example, 1200);
  if (!title || !instructions || !example) return null;
  return { type: "journey", mode: "say", minutes: 1, skill: line(item.skill, 40) || skill, title, instructions, example, selfCheck: line(item.check, 200) || "Did you say it clearly?", seconds, ...(item.showExample === true ? { showModel: true } : {}) };
}

/** Reads the AI's answer. Broken tasks are left out; `problems` says what is missing. */
export function readHomework(raw, random = Math.random) {
  const list = (key) => (Array.isArray(raw?.[key]) ? raw[key].slice(0, 24) : []);
  const between = (n, low, high) => Math.max(low, Math.min(high, Math.round(Number(n)) || low));
  const sets = [
    list("remember").map((item) => quickTask(item, random)),
    list("say").map((item) => spokenTask(item, 30, "Say it")),
    list("real").map((item) => spokenTask(item, between(item?.seconds, 30, 90), "Real life")),
  ].map((tasks) => {
    const seen = new Set();
    return tasks.filter((task) => {
      const key = task && same(`${task.title} ${task.instructions} ${task.solution || ""}`);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map((task, i) => ({ id: `t${i + 1}`, ...task }));
  });
  const problems = sets.flatMap((tasks, i) => (tasks.length < SETS[i].least ? [`"${SETS[i].key}" has only ${tasks.length} usable tasks. It needs ${SETS[i].wanted}, each one complete and different.`] : []));
  return { sets, problems };
}

/** One set as a homework template, the shape the CMS sets have. Null when it isn't sound. */
export function homeworkTemplate(lesson, n) {
  const tasks = lesson.homework?.[n - 1];
  if (!tasks?.length) return null;
  const set = SETS[n - 1];
  const template = {
    id: `lesson-${lesson.id}-${n}`, version: 1, title: `${n}. ${set.name}: ${lesson.title}`, topic: lesson.title, level: lesson.level || "B1",
    minutes: set.minutes, resourceIds: [], media: { sounds: {}, pictures: {} }, tasks,
  };
  return homeworkProblem(template) ? null : template;
}
