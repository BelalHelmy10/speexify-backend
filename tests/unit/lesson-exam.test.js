import test from "node:test";
import assert from "node:assert/strict";
import { examMinutes, examName, examWanted, partPrompt, readPart, solvePrompt } from "../../src/services/lessonMaker/exam/format.js";
import { examForLearner, markExam, questionsOf } from "../../src/services/lessonMaker/exam/marking.js";
import { castVoices, halfway, pieces, recordPart, recordingPlan, speak } from "../../src/services/lessonMaker/exam/voices.js";
import { contentForLearner, isTaskComplete, markAll, sanitizeAnswers } from "../../src/services/homeworkService.js";
import { createLessonMaker } from "../../src/services/lessonMaker/index.js";
import { examTemplate } from "../../src/services/lessonMaker/homework.js";
import { LessonMakerError } from "../../src/services/lessonMaker/models.js";
import { lookSlides } from "../fixtures/lookLesson.js";
import { listening1, reading1, speaking, writing1 } from "../fixtures/ielts.js";

const L1 = { skill: "listening", module: "academic", n: 1 };
const R1 = { skill: "reading", module: "academic", n: 1 };
const problems = (raw, at) => readPart(raw, at).problems.join("\n");

test("an IELTS request gets the exercise it asks for; other requests get none", () => {
  const plan = (skill, parts, module = "academic") => ({ title: "x", exam: { skill, parts, module } });
  assert.equal(examWanted(plan("listening", [1]), "A nurse interview"), null);
  assert.equal(examName(examWanted(plan("listening", [1]), "I want IELTS listening")), "IELTS Listening Part 1");
  assert.equal(examName(examWanted(plan("listening", [4, 2, 3, 1, 9]), "a full IELTS listening test")), "IELTS Listening");
  assert.equal(examName(examWanted(plan("writing", []), "IELTS writing")), "IELTS Writing Task 2");
  assert.equal(examName(examWanted(plan("reading", [3], "general"), "IELTS")), "IELTS General Training Reading Passage 3");
  assert.equal(examName(examWanted(plan("none", []), "تحضير الآيلتس")), "IELTS Speaking");
});

