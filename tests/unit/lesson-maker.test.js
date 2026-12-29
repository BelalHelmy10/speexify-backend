import test from "node:test";
import assert from "node:assert/strict";
import { createLessonMaker } from "../../src/services/lessonMaker/index.js";
import { costOf } from "../../src/services/lessonMaker/claude.js";
import { askGemini, readFailure } from "../../src/services/lessonMaker/gemini.js";
import { LessonMakerError, MODELS, standIns } from "../../src/services/lessonMaker/models.js";
import { applyChange, planProblems, practiceNumbers, readRemovals, readReply, readSlides } from "../../src/services/lessonMaker/rules.js";

const TARGETS = ["I noticed that…", "I made sure…", "I reported it to…", "Since then, I…", "What I learned was…", "First I…, then I…"];
const goodPlan = () => ({
  title: "Nurse interview", group: "Job interviews", level: "B1", minutes: 45, about: "Tell a true story.", assumed: "I chose B1.", display: "Anton", targets: TARGETS,
  slides: Array.from({ length: 11 }, (_, i) => ({ title: `Slide ${i + 1}`, kind: i === 9 ? "real" : i === 3 ? "text" : "practice", minutes: i ? 4.2 : 2, speakingMinutes: i ? 3.4 : 1.5, turns: 12, task: "Say it", rounds: ["with words", "without"], uses: TARGETS, design: "A badge", background: "#f25c2e" })),
});
const ADMIN = { id: 1, admin: true };
const MONA = { id: 7, admin: false };
const OMAR = { id: 8, admin: false };
const slide = (n, html = `<div>${n}</div>`, head = `SLIDE ${n}`) => `===${head}===\ntitle: Slide ${n}\nlogo: tl dark\nnote:\nDo: say it\nAnswers: a, b\nhtml:\n${html}\n===END===`;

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
  const text = `reply: I made two changes.\n${slide(2)}\n${slide(2, "<p>new</p>", "NEW AFTER 2")}\n===REMOVE 1===\n===SLIDE 3===\ntitle: Half`;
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
  return {
    rows,
    lessonDraft: {
      create: async ({ data }) => { const row = { id: `lesson${String(++n).padStart(6, "0")}`, title: "New lesson", group: "Other", plan: null, error: null, costUsd: 0, createdAt: new Date(), updatedAt: new Date(), deletedAt: null, inResources: false, sharing: "private", taughtAt: null, copyOfId: null, ...copy(data), createdBy: { name: `User ${data.createdById}` } }; rows.set(row.id, row); return copy(row); },
      update: async ({ where, data }) => { Object.assign(rows.get(where.id), copy(data)); return copy(rows.get(where.id)); },
      updateMany: async ({ where, data }) => { const row = rows.get(where.id); if (!row || row.deletedAt) return { count: 0 }; Object.assign(row, { ...data, plan: null }); return { count: 1 }; },
      findFirst: async ({ where }) => { const row = rows.get(where.id); return row && !row.deletedAt ? copy(row) : null; },
      findMany: async ({ where }) => [...rows.values()].filter((r) => !r.deletedAt && (!where.createdById || r.createdById === where.createdById) && (!where.OR || (r.status === "ready" && (r.sharing === "shared" || (r.createdById === where.OR[1].createdById && r.inResources))))).map(copy),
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
    return `reply: Harder now.\n${slide(2, "<b>hard</b>")}`;
  };
  const maker = createLessonMaker({ prisma, ask, ready: () => true });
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
  assert.equal(lesson.slides[1].html, "<b>hard</b>");
  assert.equal(lesson.log.at(-1)[1], "Harder now.");
  assert.equal((await maker.undo(first.id, ADMIN)).slides[1].html, "<div>2</div>");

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
  const maker = createLessonMaker({ prisma, ready: () => true, ask: async () => "" });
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
  const maker = createLessonMaker({ prisma, ask, ready: (id) => Boolean(MODELS[id]?.free) });
  const overview = await maker.overview(ADMIN);
  assert.equal(overview.defaultModel, "gemini-helium");
  assert.ok(overview.models.every((m) => m.free));
  const { id } = await maker.create({ request: "x" }, ADMIN);
  await maker.running(id);
  const lesson = await maker.get(id, ADMIN);
  assert.equal(lesson.status, "ready");
  assert.equal(lesson.model, "Gemini 4 Hydrogen");
  assert.equal(lesson.log.filter(([, text]) => /free limit for Gemini Helium/.test(text)).length, 1);
  assert.equal(used.length, 6, "a plan, three requests for eleven slides, and two that were turned down");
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
    return numbers ? numbers.map((n) => slide(n)).join("\n") : `reply: Done.\n${slide(1, "<b>new</b>")}`;
  };
  const maker = createLessonMaker({ prisma, ask, tell, ready: () => true });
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
  assert.equal((await maker.library(MONA)).length, 0);
  await maker.save(id, { forAll: false }, MONA);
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
