import test from "node:test";
import assert from "node:assert/strict";
import { createLessonMaker } from "../../src/services/lessonMaker/index.js";
import { costOf } from "../../src/services/lessonMaker/claude.js";
import { askGemini, readFailure } from "../../src/services/lessonMaker/gemini.js";
import { LessonMakerError, MODELS, standIns } from "../../src/services/lessonMaker/models.js";
import { HOMEWORK_ID, homeworkPrompt, homeworkTemplate, readHomework, setMinutes } from "../../src/services/lessonMaker/homework.js";
import { correctTask, homeworkCheckPrompt, lessonCheckPrompt, slideLines, swapInSlide, swapWords, useHomeworkCheck, useLessonCheck } from "../../src/services/lessonMaker/check.js";
import { factsFor } from "../../src/services/lessonMaker/facts.js";
import { createHistory, isAlike } from "../../src/services/lessonMaker/had.js";
import { LEVELS, levelGuide, longSentences } from "../../src/services/lessonMaker/levels.js";
import { planPrompt } from "../../src/services/lessonMaker/prompts.js";
import { applyChange, planProblems, practiceNumbers, readRemovals, readReply, readSlides } from "../../src/services/lessonMaker/rules.js";

import { LOOK_STAGES, lookSlides } from "../fixtures/lookLesson.js";
import { isDrawable, lookPlanProblems, lookProblems, readLook, tidy } from "../../src/services/lessonMaker/look.js";

process.env.LESSON_MAKER_TEACHER_DAILY = "3"; // a limit can still be set
const TARGETS = ["I noticed that…", "I made sure…", "I reported it to…", "Since then, I…", "What I learned was…", "First I…, then I…"];
const goodPlan = () => ({
  title: "Nurse interview", group: "Job interviews", level: "B1", minutes: 45, about: "Tell a true story.", assumed: "I chose B1.", stages: LOOK_STAGES, targets: TARGETS,
  slides: Array.from({ length: 11 }, (_, i) => ({ title: `Slide ${i + 1}`, kind: i === 9 ? "real" : i === 3 ? "text" : "practice", minutes: i ? 4.2 : 2, speakingMinutes: i ? 3.4 : 1.5, turns: 12, task: "Say it", rounds: ["with words", "without"], uses: TARGETS, stage: lookSlides[i].stage, layout: tidy(lookSlides[i].html).layout })),
  asked: [{ want: "a nurse", slides: [1, 2] }],
});
const ADMIN = { id: 1, admin: true };
const MONA = { id: 7, admin: false };
const OMAR = { id: 8, admin: false };
// A slide of an older lesson, with a design of its own.
const freeSlide = (n, html = `<div>${n}</div>`, head = `SLIDE ${n}`) => `===${head}===\ntitle: Slide ${n}\nlogo: tl dark\nnote:\nDo: say it\nAnswers: a, b\nhtml:\n${html}\n===END===`;
// A slide in the look. `words` go in the line under the title.
const slide = (n, words = "", head = `SLIDE ${n}`, html = lookSlides[n - 1].html) => `===${head}===\ntitle: Slide ${n}\nsub: ${words}\nnote:\nDo: say it\nAnswers: a, b\ncontent:\n${html}\n===END===`;

test("a plan full of practice passes; a thin one is described", () => {
  assert.deepEqual(planProblems(goodPlan(), { minutes: 45, level: "B1" }), []);
  assert.equal(practiceNumbers(goodPlan()).turns, 132);
  const thin = goodPlan();
  thin.slides = thin.slides.slice(0, 8);
  thin.slides.forEach((s) => Object.assign(s, { speakingMinutes: 1, turns: 1, rounds: ["once"], uses: [], kind: "text" }));
  const said = planProblems(thin, { minutes: 45, level: "A2" }).join("\n");
  for (const part of ["asked for level A2", "There are 8 slides", "three quarters", "harder round", "too little to say", "more than one reading text", "the real thing", "fewer than three slides"]) assert.match(said, new RegExp(part));
});

test("answers are read while they are written, and changes are put in place", () => {
  const text = `reply: I made two changes.\n${freeSlide(2)}\n${freeSlide(2, "<p>new</p>", "NEW AFTER 2")}\n===REMOVE 1===\n===SLIDE 3===\ntitle: Half`;
  const found = readSlides(text);
  assert.deepEqual(found.map((f) => [f.n, f.isNew, f.slide.html]), [[2, false, "<div>2</div>"], [2, true, "<p>new</p>"]]);
  assert.equal(found[0].slide.note, "Do: say it\nAnswers: a, b");
  assert.deepEqual(readRemovals(text), [1]);
  assert.equal(readReply(text), "I made two changes.");
  const result = applyChange([{ html: "a" }, { html: "b" }, { html: "c" }], found, [1]);
  assert.deepEqual(result.slides.map((s) => s.html), ["<div>2</div>", "<p>new</p>", "c"]);
  assert.equal(result.at, 0);
  assert.equal(applyChange([{}], [], []), null);
  assert.equal(applyChange([{}], [], [1]), null);
});

test("cost follows the model's prices", () => {
  assert.equal(costOf("claude-opus-5-6", { input_tokens: 1e6, output_tokens: 1e6 }), 24);
  assert.equal(costOf("claude-sonnet-5-6", { cache_read_input_tokens: 1e6 }), 0.1);
  assert.equal(costOf("gemini-helium", { input_tokens: 1e6 }), 0);
});

