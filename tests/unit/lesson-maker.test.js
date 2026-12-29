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
      create: async ({ data }) => { const row = { id: `lesson${String(++n).padStart(6, "0")}`, title: "New lesson", group: "Other", plan: null, error: null, costUsd: 0, createdAt: new Date(), updatedAt: new Date(), deletedAt: null, ...copy(data) }; rows.set(row.id, row); return copy(row); },
      update: async ({ where, data }) => { Object.assign(rows.get(where.id), copy(data)); return copy(rows.get(where.id)); },
      updateMany: async ({ where, data }) => { const row = rows.get(where.id); if (!row || row.deletedAt) return { count: 0 }; Object.assign(row, { ...data, plan: null }); return { count: 1 }; },
      findFirst: async ({ where }) => { const row = rows.get(where.id); return row && !row.deletedAt ? copy(row) : null; },
      findMany: async () => [...rows.values()].filter((r) => !r.deletedAt).map(copy),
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
  const first = await maker.create({ request: "A nurse with an interview", level: null, minutes: 45, model: "claude-opus-5-6" }, 1);
  assert.equal(first.status, "planning");
  await assert.rejects(maker.undo(first.id), { code: "WORKING" });
  await maker.running(first.id);
  assert.match(asked[1], /has no second, harder round/);
  let lesson = await maker.get(first.id);
  assert.equal(lesson.status, "unfinished");
  assert.equal(lesson.error, "Busy");
  assert.equal(lesson.slides.length, 11);
  assert.ok(lesson.slides[0] && !lesson.slides[4]);

  failOn = 0;
  await maker.finish(first.id);
  await maker.running(first.id);
  lesson = await maker.get(first.id);
  assert.equal(lesson.status, "ready");
  assert.equal(lesson.error, null);
  assert.ok(lesson.slides.every(Boolean));
  assert.equal(new Set(lesson.slides.map((s) => s.key)).size, 11);

  await maker.change(first.id, { at: 1, ask: "make this harder" });
  await maker.running(first.id);
  lesson = await maker.get(first.id);
  assert.equal(lesson.slides[1].html, "<b>hard</b>");
  assert.equal(lesson.log.at(-1)[1], "Harder now.");
  assert.equal((await maker.undo(first.id)).slides[1].html, "<div>2</div>");

  const key = lesson.slides[2].key;
  await maker.repair(first.id, { slides: [{ key, problems: ["cut"] }] });
  await maker.running(first.id);
  const calls = asked.length;
  const repaired = (await maker.get(first.id)).slides[2];
  assert.equal(repaired.repaired, true);
  await maker.repair(first.id, { slides: [{ key: repaired.key, problems: ["cut"] }] });
  assert.equal(asked.length, calls, "a slide is repaired only once");

  assert.equal((await maker.removeSlide(first.id, repaired.key)).slides.length, 10);
  const spent = (await maker.overview()).spentUsd;
  assert.ok(spent > 0.5);
  await maker.remove(first.id);
  await assert.rejects(maker.get(first.id), { code: "NOT_FOUND" });
  assert.equal((await maker.overview()).lessons.length, 0);
  assert.equal((await maker.overview()).spentUsd, spent, "a deleted lesson still counts");
});

test("no key, the monthly limit and a server restart are handled", async (t) => {
  const prisma = fakePrisma();
  await assert.rejects(createLessonMaker({ prisma, ready: () => false }).create({ request: "x", model: "claude-opus-5-6" }, 1), { code: "NO_KEY", status: 503 });
  const row = await prisma.lessonDraft.create({ data: { request: "x", model: "claude-opus-5-6", status: "making", slides: [null], log: [], history: [], costUsd: 31 } });
  prisma.rows.get(row.id).updatedAt = new Date(Date.now() - 200_000);
  const maker = createLessonMaker({ prisma, ready: () => true, ask: async () => "" });
  assert.equal((await maker.get(row.id)).status, "unfinished");
  await assert.rejects(maker.create({ request: "x", model: "claude-opus-5-6" }, 1), { code: "LIMIT" });
  const free = await maker.create({ request: "x", model: "gemini-helium" }, 1); // free models don't count
  await maker.running(free.id);
  t.after(() => { delete process.env.LESSON_MAKER_MONTHLY_USD; });
  process.env.LESSON_MAKER_MONTHLY_USD = "100";
  assert.equal((await maker.overview()).limitUsd, 100);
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
  const overview = await maker.overview();
  assert.equal(overview.defaultModel, "gemini-helium");
  assert.ok(overview.models.every((m) => m.free));
  const { id } = await maker.create({ request: "x" }, 1);
  await maker.running(id);
  const lesson = await maker.get(id);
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
