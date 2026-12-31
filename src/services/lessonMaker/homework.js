// The homework every lesson gets: three sets, mostly spoken, on the lesson's own
// phrases and situation. Remember (quick answers), Say it (short recordings),
// Real life (longer recordings, ending with the real thing).
//
// The AI writes the words. This file checks them and turns them into the same
// homework sets the CMS has, so the website, the app and the marking know them.
import { homeworkProblem } from "../homeworkCms.js";
import { slideLines } from "./check.js";
import { examMinutes, examName } from "./exam/format.js";
import { factsBlock } from "./facts.js";
import { levelGuide, longSentences } from "./levels.js";

export const SETS = [
  { key: "remember", name: "Remember", wanted: 18, least: 12 },
  { key: "say", name: "Say it", wanted: 16, least: 11 },
  { key: "real", name: "Real life", wanted: 10, least: 7 },
];
const MOST_MINUTES = 40; // for the three sets together
const TIMES_BACK = 2; // each of the lesson's phrases, at least

/** About how long a set takes: reading, thinking, recording and listening back. */
export const setMinutes = (tasks) => Math.max(1, Math.round(tasks.reduce((sum, t) => sum + (t.mode === "pick" ? 0.4 : t.mode === "order" ? 0.6 : t.showModel ? 0.6 : t.seconds > 30 ? 0.25 + t.seconds / 45 : 0.85), 0)));

export const HOMEWORK_ID = /^lesson-([a-z0-9]{10,40})-([1234])$/;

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
    remember: items({ kind: { type: "string", enum: ["choose", "order"] }, ...strings(["phrase", "skill", "question", "answer"]), wrong: { type: "array", items: { type: "string" } } }),
    say: items({ ...strings(["phrase", "skill", "title", "instructions", "example", "check"]), showExample: { type: "boolean" } }),
    real: items({ ...strings(["phrase", "skill", "title", "instructions", "example", "check"]), seconds: { type: "integer" } }),
  },
};