function fakePrisma() {
  const rows = new Map();
  let n = 0;
  const copy = (x) => structuredClone(x);
  const uses = [];
  return {
    rows, uses, sessions: [],
    user: { findMany: async ({ where }) => where.id.in.map((id) => ({ id, name: `Learner ${id}` })) },
    session: { async findMany() { return structuredClone(this.list?.() ?? []); } },
    lessonUse: {
      createMany: async ({ data }) => { for (const d of data) if (!uses.some((u) => u.lessonId === d.lessonId && u.learnerId === d.learnerId && u.sessionId === d.sessionId)) uses.push({ usedAt: new Date(), ...d }); },
      findMany: async ({ where }) => uses.filter((u) => u.learnerId === where.learnerId).map((u) => ({ usedAt: u.usedAt, lesson: copy(rows.get(u.lessonId)) })),
    },
    lessonDraft: {
      create: async ({ data }) => { const row = { id: `lesson${String(++n).padStart(6, "0")}`, title: "New lesson", group: "Other", plan: null, error: null, costUsd: 0, createdAt: new Date(), updatedAt: new Date(), deletedAt: null, inResources: false, sharing: "private", taughtAt: null, copyOfId: null, ...copy(data), createdBy: { name: `User ${data.createdById}` } }; rows.set(row.id, row); return copy(row); },
      update: async ({ where, data }) => { const { costUsd, ...rest } = data; const row = rows.get(where.id); Object.assign(row, copy(rest)); if (costUsd !== undefined) row.costUsd = typeof costUsd === "object" ? Number(row.costUsd) + costUsd.increment : costUsd; return copy(rows.get(where.id)); },
      updateMany: async ({ where, data }) => { const row = rows.get(where.id); if (!row || row.deletedAt) return { count: 0 }; Object.assign(row, { ...data, plan: null }); return { count: 1 }; },
      findFirst: async ({ where }) => { const row = rows.get(where.id); return row && !row.deletedAt ? copy(row) : null; },
      findMany: async ({ where }) => [...rows.values()].filter((r) => !r.deletedAt && (!where.createdById || r.createdById === where.createdById) && (!where.OR || (r.status === "ready" && (r.sharing === "shared" || r.createdById === where.OR[1].createdById)))).map(copy),
      count: async ({ where }) => [...rows.values()].filter((r) => r.createdById === where.createdById && !r.copyOfId && r.createdAt >= where.createdAt.gte).length,
      aggregate: async () => ({ _sum: { costUsd: [...rows.values()].reduce((s, r) => s + Number(r.costUsd), 0) } }),
    },
  };
}

test("a lesson is planned, checked, made, changed, undone and deleted", async () => {
  const prisma = fakePrisma();
  const asked = [];
  let failOn = 5;
  const ask = async ({ prompt, onCost, onText, schema }) => {
    asked.push(prompt);
    onCost(0.1);
    if (schema) {
      const plan = goodPlan();
      if (asked.length === 1) plan.slides.forEach((s) => { s.rounds = ["once"]; });
      return JSON.stringify(plan);
    }
    const numbers = prompt.match(/make slides? ([\d and]+),/)?.[1].split(" and ").map(Number);
    if (numbers) {
      if (numbers.includes(failOn)) throw new LessonMakerError("BUSY", "Busy");
      onText(slide(numbers[0]));
      return numbers.map((n) => slide(n)).join("\n");
    }
    return `reply: Harder now.\n${slide(2, "Harder")}`;
  };
  const maker = createLessonMaker({ autoHomework: false, prisma, ask, ready: () => true });
  const first = await maker.create({ request: "A nurse with an interview", level: null, minutes: 45, model: "claude-opus-5-6" }, ADMIN);
  assert.equal(first.status, "planning");
  await assert.rejects(maker.undo(first.id, ADMIN), { code: "WORKING" });
  await maker.running(first.id);
  assert.match(asked[1], /has no second, harder round/);
  let lesson = await maker.get(first.id, ADMIN);
  assert.equal(lesson.status, "unfinished");
  assert.equal(lesson.error, "Busy");
  assert.equal(lesson.slides.length, 11);
  assert.ok(lesson.slides[0] && !lesson.slides[4]);

  failOn = 0;
  await maker.finish(first.id, ADMIN);
  await maker.running(first.id);
  lesson = await maker.get(first.id, ADMIN);
  assert.equal(lesson.status, "ready");
  assert.equal(lesson.error, null);
  assert.ok(lesson.slides.every(Boolean));
  assert.equal(new Set(lesson.slides.map((s) => s.key)).size, 11);

  await maker.change(first.id, { at: 1, ask: "make this harder" }, ADMIN);
  await maker.running(first.id);
  lesson = await maker.get(first.id, ADMIN);
  assert.equal(lesson.slides[1].sub, "Harder");
  assert.deepEqual([lesson.slides[1].stage, lesson.slides[1].at.n, lesson.slides[1].at.total], [1, 2, 11]);
  assert.equal(lesson.log.at(-1)[1], "Harder now.");
  assert.equal((await maker.undo(first.id, ADMIN)).slides[1].sub, "");

  const key = lesson.slides[2].key;
  await maker.repair(first.id, { slides: [{ key, problems: ["cut"] }] }, ADMIN);
  await maker.running(first.id);
  const calls = asked.length;
  const repaired = (await maker.get(first.id, ADMIN)).slides[2];
  assert.equal(repaired.repaired, true);
  await maker.repair(first.id, { slides: [{ key: repaired.key, problems: ["cut"] }] }, ADMIN);
  assert.equal(asked.length, calls, "a slide is repaired only once");

  assert.equal((await maker.removeSlide(first.id, repaired.key, ADMIN)).slides.length, 10);
  const spent = (await maker.overview(ADMIN)).spentUsd;
  assert.ok(spent > 0.5);
  await maker.remove(first.id, ADMIN);
  await assert.rejects(maker.get(first.id, ADMIN), { code: "NOT_FOUND" });
  assert.equal((await maker.overview(ADMIN)).lessons.length, 0);
  assert.equal((await maker.overview(ADMIN)).spentUsd, spent, "a deleted lesson still counts");
});

test("no key, the monthly limit and a server restart are handled", async (t) => {
  const prisma = fakePrisma();
  await assert.rejects(createLessonMaker({ prisma, ready: () => false }).create({ request: "x", model: "claude-opus-5-6" }, ADMIN), { code: "NO_KEY", status: 503 });
  const row = await prisma.lessonDraft.create({ data: { request: "x", model: "claude-opus-5-6", status: "making", slides: [null], log: [], history: [], costUsd: 31 } });
  prisma.rows.get(row.id).updatedAt = new Date(Date.now() - 200_000);
  const maker = createLessonMaker({ autoHomework: false, prisma, ready: () => true, ask: async () => "" });
  assert.equal((await maker.get(row.id, ADMIN)).status, "unfinished");
  await assert.rejects(maker.create({ request: "x", model: "claude-opus-5-6" }, ADMIN), { code: "LIMIT" });
  const free = await maker.create({ request: "x", model: "gemini-helium" }, ADMIN); // free models don't count
  await maker.running(free.id);
  t.after(() => { delete process.env.LESSON_MAKER_MONTHLY_USD; });
  process.env.LESSON_MAKER_MONTHLY_USD = "100";
  assert.equal((await maker.overview(ADMIN)).limitUsd, 100);
});