test("a Listening part has the test's numbers, instructions and order", () => {
  const { part, problems: left } = readPart(listening1(), L1);
  assert.deepEqual(left, []);
  assert.deepEqual(questionsOf({ parts: [part] }), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(part.groups[0].rubric, { range: "Questions 1–6", lines: ["Complete the form below.", "Write ONE WORD AND/OR A NUMBER for each answer."] });
  assert.match(solvePrompt(part, "listening"), /Tom: Good morning[\s\S]*Name: Helen \[\[1\]\]/);
  assert.ok(!solvePrompt(part, "listening").includes("proof"));

  const change = (work) => { const raw = listening1(); work(raw); return problems(raw, L1); };
  assert.match(change((r) => { r.answers[2].accept = ["fresh green vegetables"]; }), /breaks the limit ONE WORD AND\/OR A NUMBER/);
  assert.match(change((r) => { r.answers[2].accept = ["veg"]; r.answers[2].proof = "I'd mostly like to grow flowers"; }), /Question 3: "proof" isn't in the script/);
  assert.match(change((r) => { r.answers[4].accept = ["40"]; }), /"40" isn't in its proof/);
  assert.match(change((r) => { [r.answers[7].proof, r.answers[8].proof] = [r.answers[8].proof, r.answers[7].proof]; }), /must come in order/);
  assert.match(change((r) => { r.groups[1].lines.pop(); }), /every question needs one gap/);
  assert.match(change((r) => { r.groups[1].from = 8; }), /should start at question 7/);
  assert.match(change((r) => { r.script = r.script.slice(0, 20); }), /The script has \d+ words/);
  assert.match(problems(listening1(), { ...L1, n: 4 }), /Part 4 has one speaker, not 2/);
  assert.ok(readPart(null, L1).problems.length > 2);
});

test("a Reading passage keeps True, False, Not given and headings to the rules", () => {
  const { part, problems: left } = readPart(reading1(), R1);
  assert.deepEqual(left, []);
  assert.match(part.groups[0].rubric.lines[0], /agree with the information given in Reading Passage 1\?/);
  const change = (work) => { const raw = reading1(); work(raw); return problems(raw, R1); };
  assert.match(change((r) => { r.answers[2].accept = ["TRUE"]; r.answers[4].accept = ["TRUE"]; }), /use TRUE, FALSE, NOT GIVEN each at least once/);
  assert.match(change((r) => { r.answers[6].accept = ["i"]; }), /no heading may be used twice/);
  assert.match(change((r) => { r.groups[1].options.length = 4; }), /more options than questions/);
  assert.match(change((r) => { r.answers[7].accept = ["x"]; }), /isn't one of the options/);
});

test("Writing and Speaking follow the test", () => {
  const w1 = { skill: "writing", module: "academic", n: 1 };
  assert.deepEqual(readPart(writing1(), w1).problems, []);
  const pie = writing1(); pie.chart.type = "pie";
  pie.chart.series[0].values[0] = 60;
  assert.match(problems(pie, w1), /add up to 100/);
  assert.match(problems({ ...writing1(), bullets: ["a"] }, { ...w1, module: "general" }), /exactly three points/);
  assert.deepEqual(readPart(speaking(), { skill: "speaking" }).problems, []);
  const card = speaking(); card.part2.topic = "A time you got lost";
  assert.match(problems(card, { skill: "speaking" }), /begins with "Describe"/);
  assert.match(partPrompt({ skill: "reading", module: "general", n: 1, request: "x" }), /notices, advertisements or timetables/);
});

test("marking: spelling counts, capitals don't, two letters in any order", () => {
  const { part } = readPart(listening1(), L1);
  const marks = markExam({ parts: [part] }, { q1: "marlowe", q2: "Orchad", q5: " 45 ", q7: "E-mail", q10: "sunday." });
  assert.deepEqual([1, 2, 3, 5, 7, 10].map((n) => marks[`q${n}`]), [true, false, false, true, true, true]);
  const two = { parts: [{ groups: [{ kind: "choose_two", from: 11, to: 12 }], answers: [{ n: 11, accept: ["B"] }, { n: 12, accept: ["D"] }] }] };
  assert.deepEqual(markExam(two, { q11: "d", q12: "B" }), { q11: true, q12: true });
  assert.deepEqual(markExam(two, { q11: "B", q12: "B" }), { q11: true, q12: false });
});

test("as homework: no answers before it is handed in, and never where the recording is", () => {
  const { part } = readPart(listening1(), L1);
  const exam = { skill: "listening", module: "academic", numbers: [1], parts: [{ ...part, sound: { key: "s3:secret", seconds: 390 }, doubts: [] }] };
  const template = examTemplate({ id: "cmy93ptqf0001qymamotcejzt", title: "Garden", level: "B2", exam });
  assert.equal(template.title, "IELTS Listening Part 1: Garden");
  assert.equal(template.minutes, 7);
  assert.equal(examTemplate({ id: "x", exam: { ...exam, parts: [part] } }), null, "not before it has its recording");
  const before = JSON.stringify(contentForLearner(template));
  for (const secret of ["proof", "Marlowe", "s3:secret", "Good morning", "accept"]) assert.ok(!before.includes(secret), secret);
  const after = JSON.stringify(contentForLearner(template, { submitted: true }));
  assert.ok(after.includes("Marlowe") && after.includes("Good morning") && !after.includes("s3:secret"));
  const answers = sanitizeAnswers(template, { t1: { q1: "Marlowe", q99: "x", finished: true, startedAt: "1" } });
  assert.deepEqual(answers, { t1: { q1: "Marlowe", startedAt: "1", finished: true } });
  assert.equal(isTaskComplete(template.tasks[0], { q1: "x" }), false);
  assert.equal(isTaskComplete(template.tasks[0], answers.t1), true, "empty answers may be handed in, as in the test");
  assert.deepEqual([markAll(template, answers).correct, markAll(template, answers).total], [1, 10]);
  assert.equal(examMinutes({ skill: "writing", parts: [{ n: 1 }, { n: 2 }] }), 60);
  assert.ok(!JSON.stringify(examForLearner(exam)).includes("speakers"));
});

test("the recording says what the test says, with its silences, and stops between the two halves", () => {
  const { part } = readPart(listening1(), L1);
  const half = halfway(part);
  assert.equal(half.from, 7);
  assert.ok(half.line >= 15 && half.line <= 16);
  const plan = recordingPlan(part);
  const said = plan.filter((s) => s.say).map((s) => s.say);
  assert.equal(said[0], "Part one. You will hear a woman phoning a community garden to ask about renting a plot.");
  assert.equal(said[1], "First, you have some time to look at questions 1 to 6.");
  assert.match(said.at(-1), /end of part one\. You now have half a minute/);
  assert.equal(plan.filter((s) => s.silence === 30).length, 3);
  assert.equal(plan.flatMap((s) => s.lines || []).length, part.script.length);
  assert.equal(halfway({ ...part, n: 4 }), null);
  const talk = ["A", "B", "C", "A"].map((speaker) => ({ speaker, text: "Hello there" }));
  assert.deepEqual(pieces(talk).map((p) => p.map((l) => l.speaker).join("")), ["AB", "CA"]);
});

test("voices: regional, all different, asked for in Google's format, and put into one file", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  t.after(() => { process.env.GEMINI_API_KEY = ""; });
  const find = async (region) => (region === "NZ" ? [] : ["female", "male"].flatMap((gender) => [1, 2].map((n) => ({ id: `${region}-${gender}-${n}`, gender, contexts: ["Conversational"] }))));
  const cast = await castVoices([{ id: "a", gender: "female", accent: "British" }, { id: "b", gender: "female", accent: "British" }, { id: "c", gender: "male", accent: "New Zealand" }], find);
  assert.match(cast.a.voice, /^GB-female/);
  assert.notEqual(cast.a.voice, cast.b.voice);
  assert.deepEqual([cast.c.voice, cast.c.accent], ["Charon", null], "an ordinary voice when a region has none");

  const seen = [];
  let fail = 1;
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("data:")) return real(url, options); // the MP3 encoder loads itself
    const body = JSON.parse(options.body);
    seen.push([String(url), body]);
    if (fail-- > 0) return new Response('{"error":{"code":"quota_exceeded"}}', { status: 429 });
    const count = body.input[0].content.reduce((sum, c) => sum + c.text.split(" ").length, 0);
    return Response.json({ steps: [{ content: [{ type: "audio", data: Buffer.alloc(Math.round((count / 2.6) * 24000) * 2).toString("base64") }] }] });
  });
  const usedUp = new Map();
  await speak([{ speaker: "a", text: "Hello there to you" }, { speaker: "c", text: "Hi" }], cast, { usedUp, pauses: [1] });
  assert.deepEqual(seen.map(([, b]) => b.model), ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"]);
  assert.deepEqual(seen[1][1].generation_config.speech_config, { speakers: [{ speaker: "S1", voice: cast.a.voice }, { speaker: "S2", voice: "Charon" }] });
  assert.deepEqual(seen[1][1].input[0].content[0], { type: "text", text: "Hello there to you", annotations: [{ type: "speech_metadata", speaker: "S1" }] });
  assert.equal(seen[1][1].store, false);

  const { part } = readPart(listening1(), L1);
  const kept = new Map();
  const memory = { get: async (k) => kept.get(k), set: async (k, v) => kept.set(k, v) };
  const first = await recordPart(part, { find, memory, usedUp });
  const asked = seen.length;
  assert.equal(first.mp3[0], 0xff);
  assert.ok(first.seconds > 300 && first.seconds < 420, String(first.seconds));
  assert.ok(Math.abs(first.mp3.length / 8000 - first.seconds) < 3, "64 kbit a second");
  assert.deepEqual(first.accents, ["Australian", "British"]);
  await recordPart(part, { find, memory, usedUp });
  assert.equal(kept.size, 5);
  assert.equal(seen.length - asked, asked - 2 - 5, "the narrator's fixed lines are recorded once for all lessons");
});

test("a lesson about IELTS gets its exercise by itself, checked by another AI", async () => {
  const rows = new Map();
  const copy = (x) => structuredClone(x);
  const prisma = {
    lessonDraft: {
      create: async ({ data }) => { const row = { id: "lesson000001", costUsd: 0, createdAt: new Date(), updatedAt: new Date(), sharing: "private", title: "New lesson", group: "Other", ...copy(data) }; rows.set(row.id, row); return copy(row); },
      update: async ({ where, data }) => { const { costUsd, ...rest } = data; Object.assign(rows.get(where.id), copy(rest)); return copy(rows.get(where.id)); },
      findFirst: async ({ where }) => copy(rows.get(where.id) || null), count: async () => 0,
    },
  };
  const plan = { title: "Numbers and names", group: "IELTS", level: "B2", minutes: 45, about: "x", assumed: "", display: "Anton", targets: ["a", "b", "c", "d", "e", "f"], exam: { skill: "listening", module: "academic", parts: [1] }, asked: [{ want: "x", slides: [1] }], slides: [{ title: "One", kind: "practice", minutes: 4, speakingMinutes: 4, turns: 9, task: "x", rounds: ["a", "b"], uses: [], design: "", background: "" }] };
  const right = () => listening1().answers.map((a) => ({ n: a.n, answer: a.accept[0] }));
  const asked = [];
  let voices = "DAILY";
  const ask = async ({ schema, prompt }) => {
    const is = (key) => Boolean(schema?.properties?.[key]);
    if (is("unclear")) { asked.push("solve"); return JSON.stringify({ unclear: [], answers: asked.filter((a) => a === "solve").length === 1 ? right().with(3, { n: 4, answer: "large" }) : right() }); }
    if (is("script")) {
      asked.push(prompt);
      const raw = listening1();
      if (asked.length === 1) raw.answers[9].proof = "nowhere";
      return JSON.stringify(raw);
    }
    if (is("remember") || is("issues")) return "{}";
    if (schema) return JSON.stringify(plan);
    return `===SLIDE 1===\ntitle: One\nsub: \nnote:\nDo: x\ncontent:\n${lookSlides[0].html}\n===END===`;
  };
  const record = async () => { if (voices) throw new LessonMakerError(voices, "Used up"); return { key: "local:x", seconds: 390, accents: ["British"] }; };
  const maker = createLessonMaker({ prisma, ask, record, ready: (id) => id.startsWith("gemini"), history: { lessons: async () => [], learners: async () => [] } });
  const ADMIN = { id: 1, admin: true };
  const { id } = await maker.create({ request: "IELTS listening, he misses numbers" }, ADMIN);
  await maker.running(id);
  await maker.makingExam(id);
  assert.match(asked[1], /Question 10: "proof" isn't in the script/);
  assert.match(asked[3], /Question 4: a careful reader answered "large" and your answer is "small"/);
  assert.equal(asked.filter((a) => a === "solve").length, 2);
  let view = await maker.exam(id, ADMIN);
  assert.deepEqual([view.state, view.done, view.recorded, view.error], ["failed", 1, 0, "Used up"]);
  assert.deepEqual(view.doubts, []);
  assert.equal(await maker.homeworkTemplate(`lesson-${id}-4`, ADMIN), null);

  // The next try only records: the questions stay.
  voices = null;
  const before = asked.length;
  await maker.makeExam(id, {}, ADMIN);
  await maker.makingExam(id);
  view = await maker.exam(id, ADMIN);
  assert.equal(asked.length, before);
  assert.equal(view.state, "ready");
  assert.equal(view.exam.parts[0].sound.key, undefined);
  assert.equal((await maker.homeworkTemplate(`lesson-${id}-4`, ADMIN)).tasks[0].exam.parts[0].sound.key, "local:x");
  assert.equal((await maker.get(id, ADMIN)).exam.name, "IELTS Listening Part 1");
  await assert.rejects(maker.exam(id, { id: 9, admin: false }), { code: "NOT_FOUND" });
});