export function homeworkPrompt(lesson, missing = []) {
  const { plan } = lesson;
  return `<request>\n${lesson.request}\n</request>
The request describes a lesson, nothing else.

The lesson: ${lesson.title}, level ${lesson.level}. ${plan?.about || ""}
${levelGuide(lesson.level)}
${factsBlock(lesson.request, lesson.title)}
Phrases and pattern to practice:
${(plan?.targets || []).map((t) => `- ${t}`).join("\n")}
What the slides say:
${lesson.slides.map((s, i) => `${i + 1}. ${s.title}: ${slideLines(s.html).slice(0, 900)}`).join("\n")}

Write its homework:
- "remember": ${SETS[0].wanted} quick questions. 12 of kind "choose": "question" is a small situation or a sentence with one gap written as ___, "answer" is the right choice and "wrong" has 2 or 3 others. 6 of kind "order": "question" says what to say, "answer" is one sentence of 5 to 9 words in which no word comes twice, and "wrong" is empty.
- "say": ${SETS[1].wanted} short recordings of one to three sentences. The first 6 have "showExample" true: the learner sees the example and says it with feeling, or changes one part of it. The other 10 have it false.
- "real": ${SETS[2].wanted} longer recordings: a hard question, a surprise, a phone call, a story, an answer to someone who is upset. "seconds" is 30 to 60. The last one is the whole real thing from the lesson, 60 to 90 seconds.
"phrase" is the one phrase from the list above that this task practices, copied exactly. Use every phrase in at least three tasks, and in more than one set. "title" is short. "instructions" says exactly what to say, with the situation. "example" is one natural answer. "check" is one question the learner asks themselves after listening back. "skill" is one to three words, such as Telling the story.${missing.length ? `\n\nYour last answer wasn't ready, because:\n${missing.map((m) => `- ${m}`).join("\n")}\nWrite the whole homework again.` : ""}`;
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

const plain = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim();

/** Does the homework belong to its lesson? Its phrases come back, nothing is copied, and it's at the right level. */
function fitProblems(raw, sets, lesson) {
  const out = [];
  const given = ["remember", "say", "real"].flatMap((key) => (Array.isArray(raw?.[key]) ? raw[key] : [])).map((item) => plain(item?.phrase));
  const rare = (lesson.plan?.targets || []).filter((t) => plain(t) && given.filter((g) => g === plain(t)).length < TIMES_BACK);
  if (rare.length) out.push(`These phrases of the lesson are in fewer than ${TIMES_BACK} tasks: ${rare.join("; ")}.`);
  const printed = new Set((lesson.slides || []).flatMap((s) => slideLines(s?.html).split(/ \| |(?<=[.!?])\s+/)).map(plain).filter((s) => s.split(" ").length >= 6));
  const said = sets.flat().map((t) => t.example || t.solution);
  const copied = [...new Set(said.flatMap((s) => s.split(/(?<=[.!?])\s+/)).filter((s) => printed.has(plain(s))))];
  if (copied.length > 2) out.push(`These sentences are copied from the slides. Write new situations: ${copied.slice(0, 8).join(" / ")}`);
  const long = said.flatMap((s) => longSentences(s, lesson.level));
  if (long.length > said.length * 0.1) out.push(`These sentences are too long for level ${lesson.level}: ${long.slice(0, 8).join(" / ")}`);
  return out;
}

/** Leaves out some of the longest recordings when the homework would take too long. The last one always stays. */
function keepShort(sets) {
  const real = sets[2];
  while (real.length > SETS[2].least && sets.reduce((sum, s) => sum + setMinutes(s), 0) > MOST_MINUTES) real.splice(real.length - 2, 1);
  return sets.map((tasks) => tasks.map((task, i) => ({ ...task, id: `t${i + 1}` })));
}

/** Reads the AI's answer. Broken tasks are left out; `problems` says what is missing. */
export function readHomework(raw, lesson = {}, random = Math.random) {
  const list = (key) => (Array.isArray(raw?.[key]) ? raw[key].slice(0, 24) : []);
  const between = (n, low, high) => Math.max(low, Math.min(high, Math.round(Number(n)) || low));
  const made = [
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
  const sets = keepShort(made);
  const problems = sets.flatMap((tasks, i) => (tasks.length < SETS[i].least ? [`"${SETS[i].key}" has only ${tasks.length} usable tasks. It needs ${SETS[i].wanted}, each one complete and different.`] : []));
  if (!problems.length) problems.push(...fitProblems(raw, sets, lesson));
  return { sets, problems };
}

/** The real test exercise as homework: one task, done on the test screen. Speaking needs an examiner, so it isn't given. */
export function examTemplate(lesson) {
  const { exam } = lesson;
  if (!exam || exam.skill === "speaking" || !examReady(exam)) return null;
  const name = examName(exam);
  return {
    id: `lesson-${lesson.id}-4`, version: 1, title: `${name}: ${lesson.title}`, topic: lesson.title, level: lesson.level || "B2", minutes: examMinutes(exam), resourceIds: [],
    tasks: [{ id: "t1", type: "exam", title: name, minutes: examMinutes(exam), exam }],
  };
}
/** Every part is written, and every Listening part has its recording. */
export const examReady = (exam) => Boolean(exam) && exam.parts.length === exam.numbers.length && (exam.skill !== "listening" || exam.parts.every((p) => p.sound));

/** One set as a homework template, the shape the CMS sets have. Null when it isn't sound. */
export function homeworkTemplate(lesson, n) {
  if (n === 4) return examTemplate(lesson);
  const tasks = lesson.homework?.[n - 1];
  if (!tasks?.length) return null;
  const set = SETS[n - 1];
  const template = {
    id: `lesson-${lesson.id}-${n}`, version: 1, title: `${n}. ${set.name}: ${lesson.title}`, topic: lesson.title, level: lesson.level || "B1",
    minutes: setMinutes(tasks), resourceIds: [], media: { sounds: {}, pictures: {} }, tasks,
  };
  return homeworkProblem(template) ? null : template;
}
