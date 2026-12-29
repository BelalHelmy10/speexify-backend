// Lesson maker (/admin/lesson-maker): a coach's request in, a lesson of
// practice slides out. Making one takes minutes, so it runs in the background
// and every finished slide is saved at once; the page asks for news.
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { logger } from "../../lib/logger.js";
import { askClaude, explain } from "./claude.js";
import { askGemini } from "./gemini.js";
import { LessonMakerError, MODELS, isReady, standIns } from "./models.js";
import { PLAN_SCHEMA, PLAN_SYSTEM, SLIDE_SYSTEM, changePrompt, lessonContext, planPrompt, repairPrompt, slidesPrompt } from "./prompts.js";
import { applyChange, planProblems, practiceNumbers, readRemovals, readReply, readSlides } from "./rules.js";

const HEARTBEAT_MS = 20_000;
const STALE_MS = 90_000; // no heartbeat for this long: the server restarted
const MAX_LESSONS_AT_ONCE = 2;
const UNDO_STEPS = 5;
const USED_UP_MS = 60 * 60_000; // then the model is tried again
const WORKING = ["planning", "making", "changing"];
const REPAIRS_AT_ONCE = 4;

const newKey = () => randomBytes(5).toString("hex");
const withKey = (slide) => ({ ...slide, key: newKey() });
const notFound = () => new LessonMakerError("NOT_FOUND", "This lesson isn’t here anymore.", 404);

function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
export function monthlyLimit() {
  const value = Number(process.env.LESSON_MAKER_MONTHLY_USD);
  return Number.isFinite(value) && value > 0 ? value : 30;
}

const askModel = (options) => (MODELS[options.model].company === "google" ? askGemini : askClaude)(options);

