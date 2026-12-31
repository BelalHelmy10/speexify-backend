// Lesson maker (/admin/lesson-maker): a coach's request in, a lesson of
// practice slides out. Making one takes minutes, so it runs in the background
// and every finished slide is saved at once; the page asks for news.
import { Prisma } from "@prisma/client";
import { logger } from "../../lib/logger.js";
import { askClaude, explain } from "./claude.js";
import { askGemini } from "./gemini.js";
import { CHECK_SYSTEM, HOMEWORK_CHECK_SCHEMA, LESSON_CHECK_SCHEMA, correct, correctTask, homeworkCheckPrompt, lessonCheckPrompt, useHomeworkCheck, useLessonCheck } from "./check.js";
import { EXAM_SYSTEM, PART_SCHEMA, SOLVE_SCHEMA, SOLVE_SYSTEM, examMinutes, examName, examWanted, numbersOf, partPrompt, readPart, solvePrompt } from "./exam/format.js";
import { markExam } from "./exam/marking.js";
import { createHistory, isAlike } from "./had.js";
import { HOMEWORK_ID, HOMEWORK_SCHEMA, HOMEWORK_SYSTEM, SETS, examReady, homeworkPrompt, homeworkTemplate, readHomework, setMinutes } from "./homework.js";
import { isDrawable, lookProblems, mendPrompt, newKey, readLook } from "./look.js";
import { LessonMakerError, MODELS, isReady, standIns } from "./models.js";
import { addPhotos, otherPhoto } from "./photos.js";
import { PLAN_SCHEMA, PLAN_SYSTEM, changePrompt, lessonContext, planPrompt, repairPrompt, slideSystem, slidesPrompt } from "./prompts.js";
import { applyChange, planProblems, practiceNumbers, readRemovals, readReply, readSlides } from "./rules.js";

const HEARTBEAT_MS = 20_000;
const STALE_MS = 90_000; // no heartbeat for this long: the server restarted
const MAX_LESSONS_AT_ONCE = 2;
const UNDO_STEPS = 5;
const EXAM_STALE_MS = 25 * 60_000; // several parts with voices take a while
const HOMEWORK_STALE_MS = 6 * 60_000; // longer than this: the server restarted
const USED_UP_MS = 60 * 60_000; // then the model is tried again
const WORKING = ["planning", "making", "changing"];
const REPAIRS_AT_ONCE = 4;

const withKey = (slide) => ({ ...slide, key: newKey() });
const DAY_MS = 24 * 60 * 60_000;
const newestFirst = { createdAt: "desc" };
const notFound = () => new LessonMakerError("NOT_FOUND", "This lesson isn’t here anymore.", 404);

function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
export function monthlyLimit() {
  const value = Number(process.env.LESSON_MAKER_MONTHLY_USD);
  return Number.isFinite(value) && value > 0 ? value : 30;
}

/**
 * How many lessons a teacher may start in 24 hours. No limit since January 1,
 * 2027 (Belal's choice), unless LESSON_MAKER_TEACHER_DAILY sets one. Everyone
 * shares one free AI allowance, so Google's own daily limit still applies.
 */
export function teacherDailyLimit() {
  const value = Number(process.env.LESSON_MAKER_TEACHER_DAILY);
  return Number.isInteger(value) && value > 0 ? value : Infinity;
}

const askModel = (options) => (MODELS[options.model].company === "google" ? askGemini : askClaude)(options);

const noNews = { finished() {}, waiting() {}, decided() {} };

/**
 * Every call says who is asking: { id, admin }. Teachers work on their own
 * lessons and can open, present and copy the ones shared with all teachers.
 * `tell` sends the notices: finished, waiting for an admin, and decided.
 */