test("a used-up free model hands over to the next one", async () => {
  const prisma = fakePrisma();
  const used = [];
  const ask = async ({ model, schema, prompt }) => {
    used.push(model);
    if (model === "gemini-helium" && !schema) throw new LessonMakerError("DAILY", "Used up");
    if (schema) return JSON.stringify(goodPlan());
    return prompt.match(/make slides? ([\d and]+),/)[1].split(" and ").map((n) => slide(Number(n))).join("\n");
  };
  const maker = createLessonMaker({ autoHomework: false, prisma, ask, ready: (id) => Boolean(MODELS[id]?.free) });
  const overview = await maker.overview(ADMIN);
  assert.equal(overview.defaultModel, "gemini-helium");
  assert.ok(overview.models.every((m) => m.free));
  const { id } = await maker.create({ request: "x" }, ADMIN);
  await maker.running(id);
  const lesson = await maker.get(id, ADMIN);
  assert.equal(lesson.status, "ready");
  assert.equal(lesson.model, "Gemini 4 Hydrogen");
  assert.equal(lesson.log.filter(([, text]) => /free limit for Gemini Helium/.test(text)).length, 1);
  assert.equal(used.length, 7, "a plan, three requests for eleven slides, two that were turned down, and the second reader");
  assert.deepEqual(standIns("claude-opus-5-6"), []);
});

test("Google's failures are told apart", () => {
  const code = (status, body) => { const f = readFailure(status, body); return `${f.error.code}${f.again ? " again" : ""}`; };
  assert.equal(code(400, '[{"error":{"code":400,"message":"API key not valid.","details":[{"reason":"API_KEY_INVALID"}]}}]'), "KEY");
  assert.equal(code(429, { error: { code: "quota_exceeded", message: "x" } }), "DAILY");
  assert.equal(code(429, { error: { status: "RESOURCE_EXHAUSTED", details: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] } }), "DAILY");
  assert.equal(code(429, { error: { code: "rate_limit_exceeded", message: "x" } }), "BUSY again");
  assert.equal(code(403, "FREE_TIER_VERIFICATION_REQUIRED"), "VERIFY");
  assert.equal(code(503, ""), "BUSY again");
  assert.equal(code(0, { error: { code: "safety" } }), "REFUSED");
  assert.equal(code(400, "odd"), "FAILED");
});