export function createLessonMaker({ prisma, ask = askModel, ready = isReady }) {
  const live = new Map(); // lesson id → the lesson being worked on
  const usedUp = new Map(); // free model → when it reported its daily limit
  const isUsedUp = (model) => Date.now() - (usedUp.get(model) || 0) < USED_UP_MS;

  const isStale = (row) => WORKING.includes(row.status) && !live.has(row.id) && Date.now() - +row.updatedAt > STALE_MS;
  const statusOf = (row) => (isStale(row) ? "unfinished" : row.status);

  const publicSlide = (slide) => slide && { key: slide.key, title: slide.title, logo: slide.logo, tone: slide.tone, note: slide.note, html: slide.html, repaired: Boolean(slide.repaired) };
  function summary(row) {
    return {
      id: row.id, title: row.title, level: row.level, group: row.group, status: statusOf(row), model: MODELS[row.model]?.name || row.model, free: Boolean(MODELS[row.model]?.free),
      costUsd: Number(row.costUsd), createdAt: row.createdAt, slideCount: row.slides.length, cover: publicSlide(row.slides.find(Boolean)) || null,
    };
  }
  function full(row) {
    const plan = row.plan;
    return {
      ...summary(row), request: row.request, minutes: row.minutes, error: isStale(row) ? "The server restarted before this was finished." : row.error,
      about: plan?.about || "", targets: plan?.targets || [], numbers: practiceNumbers(plan),
      slides: row.slides.map(publicSlide),
      plan: (plan?.slides || []).map(({ title, task }) => ({ title, task })),
      log: row.log, canUndo: row.history.length > 0,
    };
  }

  async function find(id) {
    const row = live.get(id)?.row || (await prisma.lessonDraft.findFirst({ where: { id, deletedAt: null } }));
    if (!row) throw notFound();
    return row;
  }

  async function spentThisMonth() {
    const { _sum } = await prisma.lessonDraft.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: monthStart() } } });
    return Number(_sum.costUsd || 0);
  }
  const offered = () => Object.keys(MODELS).filter(ready);
  async function mayStart(model) {
    if (!ready(model)) throw new LessonMakerError("NO_KEY", `The key for ${MODELS[model]?.name || "this model"} isn’t set up yet.`, 503);
    if (live.size >= MAX_LESSONS_AT_ONCE) throw new LessonMakerError("BUSY", "Two lessons are being made already. Please wait for one to finish.", 429);
    if (MODELS[model].free) return;
    const limit = monthlyLimit();
    if ((await spentThisMonth()) >= limit) throw new LessonMakerError("LIMIT", `This month’s limit of $${limit} has been reached.`, 429);
  }

  /** Runs work on one lesson in the background, saving as it goes. One job at a time for each lesson. */
  function start(row, status, work) {
    if (live.has(row.id)) throw new LessonMakerError("WORKING", "This lesson is still being worked on.", 409);
    const ctl = new AbortController();
    row.status = status;
    row.error = null;
    let queue = Promise.resolve();
    const save = () => {
      const { status, model, title, group, level, minutes, plan, slides, log, history, error, costUsd } = row;
      const data = { status, model, title, group, level, minutes, slides, log, history, error, costUsd: Number(costUsd), ...(plan ? { plan } : {}), updatedAt: new Date() };
      queue = queue.then(() => prisma.lessonDraft.update({ where: { id: row.id }, data })).catch((err) => logger.error({ err, lessonId: row.id }, "lesson maker save failed"));
      return queue;
    };
    const job = {
      row, ctl, save, signal: ctl.signal,
      async ask(options) {
        const onCost = (usd) => { row.costUsd = Number(row.costUsd) + usd; };
        for (;;) {
          const { model } = row;
          try {
            return await ask({ model, signal: ctl.signal, onCost, ...options });
          } catch (err) {
            if (err?.code !== "DAILY") throw err;
            usedUp.set(model, Date.now());
            // Two requests can run at once; the other one may have moved on already.
            const next = row.model !== model ? row.model : standIns(model).find((id) => ready(id) && !isUsedUp(id));
            if (!next) throw err;
            if (row.model === model) row.log.push(["", `Today’s free limit for ${MODELS[model].name} is used up, so ${MODELS[next].name} is going on.`]);
            row.model = next;
          }
        }
      },
    };
    live.set(row.id, job);
    const beat = setInterval(save, HEARTBEAT_MS);
    beat.unref?.();
    job.done = (async () => {
      await save();
      try {
        await work(job);
      } catch (err) {
        const known = explain(err);
        if (!["STOPPED", "REFUSED"].includes(known.code)) logger.error({ err, lessonId: row.id, code: known.code }, "lesson maker job failed");
        row.error = known.message;
      } finally {
        clearInterval(beat);
        row.status = row.slides.length && row.slides.every(Boolean) ? "ready" : "unfinished";
        if (row.status === "ready") row.error = null; // a failed change is explained in the messages
        await save();
        live.delete(row.id);
      }
    })();
    return full(row);
  }

  async function makePlan({ row, ask: request, save }) {
    const wanted = { request: row.request, level: row.level, minutes: row.minutes };
    const read = async (prompt) => {
      let plan;
      try {
        plan = JSON.parse(await request({ system: PLAN_SYSTEM, prompt, schema: PLAN_SCHEMA, effort: "high" }));
      } catch (err) {
        if (err instanceof SyntaxError) throw new LessonMakerError("CUT", "The plan came back incomplete. Please try again.");
        throw err;
      }
      if (!plan.slides?.length) throw new LessonMakerError("CUT", "The plan came back empty. Please try again.");
      return plan;
    };
    let plan = await read(planPrompt(wanted));
    let problems = planProblems(plan, wanted);
    if (problems.length) {
      // One more try, with exactly what is missing. The better of the two is used.
      const second = await read(`${planPrompt(wanted)}\n\nYour last plan was:\n${JSON.stringify(plan)}\n\nIt isn't ready, because:\n${problems.map((p) => `- ${p}`).join("\n")}\nSend the whole plan again with these fixed, and keep what was good.`);
      const left = planProblems(second, wanted);
      if (left.length <= problems.length) {
        plan = second;
        problems = left;
      }
    }
    plan.slides = plan.slides.slice(0, 16);
    Object.assign(row, { plan: { ...plan, problems }, title: plan.title.slice(0, 160), group: plan.group.slice(0, 60), level: plan.level, minutes: plan.minutes, slides: plan.slides.map(() => null), status: "making" });
    row.log.push(["", `I’m making ${plan.slides.length} slides. Each one appears as soon as it’s ready.`]);
    if (plan.assumed) row.log.push(["", plan.assumed.slice(0, 400)]);
    await save();
  }

  async function makeSlides({ row, ask: request, save }) {
    const context = lessonContext(row.request, row.plan);
    const missing = row.slides.map((s, i) => (s ? 0 : i + 1)).filter(Boolean);
    const jobs = [];
    while (missing.length) jobs.push(missing.splice(0, MODELS[row.model].slidesPerRequest));
    let failure = null;
    const worker = async () => {
      for (let numbers; !failure && (numbers = jobs.shift()); ) {
        const take = (text) => {
          for (const { n, slide, isNew } of readSlides(text)) {
            if (isNew || !numbers.includes(n) || row.slides[n - 1]) continue;
            row.slides[n - 1] = withKey(slide);
            save();
          }
        };
        try {
          take(await request({ system: SLIDE_SYSTEM, context, prompt: slidesPrompt(numbers), effort: "medium", onText: take }));
        } catch (err) {
          failure = err;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    if (failure) throw failure;
    if (row.slides.some((s) => !s)) throw new LessonMakerError("CUT", "Some slides didn’t arrive. Press Finish it to make them.");
    row.log.push(["", "Your lesson is ready. Tell me what to change, in your own words."]);
  }

  const remember = (row) => { row.history = [...row.history, row.slides].slice(-UNDO_STEPS); };
  function idle(row) {
    if (live.has(row.id) || (WORKING.includes(row.status) && !isStale(row))) throw new LessonMakerError("WORKING", "This lesson is still being worked on.", 409);
    return row;
  }
  const store = async (row) => full(await prisma.lessonDraft.update({ where: { id: row.id }, data: { slides: row.slides, history: row.history, log: row.log, status: row.status } }));

  return {
    full,
    running: (id) => live.get(id)?.done,
    async overview() {
      const [rows, spentUsd] = await Promise.all([
        prisma.lessonDraft.findMany({ where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 60 }),
        spentThisMonth(),
      ]);
      const models = offered();
      return { ready: models.length > 0, models: models.map((id) => ({ id, name: MODELS[id].name, free: Boolean(MODELS[id].free) })), defaultModel: models[0] || null, spentUsd, limitUsd: monthlyLimit(), lessons: rows.map((r) => summary(live.get(r.id)?.row || r)) };
    },
    get: async (id) => full(await find(id)),
    async create({ request, level, minutes, model: chosen }, userId) {
      const model = chosen || offered()[0];
      await mayStart(model);
      const row = await prisma.lessonDraft.create({ data: { createdById: userId, request, level: level || null, minutes: minutes || null, model, status: "planning", slides: [], log: [], history: [] } });
      return start(row, "planning", async (job) => { await makePlan(job); await makeSlides(job); });
    },
    async finish(id) {
      const row = idle(await find(id));
      await mayStart(row.model);
      return start(row, row.plan ? "making" : "planning", async (job) => { if (!row.plan) await makePlan(job); await makeSlides(job); });
    },
    async change(id, { at, ask: words }) {
      const row = idle(await find(id));
      if (!row.slides.length || !row.slides.every(Boolean)) throw new LessonMakerError("UNFINISHED", "Finish the lesson first.", 409);
      await mayStart(row.model);
      const talk = row.log.slice(-6);
      row.log.push(["me", words]);
      return start(row, "changing", async ({ ask: request }) => {
        let text;
        try {
          text = await request({ system: SLIDE_SYSTEM, context: lessonContext(row.request, row.plan), prompt: changePrompt(row, Math.min(at, row.slides.length - 1), words, talk), effort: "medium" });
        } catch (err) {
          row.log.push(["", explain(err).message]);
          throw err;
        }
        const result = applyChange(row.slides, readSlides(text).map((x) => ({ ...x, slide: withKey(x.slide) })), readRemovals(text));
        if (result) {
          remember(row);
          row.slides = result.slides;
        }
        row.log.push(["", readReply(text) || (result ? "Done." : "I didn’t change anything.")]);
      });
    },
    /** The page measured the slides and some don't fit. Each slide is repaired once, several in one request. */
    async repair(id, { slides }) {
      const row = idle(await find(id));
      const broken = slides
        .map(({ key, problems }) => ({ n: row.slides.findIndex((s) => s?.key === key) + 1, problems }))
        .filter(({ n }) => n > 0 && !row.slides[n - 1].repaired)
        .slice(0, REPAIRS_AT_ONCE)
        .map((x) => ({ ...x, slide: row.slides[x.n - 1] }));
      if (!broken.length) return full(row);
      await mayStart(row.model);
      return start(row, "changing", async ({ ask: request }) => {
        for (const { n } of broken) row.slides[n - 1] = { ...row.slides[n - 1], repaired: true };
        const text = await request({ system: SLIDE_SYSTEM, context: lessonContext(row.request, row.plan), prompt: repairPrompt(broken), effort: "low" });
        for (const { n, slide, isNew } of readSlides(text)) {
          if (!isNew && broken.some((b) => b.n === n)) row.slides[n - 1] = { ...withKey(slide), repaired: true };
        }
      });
    },
    async removeSlide(id, key) {
      const row = idle(await find(id));
      const slides = row.slides.filter((s) => s?.key !== key);
      if (slides.length === row.slides.length || slides.length < 2) throw new LessonMakerError("SLIDE", "This slide can’t be removed.", 409);
      remember(row);
      row.slides = slides;
      row.log.push(["", "Slide removed. Undo brings it back."]);
      return store(row);
    },
    async undo(id) {
      const row = idle(await find(id));
      if (!row.history.length) return full(row);
      row.slides = row.history.at(-1);
      row.history = row.history.slice(0, -1);
      row.log.push(["", "Done. It’s back to how it was."]);
      return store(row);
    },
    async stop(id) {
      live.get(id)?.ctl.abort();
      await live.get(id)?.done;
      return full(await find(id));
    },
    async remove(id) {
      live.get(id)?.ctl.abort();
      await live.get(id)?.done;
      // Kept in the database without its content, so this month's cost stays right.
      const { count } = await prisma.lessonDraft.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), request: "", title: "Deleted lesson", plan: Prisma.DbNull, slides: [], history: [], log: [] } });
      if (!count) throw notFound();
    },
  };
}