export function createLessonMaker({ prisma, ask = askModel, ready = isReady, tell = noNews, autoHomework = true, history = createHistory(prisma), record = null, keepPhoto = null }) {
  const live = new Map(); // lesson id → the lesson being worked on
  const usedUp = new Map(); // free model → when it reported its daily limit
  const isUsedUp = (model) => Date.now() - (usedUp.get(model) || 0) < USED_UP_MS;

  const isStale = (row) => WORKING.includes(row.status) && !live.has(row.id) && Date.now() - +row.updatedAt > STALE_MS;
  const statusOf = (row) => (isStale(row) ? "unfinished" : row.status);

  // In the new look the page prints where it is: the lesson, "3 of 11" and the stage.
  const place = (row, i) => ({ n: i + 1, total: row.slides.length, title: row.title, level: row.level, minutes: row.plan?.minutes || row.minutes, stages: row.plan?.stages || [] });
  const publicSlide = (slide, i, row) => slide && { ...(slide.look ? { look: true, sub: slide.sub || "", stage: slide.stage || 1, at: place(row, i), photos: Object.fromEntries(Object.entries(slide.photos || {}).filter(([, p]) => p).map(([q, p]) => [q, { src: `/api/lesson-maker/${row.id}/photo/${p.id}`, by: p.by, page: p.page, more: Boolean(p.others?.length) }])) } : {}), key: slide.key, title: slide.title, logo: slide.logo, tone: slide.tone, note: slide.note, html: slide.html, repaired: Boolean(slide.repaired) };
  const isMine = (row, who) => row.createdById === who.id;
  const mayChange = (row, who) => who.admin || isMine(row, who);
  const maySee = (row, who) => mayChange(row, who) || (row.sharing === "shared" && row.status === "ready");
  const news = (what, ...args) => Promise.resolve()
    .then(() => tell[what](...args))
    .catch((err) => logger.error({ err, what }, "lesson maker notice failed"));

  function summary(row, who) {
    return {
      mine: isMine(row, who), canChange: mayChange(row, who), by: row.createdBy?.name || null,
      inResources: row.inResources, sharing: row.sharing, taughtAt: row.taughtAt,
      id: row.id, title: row.title, level: row.level, group: row.group, status: statusOf(row), model: MODELS[row.model]?.name || row.model, free: Boolean(MODELS[row.model]?.free),
      costUsd: Number(row.costUsd), createdAt: row.createdAt, slideCount: row.slides.length, cover: publicSlide(row.slides.find(Boolean), 0, row) || null,
    };
  }
  /** What the second reader found, for the slides the lesson has now. */
  function checkView(row) {
    const { check } = row;
    if (!check) return { state: "none", fixed: [], open: [], asked: [] };
    const here = (item) => !item.key || row.slides.some((s) => s?.key === item.key);
    const place = (item) => ({ ...item, slide: item.key ? row.slides.findIndex((s) => s?.key === item.key) + 1 : null });
    return { state: check.state, fixed: check.fixed.filter(here).map(place), open: check.open.filter(here).map(place), asked: check.asked || [] };
  }
  function full(row, who) {
    const plan = row.plan;
    const own = mayChange(row, who);
    return {
      // What a teacher wrote about their learner stays with them and the admins.
      ...summary(row, who), request: own ? row.request : "", minutes: row.minutes, error: isStale(row) ? "The server restarted before this was finished." : row.error,
      exam: examView(row, who), about: plan?.about || "", targets: plan?.targets || [], numbers: practiceNumbers(plan),
      slides: row.slides.map((s, i) => publicSlide(s, i, row)),
      plan: (plan?.slides || []).map(({ title, task }) => ({ title, task })),
      check: own ? checkView(row) : null, learner: own && row.learner ? { id: row.learnerId, name: row.learner.name || "Learner" } : null,
      log: own ? row.log : [], canUndo: own && row.history.length > 0,
    };
  }

  const WITH_OWNER = { createdBy: { select: { name: true } }, learner: { select: { name: true } } };
  async function find(id, who) {
    const row = live.get(id)?.row || (await prisma.lessonDraft.findFirst({ where: { id, deletedAt: null }, include: WITH_OWNER }));
    if (!row || !maySee(row, who)) throw notFound();
    return row;
  }
  async function findToChange(id, who) {
    const row = await find(id, who);
    if (!mayChange(row, who)) throw new LessonMakerError("NOT_YOURS", "Only the teacher who made this lesson can change it. Make a copy to change it.", 403);
    return row;
  }
  // A lesson shared with everyone was checked by an admin as it was. When its
  // teacher changes it, an admin looks again before others see it.
  function changedBy(row, who) {
    if (row.sharing !== "shared" || who.admin) return;
    row.sharing = "waiting";
    row.log.push(["", "Because you changed it, an admin checks it again before other teachers see it."]);
    news("waiting", row);
  }
  const startedToday = (who) => prisma.lessonDraft.count({ where: { createdById: who.id, copyOfId: null, createdAt: { gte: new Date(Date.now() - DAY_MS) } } });

  /** When a teacher who reached the limit can make the next lesson: a day after the lesson that has to drop out of the count. */
  async function nextLessonAt(who) {
    if (teacherDailyLimit() === Infinity) return null;
    const rows = await prisma.lessonDraft.findMany({ where: { createdById: who.id, copyOfId: null, createdAt: { gte: new Date(Date.now() - DAY_MS) } }, orderBy: newestFirst, take: teacherDailyLimit(), select: { createdAt: true } });
    return rows.length < teacherDailyLimit() ? null : new Date(+rows.at(-1).createdAt + DAY_MS);
  }

  async function spentThisMonth() {
    const { _sum } = await prisma.lessonDraft.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: monthStart() } } });
    return Number(_sum.costUsd || 0);
  }
  // Teachers use the free models only.
  const offered = (who) => Object.keys(MODELS).filter((id) => ready(id) && (who.admin || MODELS[id].free));
  async function mayStart(model) {
    if (!ready(model)) throw new LessonMakerError("NO_KEY", `The key for ${MODELS[model]?.name || "this model"} isn’t set up yet.`, 503);
    if (live.size >= MAX_LESSONS_AT_ONCE) throw new LessonMakerError("BUSY", "Two lessons are being made already. Please wait for one to finish.", 429);
    if (MODELS[model].free) return;
    const limit = monthlyLimit();
    if ((await spentThisMonth()) >= limit) throw new LessonMakerError("LIMIT", `This month’s limit of $${limit} has been reached.`, 429);
  }

  /** Asks `at.model`, and moves on to another free model when its daily limit is used up. */
  async function askAny(at, options, moved) {
    for (;;) {
      const { model } = at;
      try {
        return await ask({ model, ...options });
      } catch (err) {
        if (err?.code !== "DAILY") throw err;
        usedUp.set(model, Date.now());
        // Two requests can run at once; the other one may have moved on already.
        const next = at.model !== model ? at.model : standIns(model).find((id) => ready(id) && !isUsedUp(id));
        if (!next) throw err;
        if (at.model === model) moved?.(model, next);
        at.model = next;
      }
    }
  }

  // ─── Homework: written after the lesson, one at a time, and kept beside it. ───
  const writing = new Map(); // lesson id → the homework being written
  let line = Promise.resolve();
  const HOMEWORK_FIELDS = { id: true, title: true, level: true, request: true, plan: true, slides: true, model: true, status: true, sharing: true, createdById: true, homework: true, homeworkAt: true, homeworkError: true, homeworkCheck: true, exam: true, examAt: true, examError: true };

  async function findHomework(id, who) {
    const row = await prisma.lessonDraft.findFirst({ where: { id, deletedAt: null }, select: HOMEWORK_FIELDS });
    if (!row || !maySee(row, who)) throw notFound();
    return row;
  }
  function homeworkView(row, who) {
    const busy = writing.has(row.id) || (row.homeworkAt && Date.now() - +row.homeworkAt < HOMEWORK_STALE_MS);
    return {
      lesson: { id: row.id, title: row.title, level: row.level }, canRemake: mayChange(row, who),
      exam: row.exam && row.exam.skill !== "speaking" ? examView(row, who) : null,
      state: busy ? "making" : row.homework ? "ready" : row.homeworkError ? "failed" : "none", error: row.homeworkError || null,
      sets: (row.homework || []).map((tasks, i) => ({ id: `lesson-${row.id}-${i + 1}`, name: SETS[i].name, minutes: setMinutes(tasks), tasks })),
      check: mayChange(row, who) ? { state: row.homeworkCheck?.state || "none", fixed: row.homeworkCheck?.fixed || [], open: row.homeworkCheck?.open || [] } : null,
    };
  }
  // The second reader is another model than the writer when there is one: it
  // notices other mistakes, and it has its own free limit.
  const readerOf = (model) => ({ model: standIns(model).find((id) => ready(id) && !isUsedUp(id)) || (ready(model) ? model : offered({ admin: false })[0]) });
  async function askReader(model, options) {
    const at = readerOf(model);
    if (!at.model) throw new LessonMakerError("NO_KEY", "The AI isn’t set up yet.", 503);
    try {
      return JSON.parse(await askAny(at, { system: CHECK_SYSTEM, effort: "high", ...options }));
    } catch (err) {
      if (err instanceof SyntaxError) throw new LessonMakerError("CUT", "The check came back incomplete.");
      throw err;
    }
  }
  /** A check that can't be done never stops the homework: the page says it wasn't checked. */
  async function checkHomework(row, sets, onCost) {
    try {
      const raw = await askReader(row.model, { prompt: homeworkCheckPrompt(row, sets), schema: HOMEWORK_CHECK_SCHEMA, onCost });
      const used = useHomeworkCheck(row, sets, raw, SETS.map((s) => s.least));
      return { sets: used.sets, check: { state: "done", ...used.check } };
    } catch (err) {
      logger.warn({ err, lessonId: row.id }, "lesson homework wasn't checked");
      return { sets, check: { state: "failed", fixed: [], open: [] } };
    }
  }
  // ─── The real test exercise of an IELTS lesson. For admins first. ───
  const testing = new Map(); // lesson id → the exercise being made
  const voicesUsedUp = new Map();
  const mayExam = (who) => who.admin;
  const EXAM_FIELDS = { id: true, title: true, level: true, request: true, plan: true, model: true, status: true, sharing: true, createdById: true, exam: true, examAt: true, examError: true };
  async function findExam(id, who) {
    const row = await prisma.lessonDraft.findFirst({ where: { id, deletedAt: null }, select: EXAM_FIELDS });
    if (!row || !maySee(row, who)) throw notFound();
    return row;
  }
  function examView(row, who) {
    const wanted = mayExam(who) || row.exam ? examWanted(row.plan, row.request) : null;
    if (!wanted) return null;
    const busy = testing.has(row.id) || (row.examAt && Date.now() - +row.examAt < EXAM_STALE_MS);
    const exam = row.exam || { ...wanted, parts: [] };
    const ready = examReady(row.exam);
    return {
      id: `lesson-${row.id}-4`, name: examName(exam), skill: exam.skill, canRemake: mayExam(who) && mayChange(row, who),
      state: busy ? "making" : ready ? "ready" : row.examError ? "failed" : row.exam ? "part" : "none", error: row.examError || null,
      done: exam.parts.length, recorded: exam.parts.filter((p) => p.sound).length, total: exam.numbers.length, minutes: ready ? examMinutes(exam) : null,
      doubts: exam.parts.flatMap((p) => (p.doubts || [])),
    };
  }

  /** Writes one part, has another AI take it, and mends what the two don't agree on. */
  async function makePart(row, exam, n, onCost) {
    const at = { model: ready(row.model) ? row.model : offered({ admin: false })[0] };
    if (!at.model) throw new LessonMakerError("NO_KEY", "The AI isn’t set up yet.", 503);
    const wanted = { skill: exam.skill, module: exam.module, n, request: row.request, level: row.level, others: exam.parts.map((p) => p.topic).filter(Boolean) };
    const write = async (problems, last) => {
      const text = await askAny(at, { system: EXAM_SYSTEM, prompt: partPrompt(wanted, problems, last), schema: PART_SCHEMA[exam.skill], effort: "high", onCost });
      let raw = null;
      try { raw = JSON.parse(text); } catch { /* counted as an empty answer */ }
      return { raw, ...readPart(raw, wanted) };
    };
    let made = await write();
    for (let tries = 0; made.problems.length && tries < 2; tries += 1) {
      const next = await write(made.problems, made.raw);
      if (next.problems.length <= made.problems.length) made = next;
    }
    if (made.problems.length) {
      logger.warn({ lessonId: row.id, skill: exam.skill, part: n, problems: made.problems }, "test part isn't right");
      throw new LessonMakerError("CUT", "A part of the test didn’t come out exactly right, so it wasn’t kept. Please try again.");
    }
    if (!["listening", "reading"].includes(exam.skill)) return made.part;
    const doubtsOf = async (part) => {
      const raw = await askReader(row.model, { system: SOLVE_SYSTEM, prompt: solvePrompt(part, exam.skill), schema: SOLVE_SCHEMA, onCost });
      const given = Object.fromEntries((raw.answers || []).map((a) => [`q${a.n}`, String(a.answer ?? "")]));
      const marks = markExam({ parts: [part] }, given);
      const unclear = new Map((raw.unclear || []).map((u) => [Number(u.n), String(u.why || "").slice(0, 300)]));
      return numbersOf(part).filter((q) => !marks[`q${q}`] || unclear.has(q)).map((q) => ({ n: q, given: (given[`q${q}`] || "").slice(0, 80), key: part.answers.find((a) => a.n === q)?.accept[0], why: unclear.get(q) || "" }));
    };
    try {
      let doubts = await doubtsOf(made.part);
      if (doubts.length) {
        const next = await write(doubts.map((d) => `Question ${d.n}: a careful reader answered "${d.given || "nothing"}" and your answer is "${d.key}".${d.why ? ` They say: ${d.why}` : ""} Make sure exactly one answer is right and can be proved.`), made.raw);
        if (!next.problems.length) {
          const left = await doubtsOf(next.part);
          if (left.length <= doubts.length) { made = next; doubts = left; }
        }
      }
      return { ...made.part, doubts };
    } catch (err) {
      logger.warn({ err, lessonId: row.id }, "nobody could take the test part");
      return { ...made.part, doubts: [{ n: null, why: "Nobody else has tried these questions yet." }] };
    }
  }

  /** Goes on where it stopped: writes the missing parts, then records the ones without sound. */
  function writeExam(id, { again = false } = {}) {
    if (testing.has(id)) return testing.get(id);
    const work = async () => {
      let costUsd = 0;
      const onCost = (usd) => { costUsd += usd; };
      const keep = (data) => prisma.lessonDraft.update({ where: { id }, data });
      try {
        const row = await prisma.lessonDraft.findFirst({ where: { id, deletedAt: null }, select: EXAM_FIELDS });
        const wanted = row && examWanted(row.plan, row.request);
        if (!wanted) return;
        const exam = row.exam && !again ? row.exam : { ...wanted, parts: [] };
        for (const n of exam.skill === "speaking" ? [0] : exam.numbers) {
          if (exam.skill === "speaking" ? exam.speaking : exam.parts.some((p) => p.n === n)) continue;
          const part = await makePart(row, exam, n, onCost);
          if (exam.skill === "speaking") Object.assign(exam, { speaking: part, parts: exam.numbers.map((x) => ({ n: x })) });
          else exam.parts = [...exam.parts, part].sort((a, b) => a.n - b.n);
          await keep({ exam, examAt: new Date() });
        }
        if (exam.skill === "listening") {
          for (const part of exam.parts) {
            if (part.sound) continue;
            part.sound = await record(id, part, { usedUp: voicesUsedUp });
            await keep({ exam, examAt: new Date() });
          }
        }
        await keep({ exam, examAt: null, examError: null, costUsd: { increment: costUsd } });
      } catch (err) {
        const known = explain(err);
        logger.error({ err, lessonId: id, code: known.code }, "lesson test failed");
        await keep({ examAt: null, examError: known.message, costUsd: { increment: costUsd } }).catch(() => {});
      } finally {
        testing.delete(id);
      }
    };
    line = line.then(work);
    testing.set(id, line);
    return line;
  }

  function writeHomework(id, { checkOnly = false } = {}) {
    if (writing.has(id)) return writing.get(id);
    const work = async () => {
      let costUsd = 0;
      try {
        const row = await prisma.lessonDraft.findFirst({ where: { id, deletedAt: null }, select: HOMEWORK_FIELDS });
        if (!row || !row.slides.length || !row.slides.every(Boolean)) return;
        const at = { model: ready(row.model) ? row.model : offered({ admin: false })[0] };
        if (!at.model) throw new LessonMakerError("NO_KEY", "The AI isn’t set up yet.", 503);
        const write = async (missing) => {
          const text = await askAny(at, { system: HOMEWORK_SYSTEM, prompt: homeworkPrompt(row, missing), schema: HOMEWORK_SCHEMA, effort: "medium", onCost: (usd) => { costUsd += usd; } });
          let raw = null;
          try { raw = JSON.parse(text); } catch { /* counted as an empty answer */ }
          return readHomework(raw, row);
        };
        let made = checkOnly && row.homework ? { sets: row.homework, problems: [] } : await write();
        if (made.problems.length) {
          const second = await write(made.problems);
          if (second.problems.length <= made.problems.length) made = second;
        }
        if (made.sets.some((tasks) => tasks.length < 4)) throw new LessonMakerError("CUT", "The homework came back incomplete. Please try again.");
        made = { ...made, ...(await checkHomework(row, made.sets, (usd) => { costUsd += usd; })) };
        await prisma.lessonDraft.update({ where: { id }, data: { homework: made.sets, homeworkCheck: made.check, homeworkAt: null, homeworkError: null, costUsd: { increment: costUsd } } });
      } catch (err) {
        const known = explain(err);
        logger.error({ err, lessonId: id, code: known.code }, "lesson homework failed");
        await prisma.lessonDraft.update({ where: { id }, data: { homeworkAt: null, homeworkError: known.message, costUsd: { increment: costUsd } } }).catch(() => {});
      } finally {
        writing.delete(id);
      }
    };
    line = line.then(work);
    writing.set(id, line);
    return line;
  }

  /** Runs work on one lesson in the background, saving as it goes. One job at a time for each lesson. */
  function start(row, who, status, work) {
    if (live.has(row.id)) throw new LessonMakerError("WORKING", "This lesson is still being worked on.", 409);
    const ctl = new AbortController();
    row.status = status;
    row.error = null;
    let queue = Promise.resolve();
    const save = () => {
      const { status, model, title, group, level, minutes, plan, slides, log, history, error, costUsd, sharing, check } = row;
      const data = { sharing, status, model, title, group, level, minutes, slides, log, history, error, costUsd: Number(costUsd), ...(plan ? { plan } : {}), ...(check ? { check } : {}), updatedAt: new Date() };
      queue = queue.then(() => prisma.lessonDraft.update({ where: { id: row.id }, data })).catch((err) => logger.error({ err, lessonId: row.id }, "lesson maker save failed"));
      return queue;
    };
    const job = {
      row, ctl, save, signal: ctl.signal,
      ask: (options) => askAny(row, { signal: ctl.signal, onCost: (usd) => { row.costUsd = Number(row.costUsd) + usd; }, ...options }, (from, to) => {
        row.log.push(["", `Today’s free limit for ${MODELS[from].name} is used up, so ${MODELS[to].name} is going on.`]);
      }),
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
        if (row.status === "ready" && status !== "changing") {
          news("finished", row);
          if (autoHomework && mayExam(who) && examWanted(row.plan, row.request)) writeExam(row.id);
          if (autoHomework) writeHomework(row.id);
        }
      }
    })();
    return full(row, who);
  }

  const hadBy = async (row) => (row.learnerId ? history.lessons(row.learnerId, { except: row.id }).catch((err) => { logger.warn({ err, lessonId: row.id }, "learner history unavailable"); return []; }) : []);

  async function makePlan({ row, ask: request, save }) {
    const wanted = { request: row.request, level: row.level, minutes: row.minutes, had: await hadBy(row) };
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
    Object.assign(row, { plan: { ...plan, look: true, problems }, title: plan.title.slice(0, 160), group: plan.group.slice(0, 60), level: plan.level, minutes: plan.minutes, slides: plan.slides.map(() => null), status: "making" });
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
    const total = row.slides.length;
    const worker = async () => {
      for (let numbers; !failure && (numbers = jobs.shift()); ) {
        const { look } = row.plan;
        const broken = new Map(); // number → a slide that breaks a rule of the look
        const put = (n, slide) => { row.slides[n - 1] = withKey(look ? { ...slide, stage: row.plan.slides[n - 1].stage } : slide); save(); };
        const take = (text) => {
          for (const { n, slide, isNew } of look ? readLook(text) : readSlides(text)) {
            if (isNew || !numbers.includes(n) || row.slides[n - 1]) continue;
            const problems = look ? lookProblems(slide, { n, total }) : [];
            if (!problems.length) put(n, slide);
            else if (!broken.has(n) || problems.length <= broken.get(n).problems.length) broken.set(n, { n, slide, problems });
          }
        };
        try {
          take(await request({ system: slideSystem(row.plan), context, prompt: slidesPrompt(numbers), effort: "medium", onText: take }));
          // The slides that break a rule are sent back once, together.
          const left = () => [...broken.values()].filter(({ n }) => !row.slides[n - 1]);
          if (left().length) take(await request({ system: slideSystem(row.plan), context, prompt: mendPrompt(left()), effort: "low", onText: take }));
          for (const { n, slide, problems } of left()) {
            logger.warn({ lessonId: row.id, slide: n, problems }, "slide keeps a small problem with the look");
            if (isDrawable(slide)) put(n, slide);
          }
        } catch (err) {
          failure = err;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    if (failure) throw failure;
    if (row.slides.some((s) => !s)) throw new LessonMakerError("CUT", "Some slides didn’t arrive. Press Finish it to make them.");
  }

  /** Reads the finished lesson again. `keys` are the slides that changed. Never stops the lesson. */
  async function readAgain({ row, save, signal }, keys = null) {
    // Something the coach asked for was missing: look at the whole lesson again.
    const some = keys && row.check?.state === "done" && !row.check.open.some((i) => i.kind === "asked" || i.kind === "repeat") ? keys : null;
    if (keys && !keys.length) return 0;
    row.log.push(["", some ? "Checking what changed." : "Checking the English, the facts, the level and what you asked for."]);
    const line = row.log.length - 1;
    save();
    try {
      const had = some ? [] : await hadBy(row);
      const raw = await askReader(row.model, { prompt: lessonCheckPrompt(row, { keys: some, had }), schema: LESSON_CHECK_SCHEMA, signal, onCost: (usd) => { row.costUsd = Number(row.costUsd) + usd; } });
      const found = useLessonCheck(row, raw, { keys: some, had });
      const known = new Set(found.open.map((i) => i.text));
      const alike = had.filter((h) => !known.has(h.title) && isAlike({ id: row.id, copyOfId: row.copyOfId, title: row.title, targets: row.plan?.targets }, h)).slice(0, 3)
        .map((h) => ({ id: newKey(), kind: "repeat", text: h.title, date: h.date, why: "It has mostly the same phrases." }));
      // "It's fine" stays said, also when the lesson is read again.
      const fine = row.check?.fine || [];
      const open = [...alike, ...found.open].filter((i) => !fine.includes(`${i.kind}:${i.text}`));
      const before = { fixed: [], open: [], asked: [], ...row.check };
      row.check = { state: "done", fine, asked: some ? before.asked : found.asked, fixed: [...before.fixed, ...found.fixed].slice(-80), open: [...(some ? before.open : []), ...open].slice(-60) };
      row.log.splice(line, 1);
      return found.fixed.length;
    } catch (err) {
      logger.warn({ err, lessonId: row.id }, "lesson wasn't checked");
      row.check = { fixed: [], open: [], asked: [], fine: [], ...row.check, state: "failed" };
      row.log[line] = ["", "The check didn’t work this time. Press Check it now to try again."];
      return 0;
    }
  }
  /** Real photos for the slides that ask for one. The coach sees the lesson only when they are in. */
  async function findPhotos({ row, save, signal }) {
    const look = (options) => askReader(row.model, { ...options, effort: "medium", signal, onCost: (usd) => { row.costUsd = Number(row.costUsd) + usd; } });
    row.slides = await addPhotos(row.slides, look, (jpeg) => keepPhoto(row.id, jpeg), { signal });
    save();
  }
  const isWhole = (row) => row.slides.length > 0 && row.slides.every(Boolean);
  async function makeAll(job) {
    if (!job.row.plan) await makePlan(job);
    await makeSlides(job);
    const [fixed] = [await readAgain(job), await findPhotos(job)];
    job.row.log.push(["", `Your lesson is ready.${fixed ? ` I corrected ${fixed} small ${fixed === 1 ? "mistake" : "mistakes"} when I read it again.` : ""} Tell me what to change, in your own words.`]);
  }

  /** Changed slides keep their stage and follow the look. One that can't be drawn is left as it was. */
  async function inLook({ row, ask: request }, found) {
    const stageAt = (n) => row.slides[Math.min(n, row.slides.length) - 1]?.stage || 1;
    const check = (x) => lookProblems(x.slide, x.isNew ? {} : { n: x.n === 1 ? 1 : 0 });
    const bad = found.map((x) => ({ ...x, problems: check(x) })).filter((x) => x.problems.length && !x.isNew);
    if (bad.length) {
      const again = readLook(await request({ system: slideSystem(row.plan), context: lessonContext(row.request, row.plan), prompt: mendPrompt(bad), effort: "low" }));
      for (const x of again) {
        const old = found.find((y) => !x.isNew && !y.isNew && y.n === x.n);
        if (old && check(x).length <= check(old).length) old.slide = x.slide;
      }
    }
    // A photo that is still asked for stays.
    const photosAt = (x) => (x.isNew ? undefined : row.slides[x.n - 1]?.photos);
    return found.filter((x) => isDrawable(x.slide)).map((x) => ({ ...x, slide: { ...x.slide, stage: stageAt(x.n), ...(photosAt(x) ? { photos: photosAt(x) } : {}) } }));
  }

  const remember = (row) => { row.history = [...row.history, row.slides].slice(-UNDO_STEPS); };
  function idle(row) {
    if (live.has(row.id) || (WORKING.includes(row.status) && !isStale(row))) throw new LessonMakerError("WORKING", "This lesson is still being worked on.", 409);
    return row;
  }
  const update = async (row, data, who) => full(await prisma.lessonDraft.update({ where: { id: row.id }, data, include: WITH_OWNER }), who);
  const store = (row, who) => update(row, { slides: row.slides, history: row.history, log: row.log, status: row.status, sharing: row.sharing }, who);

  return {
    running: (id) => live.get(id)?.done,
    async overview(who) {
      const where = { deletedAt: null, ...(who.admin ? {} : { createdById: who.id }) };
      const [rows, spentUsd, today] = await Promise.all([
        prisma.lessonDraft.findMany({ where, orderBy: newestFirst, take: 60, include: WITH_OWNER }),
        who.admin ? spentThisMonth() : 0,
        who.admin || teacherDailyLimit() === Infinity ? 0 : startedToday(who),
      ]);
      const models = offered(who);
      return {
        admin: who.admin, ready: models.length > 0, defaultModel: models[0] || null,
        models: models.map((id) => ({ id, name: MODELS[id].name, free: Boolean(MODELS[id].free) })),
        ...(who.admin ? { spentUsd, limitUsd: monthlyLimit() } : teacherDailyLimit() === Infinity ? {} : { leftToday: Math.max(0, teacherDailyLimit() - today), dailyLimit: teacherDailyLimit(), nextAt: today >= teacherDailyLimit() ? await nextLessonAt(who) : null }),
        lessons: rows.map((r) => summary(live.get(r.id)?.row || r, who)),
      };
    },
    /** The lessons in Resources, under Made by coaches: every finished lesson of one's own, and the shared ones. */
    async library(who) {
      const rows = await prisma.lessonDraft.findMany({
        where: { deletedAt: null, status: "ready", OR: [{ sharing: "shared" }, { createdById: who.id }] },
        orderBy: newestFirst, take: 300,
        select: { id: true, title: true, group: true, level: true, sharing: true, createdById: true, plan: true, slides: true, request: true, status: true, exam: true, examAt: true, examError: true },
      });
      return rows.map((row) => ({ id: row.id, title: row.title, group: row.group, level: row.level, sharing: row.sharing, mine: isMine(row, who), about: row.plan?.about || "", slideCount: row.slides.length, exam: examView(row, who)?.name || null }));
    },
    get: async (id, who) => full(await find(id, who), who),
    async create({ request, level, minutes, model: chosen, learnerId = null }, who) {
      const model = who.admin && chosen ? chosen : offered(who)[0];
      if (!model) throw new LessonMakerError("NO_KEY", "The lesson maker isn’t ready yet. Please tell an admin.", 503);
      if (!who.admin && teacherDailyLimit() !== Infinity && (await startedToday(who)) >= teacherDailyLimit()) throw new LessonMakerError("DAILY_LIMIT", `You can make ${teacherDailyLimit()} new lessons a day. You can still change and teach the ones you have.`, 429);
      if (learnerId && !(await history.learners(who)).some((l) => l.id === learnerId)) throw new LessonMakerError("LEARNER", "Choose one of your own learners.", 400);
      await mayStart(model);
      const row = await prisma.lessonDraft.create({ data: { createdById: who.id, ...(learnerId ? { learnerId } : {}), request, level: level || null, minutes: minutes || null, model, status: "planning", slides: [], log: [], history: [] }, include: WITH_OWNER });
      return start(row, who, "planning", makeAll);
    },
    async finish(id, who) {
      const row = idle(await findToChange(id, who));
      await mayStart(row.model);
      return start(row, who, row.plan ? "making" : "planning", makeAll);
    },
    async change(id, { at, ask: words }, who) {
      const row = idle(await findToChange(id, who));
      if (!row.slides.length || !row.slides.every(Boolean)) throw new LessonMakerError("UNFINISHED", "Finish the lesson first.", 409);
      await mayStart(row.model);
      const talk = row.log.slice(-6);
      row.log.push(["me", words]);
      return start(row, who, "changing", async (job) => {
        const { ask: request } = job;
        const before = new Set(row.slides.map((s) => s.key));
        let text;
        try {
          text = await request({ system: slideSystem(row.plan), context: lessonContext(row.request, row.plan), prompt: changePrompt(row, Math.min(at, row.slides.length - 1), words, talk), effort: "medium" });
        } catch (err) {
          row.log.push(["", explain(err).message]);
          throw err;
        }
        const found = row.plan?.look ? await inLook(job, readLook(text)) : readSlides(text);
        const result = applyChange(row.slides, found.map((x) => ({ ...x, slide: withKey(x.slide) })), readRemovals(text));
        if (result) {
          remember(row);
          row.slides = result.slides;
        }
        row.log.push(["", readReply(text) || (result ? "Done." : "I didn’t change anything.")]);
        if (!result) return;
        await readAgain(job, row.slides.map((s) => s.key).filter((key) => !before.has(key)));
        await findPhotos(job);
        changedBy(row, who);
      });
    },
    /** Where our copy of a photo is, for someone who can see the lesson. */
    async photoFile(id, photoId, who) {
      const row = await find(id, who);
      return row.slides.flatMap((s) => Object.values(s?.photos || {})).find((p) => p?.id === photoId)?.file || null;
    },
    /** Another photo in this place, or the drawing. */
    async photo(id, { key, query, act }, who) {
      const row = idle(await findToChange(id, who));
      const slide = row.slides.find((s) => s?.key === key);
      const photos = await otherPhoto(slide?.photos, query, act, (jpeg) => keepPhoto(row.id, jpeg)).catch((err) => { logger.warn({ err, lessonId: row.id }, "another photo failed"); return null; });
      if (!photos) throw new LessonMakerError("NO_PHOTO", "There is no other good photo for this. You can use the drawing.", 409);
      remember(row);
      row.slides = row.slides.map((s) => (s === slide ? { ...s, photos } : s));
      changedBy(row, who);
      return store(row, who);
    },
    /** Reads a finished lesson again: one made before the check existed, or one whose check failed. */
    async check(id, who) {
      const row = idle(await findToChange(id, who));
      if (!isWhole(row)) throw new LessonMakerError("UNFINISHED", "Finish the lesson first.", 409);
      await mayStart(readerOf(row.model).model || row.model);
      return start(row, who, "changing", async (job) => {
        const before = row.slides;
        if ((await readAgain(job)) && row.slides !== before) row.history = [...row.history, before].slice(-UNDO_STEPS);
      });
    },
    /** The coach decides about one thing the reader wasn't sure of: use its words, or leave it. */
    async settle(id, { item: itemId, use }, who) {
      const row = idle(await findToChange(id, who));
      const item = row.check?.open.find((i) => i.id === itemId);
      if (!item) return full(row, who);
      const check = { ...row.check, open: row.check.open.filter((i) => i !== item) };
      if (use) {
        const before = row.slides;
        if (!item.better || !correct(row, item)) throw new LessonMakerError("MOVED", "Those words aren’t on the slide anymore.", 409);
        // Only one slide changed. Its new key has the page measure it again.
        if (row.slides !== before) {
          row.history = [...row.history, before].slice(-UNDO_STEPS);
          if (item.at === "slide") {
            const key = newKey();
            const move = (i) => (i.key === item.key ? { ...i, key } : i);
            row.slides = row.slides.map((s) => (s.key === item.key ? { ...s, key } : s));
            check.open = check.open.map(move);
            check.fixed = check.fixed.map(move);
          }
        }
        changedBy(row, who);
      } else check.fine = [...(check.fine || []), `${item.kind}:${item.text}`].slice(-60);
      return update(row, { check, slides: row.slides, history: row.history, log: row.log, sharing: row.sharing, ...(row.plan ? { plan: row.plan } : {}) }, who);
    },
    /** The same for its homework. */
    async settleHomework(id, { item: itemId, use }, who) {
      const row = await findHomework(id, who);
      if (!mayChange(row, who)) throw new LessonMakerError("NOT_YOURS", "Only the teacher who made this lesson can do this.", 403);
      if (writing.has(id)) throw new LessonMakerError("WORKING", "The homework is being written.", 409);
      const item = row.homeworkCheck?.open.find((i) => i.id === itemId);
      if (!item) return homeworkView(row, who);
      if (use) {
        const tasks = row.homework[item.set - 1];
        const n = tasks.findIndex((t) => t.id === item.task);
        const next = item.kind !== "fit" && n >= 0 ? correctTask(tasks[n], item.text, item.better) : null;
        if (n < 0 || (item.kind !== "fit" && !next) || (item.kind === "fit" && tasks.length < 5)) throw new LessonMakerError("MOVED", "This can’t be changed anymore.", 409);
        row.homework[item.set - 1] = next ? tasks.map((t, i) => (i === n ? next : t)) : tasks.filter((_, i) => i !== n);
      }
      row.homeworkCheck = { ...row.homeworkCheck, open: row.homeworkCheck.open.filter((i) => i !== item) };
      await prisma.lessonDraft.update({ where: { id }, data: { homework: row.homework, homeworkCheck: row.homeworkCheck } });
      return homeworkView(row, who);
    },
    /** The page measured the slides and some don't fit. Each slide is repaired once, several in one request. */
    async repair(id, { slides }, who) {
      const row = idle(await findToChange(id, who));
      const broken = slides
        .map(({ key, problems }) => ({ n: row.slides.findIndex((s) => s?.key === key) + 1, problems }))
        .filter(({ n }) => n > 0 && !row.slides[n - 1].repaired)
        .slice(0, REPAIRS_AT_ONCE)
        .map((x) => ({ ...x, slide: row.slides[x.n - 1] }));
      if (!broken.length) return full(row, who);
      await mayStart(row.model);
      return start(row, who, "changing", async ({ ask: request }) => {
        for (const { n } of broken) row.slides[n - 1] = { ...row.slides[n - 1], repaired: true };
        const { look } = row.plan || {};
        const text = await request({ system: slideSystem(row.plan), context: lessonContext(row.request, row.plan), prompt: (look ? mendPrompt : repairPrompt)(broken), effort: "low" });
        for (const { n, slide, isNew } of look ? readLook(text) : readSlides(text)) {
          if (isNew || !broken.some((b) => b.n === n) || (look && !isDrawable(slide))) continue;
          row.slides[n - 1] = { ...withKey(slide), ...(look ? { stage: row.slides[n - 1].stage, photos: row.slides[n - 1].photos } : {}), repaired: true };
        }
      });
    },
    async removeSlide(id, key, who) {
      const row = idle(await findToChange(id, who));
      const slides = row.slides.filter((s) => s?.key !== key);
      if (slides.length === row.slides.length || slides.length < 2) throw new LessonMakerError("SLIDE", "This slide can’t be removed.", 409);
      remember(row);
      row.slides = slides;
      row.log.push(["", "Slide removed. Undo brings it back."]);
      changedBy(row, who);
      return store(row, who);
    },
    async undo(id, who) {
      const row = idle(await findToChange(id, who));
      if (!row.history.length) return full(row, who);
      row.slides = row.history.at(-1);
      row.history = row.history.slice(0, -1);
      row.log.push(["", "Done. It’s back to how it was."]);
      changedBy(row, who);
      return store(row, who);
    },
    /** Chooses who can use a finished lesson. For all teachers, an admin says yes first. */
    async save(id, { forAll }, who) {
      const row = idle(await findToChange(id, who));
      if (statusOf(row) !== "ready") throw new LessonMakerError("UNFINISHED", "Finish the lesson first.", 409);
      const sharing = !forAll ? "private" : who.admin || row.sharing === "shared" ? "shared" : "waiting";
      const asks = sharing === "waiting" && row.sharing !== "waiting";
      const lesson = await update(row, { inResources: true, sharing }, who);
      if (asks) news("waiting", { ...row, sharing });
      return lesson;
    },
    /** An admin says yes or no to a lesson that waits to be shared. */
    async decide(id, { share }, who) {
      if (!who.admin) throw new LessonMakerError("ADMIN", "Only an admin can do this.", 403);
      const row = idle(await find(id, who));
      if (row.sharing !== "waiting") throw new LessonMakerError("NOT_WAITING", "This lesson isn’t waiting anymore.", 409);
      const lesson = await update(row, { sharing: share ? "shared" : "private" }, who);
      news("decided", row, share);
      return lesson;
    },
    /** A copy belongs to the person who makes it and changes nothing in the first lesson. */
    async copy(id, who) {
      const row = await find(id, who);
      if (live.has(id) || statusOf(row) !== "ready") throw new LessonMakerError("UNFINISHED", "This lesson isn’t ready to copy yet.", 409);
      const own = mayChange(row, who);
      const slides = row.slides.map(withKey).map((s) => ({ ...s, repaired: true }));
      const moved = (items) => items.filter((i) => !i.key || row.slides.some((s) => s.key === i.key)).map((i) => (i.key ? { ...i, key: slides[row.slides.findIndex((s) => s.key === i.key)].key } : i));
      const check = row.check && { ...row.check, fixed: moved(row.check.fixed), open: own ? moved(row.check.open).filter((i) => i.kind !== "repeat") : [] };
      const copy = await prisma.lessonDraft.create({
        data: {
          createdById: who.id, copyOfId: row.id, status: "ready", model: offered(who)[0] || row.model,
          request: own ? row.request : `A copy of the lesson “${row.title}”.`,
          title: `${row.title} (copy)`.slice(0, 160), group: row.group, level: row.level, minutes: row.minutes,
          ...(row.plan ? { plan: row.plan } : {}), slides, ...(check ? { check } : {}),
          log: [["", "This is your own copy. Tell me what to change, for example: “the same lesson for a pharmacist, B2”."]], history: [],
        },
        include: WITH_OWNER,
      });
      return full(copy, who);
    },
    makingExam: (id) => testing.get(id),
    /** The whole exercise, for the coach. */
    async exam(id, who) {
      const row = await findExam(id, who);
      const view = examView(row, who);
      if (!view) throw new LessonMakerError("NO_EXAM", "This lesson has no IELTS test exercise.", 404);
      return { ...view, lesson: { id: row.id, title: row.title, level: row.level }, exam: row.exam ? { ...row.exam, parts: row.exam.parts.map((p) => (p.sound ? { ...p, sound: { seconds: p.sound.seconds, accents: p.sound.accents } } : p)) } : null };
    },
    /** Makes the exercise, goes on with one that stopped, or makes a new one. */
    async makeExam(id, { again = false }, who) {
      const row = await findExam(id, who);
      if (!mayExam(who) || !mayChange(row, who)) throw new LessonMakerError("NOT_YOURS", "You can’t make a test for this lesson.", 403);
      if (row.status !== "ready") throw new LessonMakerError("UNFINISHED", "Finish the lesson first.", 409);
      const view = examView(row, who);
      if (!view) throw new LessonMakerError("NO_EXAM", "This lesson isn’t about IELTS.", 409);
      if (view.state !== "making" && (view.state !== "ready" || again)) {
        await prisma.lessonDraft.update({ where: { id }, data: { examAt: new Date(), examError: null } });
        writeExam(id, { again });
      }
      return this.exam(id, who);
    },
    async examSound(id, n, who) {
      const row = await findExam(id, who);
      return row.exam?.parts.find((p) => p.n === n)?.sound?.key || null;
    },
    writingHomework: (id) => writing.get(id),
    homework: async (id, who) => homeworkView(await findHomework(id, who), who),
    /** Writes the homework if there is none yet, or again when its owner asks. */
    async makeHomework(id, { again = false, check = false }, who) {
      const row = await findHomework(id, who);
      if (row.status !== "ready") throw new LessonMakerError("UNFINISHED", "Finish the lesson first.", 409);
      if ((again || check) && !mayChange(row, who)) throw new LessonMakerError("NOT_YOURS", "Only the teacher who made this lesson can do this.", 403);
      const view = homeworkView(row, who);
      if (view.state === "making" || (view.state === "ready" && !again && !check)) return view;
      row.homeworkAt = new Date();
      row.homeworkError = null;
      await prisma.lessonDraft.update({ where: { id }, data: { homeworkAt: row.homeworkAt, homeworkError: null } });
      writeHomework(id, { checkOnly: check && !again });
      return homeworkView(row, who);
    },
    /** The sets a teacher can give: from their own lessons and the shared ones. */
    async homeworkTemplates(who) {
      const rows = await prisma.lessonDraft.findMany({
        where: { deletedAt: null, status: "ready", OR: [{ sharing: "shared" }, { createdById: who.id }] },
        orderBy: newestFirst, take: 100, select: { id: true, title: true, level: true, homework: true, exam: true },
      });
      return rows.flatMap((row) => [1, 2, 3, 4].map((n) => homeworkTemplate(row, n)).filter(Boolean));
    },
    async homeworkTemplate(templateId, who) {
      const [, id, n] = HOMEWORK_ID.exec(templateId) || [];
      if (!id) return null;
      const row = await (Number(n) === 4 ? findExam : findHomework)(id, who).catch((err) => { if (err instanceof LessonMakerError) return null; throw err; });
      return row && homeworkTemplate(row, Number(n));
    },
    /** The teacher started presenting. */
    async taught(id, who) {
      const row = await find(id, who);
      if (isMine(row, who) && !live.has(id)) await prisma.lessonDraft.update({ where: { id }, data: { taughtAt: new Date() } });
      const now = await history.classNow(who, { ahead: 10 * 60_000 });
      if (now) await history.remember(id, history.learnersOf(now), now.id);
    },
    /** Its homework was given in a class, so those learners have had the lesson. */
    async given(templateIds, learnerIds, sessionId) {
      const ids = [...new Set(templateIds.map((t) => HOMEWORK_ID.exec(t)?.[1]).filter(Boolean))];
      for (const id of ids) await history.remember(id, learnerIds, sessionId);
    },
    learners: (who) => history.learners(who),
    /** Before a class: has the learner in it had this lesson, or one very close to it? */
    async repeats(id, who) {
      const row = await find(id, who);
      const next = await history.classNow(who, { ahead: 12 * 60 * 60_000 });
      if (!next) return [];
      const lesson = { id: row.id, copyOfId: row.copyOfId, title: row.title, targets: row.plan?.targets };
      const people = await prisma.user.findMany({ where: { id: { in: history.learnersOf(next) } }, select: { id: true, name: true } });
      const out = [];
      for (const { id: learnerId, name } of people.slice(0, 12)) {
        // Teaching it now is not a repeat of itself.
        const had = (await history.lessons(learnerId)).find((h) => isAlike(lesson, h) && +new Date(h.date) < +new Date(next.startAt) - 30 * 60_000);
        if (had) out.push({ learner: name || "Your learner", title: had.title, same: had.id === row.id, date: had.date });
      }
      return out;
    },
    async stop(id, who) {
      await findToChange(id, who);
      live.get(id)?.ctl.abort();
      await live.get(id)?.done;
      return full(await find(id, who), who);
    },
    async remove(id, who) {
      await findToChange(id, who);
      live.get(id)?.ctl.abort();
      await live.get(id)?.done;
      // Kept in the database without its content, so this month's cost and today's limit stay right.
      const { count } = await prisma.lessonDraft.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), request: "", title: "Deleted lesson", plan: Prisma.DbNull, homework: Prisma.DbNull, homeworkAt: null, check: Prisma.DbNull, homeworkCheck: Prisma.DbNull, exam: Prisma.DbNull, examAt: null, learnerId: null, slides: [], history: [], log: [], inResources: false, sharing: "private" } });
      if (!count) throw notFound();
    },
  };
}