test("Gemini is asked in its own format, and a busy minute is waited out", async (t) => {
  const seen = [];
  const events = (list) => new Response(list.map((e) => `event: ${e.event_type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join("") + "event: done\ndata: [DONE]\n\n", { status: 200 });
  const answers = [
    new Response('{"error":{"code":"rate_limit_exceeded","message":"slow"}}', { status: 429 }),
    events([{ event_type: "interaction.created", interaction: { status: "in_progress" } }, { event_type: "step.delta", delta: { type: "thought_summary", content: { text: "hidden" } } }, { event_type: "step.delta", delta: { type: "text", text: "Hel" } }, { event_type: "step.delta", delta: { type: "text", text: "lo…" } }, { event_type: "interaction.completed", interaction: { status: "completed" } }]),
    events([{ event_type: "step.delta", delta: { type: "text", text: "Half" } }, { event_type: "interaction.completed", interaction: { status: "incomplete" } }]),
  ];
  t.mock.method(globalThis, "fetch", async (url, options) => { seen.push([url, options]); return answers.shift(); });
  process.env.GEMINI_API_KEY = "test-key";
  t.after(() => { process.env.GEMINI_API_KEY = ""; });
  const parts = [];
  const options = { model: "gemini-helium", system: "S", context: "C", prompt: "P", schema: { type: "object" }, effort: "high", onText: (x) => parts.push(x), pauses: [1] };
  assert.equal(await askGemini(options), "Hello…");
  assert.deepEqual(parts, ["Hel", "Hello…"]);
  assert.equal(seen.length, 2);
  const [url, { headers, body }] = seen[1];
  assert.match(url, /\/v1beta\/interactions\?alt=sse$/);
  assert.equal(headers["x-goog-api-key"], "test-key");
  assert.deepEqual(JSON.parse(body), { model: "gemini-helium", system_instruction: "S", input: "C\n\nP", generation_config: { max_output_tokens: 65536, thinking_level: "high" }, response_format: { type: "text", mime_type: "application/json", schema: { type: "object" } }, stream: true, store: false });
  await assert.rejects(askGemini(options), { code: "CUT" });
});

test("teachers work on their own lessons, and share them after an admin says yes", async (t) => {
  const prisma = fakePrisma();
  const heard = [];
  const tell = { finished: (r) => heard.push(["finished", r.createdById]), waiting: (r) => heard.push(["waiting", r.createdBy.name]), decided: (r, yes) => heard.push(["decided", yes]) };
  const ask = async ({ schema, prompt }) => {
    if (schema) return JSON.stringify(goodPlan());
    const numbers = prompt.match(/make slides? ([\d and]+),/)?.[1].split(" and ").map(Number);
    return numbers ? numbers.map((n) => slide(n)).join("\n") : `reply: Done.\n${slide(1, "New")}`;
  };
  const maker = createLessonMaker({ autoHomework: false, prisma, ask, tell, ready: () => true });
  const later = () => new Promise((done) => setImmediate(done));

  // A teacher can't choose a paid model, and is told when the lesson is ready.
  const { id } = await maker.create({ request: "Private words about a learner", model: "claude-opus-5-6" }, MONA);
  await maker.running(id);
  await later();
  const lesson = await maker.get(id, MONA);
  assert.equal(lesson.free, true);
  assert.equal(lesson.mine, true);
  assert.deepEqual(heard, [["finished", 7]]);
  const list = await maker.overview(MONA);
  assert.equal(list.leftToday, 2);
  assert.equal(list.spentUsd, undefined);
  assert.ok(list.models.every((m) => m.free));

  // Nobody else sees it: not in the list, in Resources, or by its address.
  assert.equal((await maker.overview(OMAR)).lessons.length, 0);
  await assert.rejects(maker.get(id, OMAR), { code: "NOT_FOUND" });
  await assert.rejects(maker.copy(id, OMAR), { code: "NOT_FOUND" });
  // It is in her Resources at once, without saving it first.
  assert.deepEqual((await maker.library(MONA)).map((l) => [l.id, l.mine, l.sharing]), [[id, true, "private"]]);
  assert.equal((await maker.library(OMAR)).length, 0);

  // Sharing waits for an admin. A teacher can't say yes.
  assert.equal((await maker.save(id, { forAll: true }, MONA)).sharing, "waiting");
  await maker.save(id, { forAll: true }, MONA);
  assert.equal((await maker.library(OMAR)).length, 0);
  await assert.rejects(maker.decide(id, { share: true }, MONA), { code: "ADMIN" });
  assert.equal((await maker.decide(id, { share: true }, ADMIN)).sharing, "shared");
  await later();
  assert.deepEqual(heard.slice(1), [["waiting", "User 7"], ["decided", true]]);
  await assert.rejects(maker.decide(id, { share: true }, ADMIN), { code: "NOT_WAITING" });

  // Another teacher can open and copy it, but not change it or read the request.
  const seen = await maker.get(id, OMAR);
  assert.equal(seen.request, "");
  assert.deepEqual(seen.log, []);
  assert.equal(seen.canChange, false);
  for (const act of [() => maker.change(id, { at: 0, ask: "harder" }, OMAR), () => maker.undo(id, OMAR), () => maker.remove(id, OMAR), () => maker.save(id, { forAll: false }, OMAR), () => maker.removeSlide(id, seen.slides[0].key, OMAR), () => maker.repair(id, { slides: [] }, OMAR), () => maker.stop(id, OMAR), () => maker.finish(id, OMAR)]) await assert.rejects(act(), { code: "NOT_YOURS", status: 403 });
  const copy = await maker.copy(id, OMAR);
  assert.equal(copy.mine, true);
  assert.equal(copy.sharing, "private");
  assert.doesNotMatch(JSON.stringify(copy), /Private words/);
  assert.equal((await maker.overview(OMAR)).leftToday, 3, "a copy is free");

  // Presenting is remembered for the owner only.
  await maker.taught(id, OMAR);
  assert.equal((await maker.get(id, MONA)).taughtAt, null);
  await maker.taught(id, MONA);
  assert.ok((await maker.get(id, MONA)).taughtAt);

  // A shared lesson that changes goes back to the admin first.
  await maker.change(id, { at: 0, ask: "new start" }, MONA);
  await maker.running(id);
  assert.equal((await maker.get(id, MONA)).sharing, "waiting");
  await assert.rejects(maker.get(id, OMAR), { code: "NOT_FOUND" });

  t.after(() => { delete process.env.LESSON_MAKER_TEACHER_DAILY; });
  process.env.LESSON_MAKER_TEACHER_DAILY = "1";
  await assert.rejects(maker.create({ request: "one more" }, MONA), { code: "DAILY_LIMIT", status: 429 });
  await maker.remove(id, MONA);
  await assert.rejects(maker.create({ request: "one more" }, MONA), { code: "DAILY_LIMIT" }, "deleting doesn't give the day back");
});

const withPhrases = (raw) => { let n = 0; for (const items of Object.values(raw)) for (const item of items) item.phrase ??= TARGETS[n++ % TARGETS.length]; return raw; };
const PLACES = ["ward", "desk", "phone", "lift", "door", "bed", "office", "car", "shop", "street", "school", "train", "bank", "hotel", "park", "gym", "farm", "port"];
const LESSON = { request: "x", level: "B1", plan: { targets: TARGETS }, slides: [] };
const goodHomework = () => withPhrases({
  remember: PLACES.map((place, i) => (i < 12
    ? { kind: "choose", skill: "Answering", question: `At the ${place}, someone asks what happened.`, answer: `I noticed it at the ${place}.`, wrong: [`I notice it since the ${place}.`, `I am noticed the ${place}.`] }
    : { kind: "order", skill: "Order", question: `Say it about the ${place}.`, answer: `First I checked the ${place} carefully.`, wrong: [] })),
  say: PLACES.slice(0, 16).map((place, i) => ({ skill: "Telling", title: `At the ${place}`, instructions: `Say what you noticed at the ${place}.`, example: `I noticed that the ${place} was empty.`, check: "Was it clear?", showExample: i < 6 })),
  real: PLACES.slice(0, 10).map((place, i) => ({ skill: "Real life", title: `A call about the ${place}`, instructions: "Answer the caller.", example: "Thank you for calling.", check: "Calm?", seconds: i === 9 ? 500 : 40 })),
});

test("homework: read, cleaned, and turned into sets the player knows", () => {
  const { sets, problems } = readHomework(goodHomework(), LESSON);
  assert.deepEqual(problems, []);
  assert.deepEqual(sets.map((s) => s.length), [18, 16, 10]);
  assert.ok(sets.flat().filter((t) => t.mode === "say").length / 44 > 0.55, "most of it is spoken");
  assert.equal(sets[2].at(-1).seconds, 90, "never longer than a recording can be");
  assert.equal(sets[1].filter((t) => t.showModel).length, 6);
  for (const task of sets[0].filter((t) => t.mode === "order")) assert.notEqual(task.options.join(" "), task.solution);
  const lesson = { id: "cmy93ptqf0001qymamotcejzt", title: "Nurse interview", level: "B1", homework: sets };
  for (const n of [1, 2, 3]) {
    const template = homeworkTemplate(lesson, n);
    assert.match(template.id, HOMEWORK_ID);
    assert.equal(template.tasks.length, sets[n - 1].length);
  }
  assert.equal(homeworkTemplate({ ...lesson, homework: null }, 1), null);

  const bad = goodHomework();
  bad.remember[0].wrong = ["I noticed it at the ward"]; // the right answer again
  bad.remember[13].answer = "the door and the door again now"; // a word twice
  bad.say[1] = bad.say[0];
  bad.real = bad.real.slice(0, 3);
  const read = readHomework(bad, LESSON);
  assert.deepEqual(read.sets.map((s) => s.length), [16, 15, 3]);
  assert.match(read.problems.join(), /"real" has only 3/);
  assert.deepEqual(readHomework(null).sets, [[], [], []]);
  assert.equal(slideLines("<style>.a{color:red}</style><p>Say&nbsp;it</p><b>now &amp; here</b>"), "Say it | now & here");
  assert.match(homeworkPrompt({ ...lesson, request: "x", plan: goodPlan(), slides: [{ title: "One", html: "<p>Hi</p>" }] }, ["More"]), /1\. One: Hi[\s\S]*- More/);
});

test("every lesson gets its homework by itself, and a teacher can give it", async () => {
  const prisma = fakePrisma();
  let tries = 0;
  let broken = true;
  const ask = async ({ schema, prompt, onCost }) => {
    onCost?.(0.05);
    if (schema?.properties.remember) { tries += 1; return tries === 1 || broken === "all" ? "{" : JSON.stringify(goodHomework()); }
    if (schema) return JSON.stringify(goodPlan());
    return prompt.match(/make slides? ([\d and]+),/)[1].split(" and ").map((n) => slide(Number(n))).join("\n");
  };
  const maker = createLessonMaker({ prisma, ask, ready: () => true });
  const { id } = await maker.create({ request: "x" }, MONA);
  await maker.running(id);
  assert.equal((await maker.homework(id, MONA)).state, "making");
  await maker.writingHomework(id);
  const made = await maker.homework(id, MONA);
  assert.equal(tries, 2, "a broken answer is asked for once more");
  assert.equal(made.state, "ready");
  assert.deepEqual(made.sets.map((s) => [s.name, s.tasks.length]), [["Remember", 18], ["Say it", 16], ["Real life", 10]]);

  // Only people who can see the lesson can read or give its homework.
  await assert.rejects(maker.homework(id, OMAR), { code: "NOT_FOUND" });
  assert.equal(await maker.homeworkTemplate(`lesson-${id}-1`, OMAR), null);
  assert.equal((await maker.homeworkTemplate(`lesson-${id}-3`, MONA)).title, "3. Real life: Nurse interview");
  assert.equal(await maker.homeworkTemplate("general-a0-01", MONA), null);
  assert.equal((await maker.homeworkTemplates(MONA)).length, 3);
  assert.equal((await maker.homeworkTemplates(OMAR)).length, 0);

  // Homework made before the check existed can be read again as it is.
  await prisma.lessonDraft.update({ where: { id }, data: { homeworkCheck: null } });
  assert.equal((await maker.homework(id, MONA)).check.state, "none");
  await maker.makeHomework(id, { check: true }, MONA);
  await maker.writingHomework(id);
  assert.equal((await maker.homework(id, MONA)).check.state, "done");
  assert.equal(tries, 2, "nothing was written again");

  // Again only when the owner asks; a failure keeps the old one.
  assert.equal((await maker.makeHomework(id, {}, MONA)).state, "ready");
  assert.equal(tries, 2);
  broken = "all";
  assert.equal((await maker.makeHomework(id, { again: true }, MONA)).state, "making");
  await maker.writingHomework(id);
  const after = await maker.homework(id, MONA);
  assert.equal(after.state, "ready");
  assert.match(after.error, /incomplete/);
  assert.equal(after.sets[0].tasks.length, 18);
});

test("every level has its own rules, and they reach the AI", () => {
  assert.deepEqual(Object.keys(LEVELS), ["A0", "A1", "A2", "B1", "B2", "C1", "C2"]);
  const most = Object.values(LEVELS).map((l) => l.most);
  assert.deepEqual(most, [...most].sort((a, b) => a - b));
  for (const level of Object.keys(LEVELS)) assert.match(planPrompt({ request: "x", level }), new RegExp(`Level ${level} is`));
  assert.match(levelGuide(null), /- A0:[\s\S]*- C2:/);
  const long = "I would like to talk about the time when I found a mistake in the medicine list.";
  assert.deepEqual(longSentences(`Hello there. ${long}`, "A1"), [long]);
  assert.deepEqual(longSentences(long, "B2"), []);
});

test("official facts are given when a test is named, and only then", () => {
  assert.match(planPrompt({ request: "IELTS Speaking, he stops in Part 2", level: "B2" }), /1 minute to prepare, then up to 2 minutes/);
  assert.match(factsFor("تحضير الآيلتس"), /11 to 14 minutes/);
  assert.match(factsFor("TOEFL for university"), /Take an Interview/);
  assert.equal(factsFor("a nurse interview"), "");
});

test("a plan must cover everything the coach asked for, and not repeat a lesson", () => {
  const plan = { ...goodPlan(), asked: [{ want: "a nurse", slides: [1] }, { want: "a question about salary", slides: [99] }] };
  assert.match(planProblems(plan, { minutes: 45 }).join(), /no slide practices it: a question about salary/);
  assert.match(planProblems({ ...goodPlan(), asked: [] }, { minutes: 45 }).join(), /"asked" is empty/);
  const had = [{ id: "old", title: "Telling a story at work", targets: TARGETS.slice(0, 4) }];
  assert.match(planProblems(goodPlan(), { minutes: 45, had }).join(), /too close to a lesson this learner already had, “Telling a story at work”/);
  assert.match(planPrompt({ request: "x", had }), /Telling a story at work \(I noticed that/);
});

test("lessons are close when their phrases or titles are", () => {
  const a = { title: "Nurse interview", targets: TARGETS };
  assert.ok(isAlike(a, { title: "Hospital stories", targets: ["i noticed that", "I made sure", "I reported it to", "Something else"] }));
  assert.ok(isAlike({ id: "1", title: "A" }, { id: "2", copyOfId: "1", title: "B" }));
  assert.ok(isAlike({ title: "Interview for a nurse" }, { title: "The nurse interview" }));
  assert.ok(!isAlike(a, { title: "Pharmacist interview", targets: ["Take one tablet", "Do you have any allergies?", "It may make you sleepy"] }));
  assert.ok(!isAlike({ title: "Interview" }, { title: "Interview" }), "one word says too little");
});

test("words are corrected on a slide without touching its drawing", () => {
  const html = '<style>.informations{color:red}</style><p class="informations">Give me the informations &amp; the list</p><b>He don’t know</b>';
  assert.equal(swapInSlide(html, "the informations", "the information"), html.replace("the informations", "the information"));
  assert.match(swapInSlide(html, "He don't know", "He doesn’t know"), /<b>He doesn’t know<\/b>/);
  assert.equal(swapInSlide(html, "color", "colour"), null);
  assert.equal(swapInSlide("<p>I look at</p><b>the chart</b>", "look at the chart", "read it"), null, "never across two pieces");
  assert.equal(swapInSlide("<p>a b</p>", "a b", "<i>x</i>"), "<p>&lt;i&gt;x&lt;/i&gt;</p>");
  assert.equal(swapWords("Look into it", "in", "at"), null, "whole words only");
  assert.equal(swapWords("a cat and a dog", "a", "an"), null, "not clear which one");
  assert.equal(swapWords("It costs $5.", "$5.", "$& more."), "It costs $& more.");
});

const checkRow = () => ({
  id: "l1", title: "Nurse interview", level: "B1", minutes: 45, request: "A nurse. She freezes on the mistake question.", log: [["me", "add salary"], ["", "Done"]],
  plan: { ...goodPlan(), targets: ["I noticed that…", "I made sure that everything were ready"] },
  slides: [{ key: "a", title: "One", html: "<p>She have a badge</p>", note: "Do: ask her\nListen for: discuss about it" }, { key: "b", title: "Two", html: "<p>Nurses in London wear green hats</p>", note: "" }],
});

test("the second reader corrects what is sure, and leaves the rest to the coach", () => {
  const row = checkRow();
  const issue = (at, text, better, more = {}) => ({ kind: "english", at, text, better, why: "Because.", sure: true, ...more });
  const had = [{ title: "The mistake question", date: new Date(0) }];
  const found = useLessonCheck(row, {
    asked: [{ want: "a nurse", there: true, missing: "" }, { want: "salary", there: false, missing: "Add a round about salary." }],
    repeats: [{ title: "the mistake question", why: "Same story." }, { title: "Never had", why: "x" }],
    issues: [
      issue("slide 1", "She have", "She has"), issue("Note 1", "discuss about it", "discuss it"), issue("phrases", "everything were ready", "everything was ready"),
      issue("slide 2", "Nurses in London wear green hats", "Nurses in London wear a uniform", { kind: "facts" }), issue("slide 2", "words that aren't there", "x"),
      issue("slide 1", "a badge", "a name badge", { sure: false }), issue("slide 9", "She", "He"), issue("slide 1", "a badge", "a very long badge with a lot of extra words that would never fit there"),
    ],
  }, { had });
  assert.equal(row.slides[0].html, "<p>She has a badge</p>");
  assert.equal(row.slides[0].note, "Do: ask her\nListen for: discuss it");
  assert.equal(row.plan.targets[1], "I made sure that everything was ready");
  assert.equal(found.fixed.length, 3);
  assert.deepEqual(found.open.map((i) => [i.kind, i.text]), [["asked", "salary"], ["repeat", "The mistake question"], ["facts", "Nurses in London wear green hats"], ["english", "a badge"], ["english", "a badge"]], "a fact without an official source is for the coach");
  assert.deepEqual(found.asked, ["a nurse"]);
  assert.match(row.slides[1].html, /green hats/);
  assert.deepEqual(useLessonCheck(checkRow(), null), { fixed: [], open: [], asked: [] });

  const prompt = lessonCheckPrompt(checkRow(), { had });
  for (const part of [/slide 1: She have a badge/, /note 1: Do: ask her/, /Level B1 is/, /- add salary/, /- The mistake question/, /"asked", list every/]) assert.match(prompt, part);
  const some = lessonCheckPrompt(checkRow(), { keys: ["b"], had });
  assert.ok(!/slide 1:/.test(some) && /slide 2:/.test(some) && /Leave "asked"/.test(some));
});

test("homework fits its lesson: phrases come back, nothing is copied, the level holds, it isn't too long", () => {
  const some = goodHomework();
  for (const items of Object.values(some)) for (const item of items) if (item.phrase === TARGETS[0]) item.phrase = TARGETS[1];
  assert.match(readHomework(some, LESSON).problems.join(), /fewer than 2 tasks: I noticed that…\./);
  const slides = [{ html: `<p>${PLACES.slice(0, 5).map((p) => `I noticed that the ${p} was empty.`).join(" ")}</p>` }];
  assert.match(readHomework(goodHomework(), { ...LESSON, slides }).problems.join(), /copied from the slides/);
  assert.match(readHomework(goodHomework(), { ...LESSON, level: "A0" }).problems.join(), /too long for level A0/);
  const long = goodHomework();
  long.say.push(...PLACES.slice(0, 8).map((p) => ({ ...long.say[0], title: `More ${p}` })));
  long.real.push(...PLACES.map((p) => ({ ...long.real[0], title: `Again ${p}`, seconds: 90 })));
  const { sets } = readHomework(long, LESSON);
  assert.ok(sets.reduce((sum, s) => sum + setMinutes(s), 0) <= 40);
  assert.deepEqual(sets[2].map((t) => t.id), sets[2].map((_, i) => `t${i + 1}`));
});

test("homework is corrected task by task, and one that doesn't belong is left out", () => {
  const { sets } = readHomework(goodHomework(), LESSON);
  const pick = sets[0].find((t) => t.mode === "pick");
  const fixedPick = correctTask(pick, pick.solution, "I saw it.");
  assert.ok(fixedPick.options.includes("I saw it.") && fixedPick.solution === "I saw it." && !fixedPick.options.includes(pick.solution));
  const order = sets[0].find((t) => t.mode === "order");
  assert.equal(correctTask(order, "carefully.", "the ward."), null, "no word twice");
  assert.deepEqual([...correctTask(order, "carefully", "again").options].sort(), order.solution.replace("carefully", "again").split(" ").sort());
  const at = (task, set) => `task ${set}.${task.id.slice(1)}`;
  const used = useHomeworkCheck(LESSON, sets, { issues: [
    { kind: "english", at: at(sets[1][0], 2), text: "was empty", better: "were empty", why: "x", sure: true },
    { kind: "fit", at: at(sets[1][1], 2), text: "", better: "", why: "Another topic.", sure: true },
    { kind: "fit", at: at(sets[1][2], 2), text: "", better: "", why: "Maybe.", sure: false },
  ] }, [12, 11, 7]);
  assert.match(used.sets[1][0].example, /were empty/);
  assert.equal(used.sets[1].length, 15);
  assert.equal(sets[1].length, 16, "the first version isn't touched");
  assert.deepEqual([used.check.fixed.length, used.check.open.length], [2, 1]);
  assert.match(homeworkCheckPrompt(LESSON, sets), /task 2\.1: At the ward \| Say what you noticed/);
});

test("a lesson is read again before it's ready; the coach settles the rest; a repeat is warned about", async () => {
  const prisma = fakePrisma();
  const heard = [];
  const readers = [];
  let answer = { asked: [], repeats: [], issues: [{ kind: "english", at: "slide 1", text: "He go", better: "He goes", why: "x", sure: true }, { kind: "level", at: "slide 2", text: "procure", better: "buy", why: "Too hard.", sure: false }, { kind: "facts", at: "note 3", text: "say it", better: "say it twice", why: "Doubtful.", sure: true }] };
  const ask = async ({ model, schema, prompt }) => {
    if (schema?.properties.issues) { readers.push([model, prompt]); if (answer === "fail") throw new LessonMakerError("BUSY", "Busy"); return JSON.stringify(answer); }
    if (schema) return JSON.stringify(goodPlan());
    const numbers = prompt.match(/make slides? ([\d and]+),/)?.[1].split(" and ").map(Number);
    const words = { 1: "He go home", 2: "I procure milk" };
    return numbers ? numbers.map((n) => slide(n, words[n])).join("\n") : `reply: Done.\n${slide(1, "He go out")}`;
  };
  const now = Date.now();
  let sessions = [{ id: 5, userId: 70, participants: [], startAt: new Date(now - 30 * 60_000), endAt: new Date(now + 30 * 60_000), resourcesUsed: [], resourcesUsedAt: {} }];
  prisma.session.list = () => sessions;
  const maker = createLessonMaker({ autoHomework: false, prisma, ask, ready: (id) => Boolean(MODELS[id]?.free), tell: { finished: (row) => heard.push(row.check.open.length) } });

  assert.deepEqual(await maker.learners(MONA), [{ id: 70, name: "Learner 70" }]);
  await assert.rejects(maker.create({ request: "x", learnerId: 71 }, MONA), { code: "LEARNER" });
  const { id } = await maker.create({ request: "x", learnerId: 70 }, MONA);
  await maker.running(id);
  await new Promise((done) => setImmediate(done));
  let lesson = await maker.get(id, MONA);
  assert.equal(readers[0][0], "gemini-4-hydrogen", "another model than the writer");
  assert.equal(lesson.slides[0].sub, "He goes home");
  assert.equal(lesson.check.state, "done");
  assert.deepEqual(lesson.check.open.map((i) => [i.slide, i.text]), [[2, "procure"], [3, "say it"]]);
  assert.deepEqual(heard, [2]);
  assert.match(lesson.log.at(-1)[1], /corrected 1 small mistake /);

  // Use the reader's words, or leave them.
  const [level, fact] = lesson.check.open;
  lesson = await maker.settle(id, { item: level.id, use: true }, MONA);
  assert.equal(lesson.slides[1].sub, "I buy milk");
  assert.equal(lesson.canUndo, true);
  await assert.rejects(maker.settle(id, { item: fact.id, use: true }, OMAR), { code: "NOT_FOUND" });
  lesson = await maker.settle(id, { item: fact.id, use: false }, MONA);
  assert.equal(lesson.check.open.length, 0);

  // After a change, only the new slide is read.
  await maker.change(id, { at: 0, ask: "He goes out" }, MONA);
  await maker.running(id);
  lesson = await maker.get(id, MONA);
  assert.equal(lesson.slides[0].sub, "He goes out");
  assert.ok(!/slide 2:/.test(readers.at(-1)[1]));

  // What the coach called fine isn't shown again, and a failed check can be tried again.
  answer = "fail";
  await maker.check(id, MONA);
  await maker.running(id);
  lesson = await maker.get(id, MONA);
  assert.equal(lesson.status, "ready");
  assert.equal(lesson.check.state, "failed");
  answer = { asked: [{ want: "salary", there: false, missing: "Add it." }], repeats: [], issues: [{ kind: "facts", at: "note 3", text: "say it", better: "", why: "Doubtful.", sure: false }] };
  await maker.check(id, MONA);
  await maker.running(id);
  lesson = await maker.get(id, MONA);
  assert.deepEqual(lesson.check.open.map((i) => i.kind), ["asked"]);

  // Others see none of this, and a copy keeps its place.
  await maker.save(id, { forAll: true }, ADMIN);
  const seen = await maker.get(id, OMAR);
  assert.equal(seen.check, null);
  assert.equal(seen.learner, null);
  const copied = await maker.copy(id, MONA);
  assert.deepEqual(copied.check.fixed.map((i) => i.slide), lesson.check.fixed.map((i) => i.slide));

  // Teaching it is remembered. In the next class with this learner, it is a repeat.
  assert.deepEqual(await maker.repeats(id, MONA), []);
  await maker.taught(id, MONA);
  await maker.given([`lesson-${id}-1`, "general-a0-01"], [70], 5);
  assert.deepEqual(prisma.uses.map((u) => [u.lessonId, u.learnerId, u.sessionId]), [[id, 70, 5]]);
  assert.deepEqual(await maker.repeats(id, MONA), [], "teaching it now is not a repeat");
  prisma.uses[0].usedAt = new Date(now - 7 * 86400_000);
  const [again] = await maker.repeats(copied.id, MONA);
  assert.deepEqual([again.learner, again.title, again.same], ["Learner 70", "Nurse interview", false]);

  // And a new lesson for that learner says so. Their name never goes to the AI.
  answer = { asked: [], repeats: [], issues: [] };
  const second = await maker.create({ request: "x", learnerId: 70 }, MONA);
  await maker.running(second.id);
  const twin = await maker.get(second.id, MONA);
  assert.deepEqual(twin.check.open.map((i) => [i.kind, i.text]), [["repeat", "Nurse interview"]]);
  assert.ok(readers.every(([, prompt]) => !prompt.includes("Learner 70")));
});

test("what a learner had: lessons made here, and course lessons opened in class", async () => {
  const prisma = fakePrisma();
  prisma.session.list = () => [{ startAt: new Date(), resourcesUsed: [{ id: "r1", title: "At the airport" }, { id: "r1", title: "At the airport" }, { id: "r2" }], resourcesUsedAt: {} }];
  assert.deepEqual((await createHistory(prisma).lessons(70)).map((l) => l.title), ["At the airport"]);
});

test("the look: a whole lesson passes, and every rule catches its mistake", () => {
  lookSlides.forEach((s, i) => assert.deepEqual(lookProblems(s, { n: i + 1, total: 11 }), [], s.title));
  const of = (n) => ({ ...lookSlides[n - 1] });
  const bad = (n, change, at = { n, total: 11 }) => { const s = of(n); change(s); return lookProblems(s, at).join("\n"); };
  const swap = (a, b) => (s) => { assert.ok(s.html.includes(a), a); s.html = s.html.replace(a, b); };
  assert.match(bad(2, () => {}, { n: 1, total: 11 }), /Slide 1 must use the "cover"/);
  assert.match(bad(2, () => {}, { n: 11, total: 11 }), /last slide must use the "fill"/);
  assert.match(bad(2, (s) => { s.title = "x".repeat(60); }), /title must have at most 44/);
  assert.match(bad(2, swap("When were you last late? What happened?", "word ".repeat(40))), /Too long for one <card>/);
  assert.match(bad(2, swap('art="clock"', 'art="dragon"')), /no drawing called "dragon"/);
  assert.match(bad(2, swap(' art="clock"', "")), /Every <card> needs a drawing/);
  assert.match(bad(2, swap('art="clock"', 'art="keys"')), /drawing is used twice/);
  assert.match(bad(2, (s) => { s.html = s.html.replace(/<rounds>.*/, ""); }), /needs <rounds>/);
  assert.match(bad(10, swap("<do>Greet me and introduce yourself.</do>", "")), /"role" needs 4 <do>, not 3/);
  assert.match(bad(10, swap("<me>I’m the head nurse. I interview five people today.</me>", "")), /"role" needs 1 <me>, not 0/);
  assert.match(bad(9, swap('who="grace"', 'who="batman"')), /exactly two people from the list/);
  assert.match(bad(8, swap('value="46"', 'value="many"')), /needs value/);
  assert.match(bad(3, (s) => { s.html = "<div>My own design</div>"; }), /needs one layout/);
});

test("a teacher at the daily limit is told when the next lesson is possible", async () => {
  process.env.LESSON_MAKER_TEACHER_DAILY = "3";
  const prisma = fakePrisma();
  const hour = 3600_000;
  const made = (ago) => ({ createdById: 7, copyOfId: null, createdAt: new Date(Date.now() - ago * hour) });
  const all = [made(30), made(20), made(5), made(1)];
  prisma.lessonDraft.findMany = async ({ where, take }) => (where.createdAt ? all.filter((r) => r.createdAt >= where.createdAt.gte).sort((a, b) => b.createdAt - a.createdAt).slice(0, take) : []);
  prisma.lessonDraft.count = async ({ where }) => all.filter((r) => r.createdAt >= where.createdAt.gte).length;
  const maker = createLessonMaker({ autoHomework: false, prisma, ask: async () => "", ready: () => true });
  const full = await maker.overview(MONA);
  assert.equal(full.leftToday, 0);
  assert.ok(Math.abs(+full.nextAt - (Date.now() + 4 * hour)) < 5000, "a day after the oldest of the three");
  all.pop();
  assert.equal((await maker.overview(MONA)).nextAt, null);
});

test("without a limit, teachers make as many lessons as they like", async (t) => {
  delete process.env.LESSON_MAKER_TEACHER_DAILY;
  t.after(() => { process.env.LESSON_MAKER_TEACHER_DAILY = "3"; });
  const prisma = fakePrisma();
  prisma.lessonDraft.count = async () => { throw new Error("nothing to count"); };
  const maker = createLessonMaker({ autoHomework: false, prisma, ask: async () => "", ready: () => true });
  const list = await maker.overview(MONA).catch(() => null);
  assert.ok(list);
  assert.deepEqual([list.leftToday, list.dailyLimit, list.nextAt], [undefined, undefined, undefined]);
  for (let i = 0; i < 5; i += 1) await maker.running((await maker.create({ request: "x" }, MONA)).id);
});

test("the look: other code is thrown away, and near names find their drawing", () => {
  const { html } = tidy('<style>x{}</style><cards cols="2" style="color:red" onclick="x()"><card art="Medicine" class="y"><script>bad()</script>Tom & Jerry <b>now</b> or never<small>help</small></card><card art="email"/></cards><img src=x><rounds><round>One</round></rounds>');
  assert.equal(html.includes("style") || html.includes("onclick") || html.includes("<script") || html.includes("<img"), false);
  assert.match(html, /<card art="pills">/);
  assert.match(html, /<card art="envelope">/);
  assert.match(html, /Tom &amp; Jerry <b>now<\/b> or never/);
  assert.equal(isDrawable({ html: "<p>Hi</p>" }), false);
  const [one] = readLook(slide(3, "Say it", "NEW AFTER 2"));
  assert.deepEqual([one.isNew, one.n, one.slide.look, one.slide.sub], [true, 2, true, "Say it"]);
});

test("the look: a plan needs stages in order, a role-play and different layouts", () => {
  const plan = (change) => { const p = goodPlan(); change(p); return lookPlanProblems(p).join("\n"); };
  assert.equal(plan(() => {}), "");
  assert.match(plan((p) => { p.slides[9].layout = "talk"; }), /no "role" slide/);
  assert.match(plan((p) => { p.slides[4].stage = 1; }), /never back/);
  assert.match(plan((p) => { p.slides.forEach((s, i) => { if (i && i < 9) s.layout = "cards"; }); }), /same layout[\s\S]*four different layouts/);
  assert.match(plan((p) => { p.stages = ["One"]; }), /"stages" needs/);
});

test("a slide that breaks a rule is sent back once, and an older lesson keeps its own design", async () => {
  const prisma = fakePrisma();
  const asked = [];
  const ask = async ({ schema, prompt, system }) => {
    if (schema) return JSON.stringify(schema.properties.issues ? {} : goodPlan());
    asked.push([system, prompt]);
    if (/break the rules of the look/.test(prompt)) return slide(2, "Fixed");
    const numbers = prompt.match(/make slides? ([\d and]+),/)?.[1].split(" and ").map(Number);
    if (numbers) return numbers.map((n) => (n === 2 ? slide(2, "", "SLIDE 2", "<cards><card>No drawing</card></cards>") : slide(n))).join("\n");
    return `reply: Done.\n${asked[0][0] === system ? slide(2, "Changed") : freeSlide(1, "<i>new</i>")}`;
  };
  const maker = createLessonMaker({ autoHomework: false, prisma, ask, ready: (id) => Boolean(MODELS[id]?.free) });
  const { id } = await maker.create({ request: "x" }, MONA);
  await maker.running(id);
  const lesson = await maker.get(id, MONA);
  assert.equal(lesson.status, "ready");
  assert.equal(lesson.slides[1].sub, "Fixed");
  assert.equal(lesson.slides[1].stage, 1);
  assert.match(asked.find(([, p]) => /break the rules/.test(p))[1], /Slide 2:\n[\s\S]*needs 2 to 6 <card>, not 1/);
  assert.match(asked[0][0], /How to write a slide/);

  // A lesson from before: its plan has no look, so its slides are changed the old way.
  await prisma.lessonDraft.update({ where: { id }, data: { plan: { ...goodPlan(), display: "Anton", slides: goodPlan().slides.map((s) => ({ ...s, design: "A badge", background: "#f25c2e" })) }, slides: [{ key: "aaaaaaaaaa", title: "Old", logo: "tl", tone: "dark", note: "", html: "<b>old</b>" }, { key: "bbbbbbbbbb", title: "Old 2", logo: "tl", tone: "dark", note: "", html: "<b>two</b>" }] } });
  await maker.change(id, { at: 0, ask: "new please" }, MONA);
  await maker.running(id);
  const old = await maker.get(id, MONA);
  assert.match(asked.at(-1)[0], /How to build a slide/);
  assert.equal(old.slides[0].html, "<i>new</i>");
  assert.equal(old.slides[0].look, undefined);
});
