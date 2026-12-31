// src/services/homeworkService.js
// Interactive homework: templates, answer handling, progress and auto-marking.
//
// Templates live in src/content/homework/*.json. They are generated from the
// lesson source in materials/trial-session/src (export-homework.mjs), so the
// PDF and the interactive version always share the same text.
// New sets come from the CMS (homeworkCms.js), with no deploy. The Ascend A0
// Unit 01 sets are in both, so they also work without SANITY_READ_TOKEN.
//
// Answers are stored per task id, then per field key:
//   match    : { [itemId]: "c" }
//   gaps     : { "<itemId>.<gapIndex>": "text" }
//   rewrite  : { [itemId]: "text" }
//   writing  : { [partId]: "text", "check.<i>": true }
//   checklist: { "step.<i>": true, "check.<i>": true, reflection: "text" }

import { examFields, examForLearner, markExam } from "./lessonMaker/exam/marking.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cmsHomework } from "./homeworkCms.js";

const TEMPLATE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../content/homework"
);

export const MAX_FIELD_LENGTH = 6000;
export const MAX_ANSWERS_BYTES = 200_000;

let cache = null;

function bundledTemplates({ refresh = false } = {}) {
  if (cache && !refresh) return cache;
  const files = fs.existsSync(TEMPLATE_DIR)
    ? fs.readdirSync(TEMPLATE_DIR).filter((f) => f.endsWith(".json"))
    : [];
  cache = files
    .map((file) => JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, file), "utf8")))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return cache;
}

/** Every set: the bundled ones and the CMS ones. A CMS set replaces a bundled one with the same id. */
export function loadHomeworkTemplates(options) {
  const bundled = bundledTemplates(options);
  const fromCms = cmsHomework.current();
  if (!fromCms.length) return bundled;
  const replaced = new Set(fromCms.map((t) => t.id));
  return [...bundled.filter((t) => !replaced.has(t.id)), ...fromCms].sort((a, b) =>
    String(a.id).localeCompare(String(b.id))
  );
}

/** Bring in what was published in the CMS lately. Call it before reading templates in a request. */
export async function refreshHomeworkTemplates() {
  await cmsHomework.refresh();
}

export function getHomeworkTemplate(id) {
  return loadHomeworkTemplates().find((t) => t.id === id) || null;
}

// The Speexify General course in teaching order. Placement reports use the same bands.
export const COURSE_BANDS = ["A0", "A1.1", "A1.2", "A2.1", "A2.2", "B1.1", "B1.2", "B2.1", "B2.2", "C1.1", "C1.2"];

/**
 * Where a template sits in the course, read from its id:
 *   general-a0-05   → { course: "general", band: "A0",   unit: 5 }
 *   general-a1-1-10 → { course: "general", band: "A1.1", unit: 10 }
 * Other courses have several sets per unit, so their ids end in the set number:
 *   ascend-a0-01-2  → { course: "ascend", band: "A0", unit: 1 }
 * Anything else is a stand-alone set, grouped by its topic and level.
 */
export function templatePlace(template) {
  const id = String(template?.id || "");
  const a0 = /^general-a0-(\d+)$/.exec(id);
  if (a0) return { course: "general", band: "A0", unit: Number(a0[1]) };
  const banded = /^general-([abc]\d)-(\d)-(\d+)$/.exec(id);
  if (banded) return { course: "general", band: `${banded[1].toUpperCase()}.${banded[2]}`, unit: Number(banded[3]) };
  const own = /^([a-z]+)-(a0|[abc]\d-\d)-(\d+)-\d+$/.exec(id);
  if (own && own[1] !== "general") return { course: own[1], band: own[2].toUpperCase().replace("-", "."), unit: Number(own[3]) };
  return { course: "extra", band: template?.level || null, unit: null };
}

function courseOrder(template) {
  const place = templatePlace(template);
  const band = COURSE_BANDS.indexOf(place.band);
  return place.course === "general" ? (band < 0 ? 99 : band) * 100 + place.unit : 10_000;
}

/** The General course units in teaching order (A0 Unit 01 … B1.2 Unit 12). */
function courseSequence() {
  return loadHomeworkTemplates()
    .filter((t) => templatePlace(t).course === "general")
    .sort((a, b) => courseOrder(a) - courseOrder(b));
}

/** Short list for the teacher's "Assign homework" picker, in teaching order. */
export function listHomeworkTemplates() {
  return [...loadHomeworkTemplates()]
    .sort((a, b) => courseOrder(a) - courseOrder(b) || String(a.id).localeCompare(String(b.id)))
    .map((t) => ({
      id: t.id,
      title: t.title,
      topic: t.topic,
      level: t.level,
      ...templatePlace(t),
      minutes: t.minutes,
      taskCount: t.tasks.length,
      resourceIds: t.resourceIds || [],
    }));
}

/**
 * The General unit a learner should get next: the first unit after the latest
 * one they were given that they have not had yet. With no course homework so
 * far, the first unit of their placement band they have not had.
 *   history: [{ templateId, createdAt }], any order
 */
export function nextTemplateFor({ history = [], band = null } = {}) {
  const sequence = courseSequence();
  const done = new Set(history.map((h) => h.templateId));
  const latest = [...history]
    .filter((h) => sequence.some((t) => t.id === h.templateId))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
  if (latest) {
    const from = sequence.findIndex((t) => t.id === latest.templateId);
    return sequence.slice(from + 1).find((t) => !done.has(t.id))?.id || null;
  }
  if (band) return sequence.find((t) => templatePlace(t).band === band && !done.has(t.id))?.id || null;
  return null;
}

/**
 * Pick the template that matches what the teacher opened in class:
 * session.resourcesUsed holds the CMS resource ids opened in the classroom.
 */
export function suggestTemplateId(resourcesUsed) {
  const opened = new Set(
    (Array.isArray(resourcesUsed) ? resourcesUsed : [])
      .map((r) => (typeof r === "string" ? r : r?.id))
      .filter(Boolean)
  );
  const journey = loadHomeworkTemplates().find((t) =>
    t.pack && opened.has("resource-speexify-journey-a0-01-homework-" + t.pack)
  );
  if (journey) return journey.id;
  // Units with several sets: the set whose own pages were opened, not just the lesson's.
  const ownPages = loadHomeworkTemplates().find((t) =>
    (t.resourceIds || []).some((id) => /-homework-\d+$/.test(id) && opened.has(id))
  );
  if (ownPages) return ownPages.id;
  const match = loadHomeworkTemplates().find((t) =>
    (t.resourceIds || []).some((id) => opened.has(id))
  );
  return match ? match.id : null;
}

// ─── Answer keys ──────────────────────────────────────────────────────────

/** Every field the learner can fill in for a task, with whether it is required. */
export function taskFields(task) {
  switch (task.type) {
    case "exam":
      return examFields(task.exam);
    case "journey":
      return [
        { key: "reply", kind: "text" },
        { key: "question", kind: "text", optional: true },
        { key: "help", kind: "bool", optional: true },
      ];
    case "match":
    case "rewrite":
      return task.items.map((item) => ({ key: item.id, kind: "text" }));
    case "gaps":
      return task.items.flatMap((item) =>
        (item.answers || []).map((_, gi) => ({ key: `${item.id}.${gi}`, kind: "text" }))
      );
    case "writing": {
      const parts = task.parts.length
        ? task.parts.map((p) => ({ key: p.id, kind: "text" }))
        : [{ key: "text", kind: "text" }];
      const checks = (task.checklist || []).map((_, i) => ({ key: `check.${i}`, kind: "bool", optional: true }));
      return [...parts, ...checks];
    }
    case "checklist": {
      const steps = (task.steps || []).map((_, i) => ({ key: `step.${i}`, kind: "bool" }));
      const checks = (task.checklist || []).map((_, i) => ({ key: `check.${i}`, kind: "bool", optional: true }));
      const reflection = task.reflection ? [{ key: "reflection", kind: "text", optional: true }] : [];
      return [...steps, ...checks, ...reflection];
    }
    default:
      return [];
  }
}

/**
 * Keep only known tasks and fields, with the right value types and lengths.
 * Unknown keys are dropped silently so an old browser tab can't corrupt data.
 */
export function sanitizeAnswers(content, rawAnswers) {
  const out = {};
  const raw = rawAnswers && typeof rawAnswers === "object" ? rawAnswers : {};
  for (const task of content?.tasks || []) {
    const given = raw[task.id];
    if (!given || typeof given !== "object") continue;
    const clean = {};
    for (const field of taskFields(task)) {
      const value = given[field.key];
      if (value === undefined || value === null) continue;
      if (field.kind === "bool") {
        if (value === true) clean[field.key] = true;
      } else if (typeof value === "string") {
        const text = value.slice(0, task.type === "journey" ? 400 : MAX_FIELD_LENGTH);
        if (task.type === "journey" && field.key === "reply") {
          if (task.mode === "say" && text !== "aloud") continue;
          if (task.mode === "pick" && !task.options.includes(text)) continue;
          if (task.mode === "order" && text.split(" ").sort().join(" ") !== task.options.slice().sort().join(" ")) continue;
        }
        if (text.trim()) clean[field.key] = text;
      }
    }
    if (Object.keys(clean).length) out[task.id] = clean;
  }
  return out;
}

export function isTaskComplete(task, taskAnswers = {}) {
  const required = taskFields(task).filter((f) => !f.optional);
  if (!required.length) return false;
  return required.every((f) =>
    f.kind === "bool" ? taskAnswers[f.key] === true : String(taskAnswers[f.key] || "").trim().length > 0
  );
}

export function countCompletedTasks(content, answers = {}) {
  return (content?.tasks || []).filter((task) => isTaskComplete(task, answers[task.id])).length;
}

// ─── Marking ──────────────────────────────────────────────────────────────

const CONTRACTIONS = [
  [/\bi'm\b/g, "i am"],
  [/\b(it|that|what|he|she|there)'s\b/g, "$1 is"],
  [/\blet's\b/g, "let us"],
  [/\b(you|we|they)'re\b/g, "$1 are"],
  [/\b(is|are|do|does|did|was|were|have|has|had|could|would|should|must)n't\b/g, "$1 not"],
  [/\bcan't\b/g, "cannot"],
  [/\bwon't\b/g, "will not"],
  [/\b(i|you|we|they)'ve\b/g, "$1 have"],
  [/\b(i|you|we|they|he|she)'ll\b/g, "$1 will"],
];

/**
 * Commas never make an answer wrong: "Yes I do" = "Yes, I do". Also covers the
 * Arabic comma, and keeps 1,000 as one number.
 */
function ignoreCommas(text) {
  return text.replace(/(\d)[,،](?=\d{3}(?!\d))/g, "$1").replace(/[,،]/g, " ");
}

export function normalizeAnswer(value) {
  let s = ignoreCommas(String(value ?? ""))
    .toLowerCase()
    .replace(/[‘’‛′`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[\s.!?,;:]+$/g, "")
    .trim();
  for (const [pattern, replacement] of CONTRACTIONS) s = s.replace(pattern, replacement);
  return s;
}

/**
 * Light normalisation that keeps contractions, so "Yes, I'm" and "Yes, I am" stay different.
 * It ignores commas too: an unchanged prompt with a comma added or removed is still unchanged.
 */
function plainText(value) {
  return ignoreCommas(String(value ?? ""))
    .toLowerCase()
    .replace(/[‘’‛′`]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.!?,;:]+$/g, "")
    .trim();
}

export function isAcceptedAnswer(given, accepted = []) {
  const g = normalizeAnswer(given);
  if (!g) return false;
  return accepted.some((a) => normalizeAnswer(a) === g);
}

/** Whether a task has answers the system can mark on its own. */
export function isAutoMarked(task) {
  if (task.type === "exam") return ["listening", "reading"].includes(task.exam?.skill);
  if (task.type === "journey") return task.mode !== "say";
  if (task.type === "match" || task.type === "gaps") return true;
  if (task.type === "rewrite") return task.items.some((i) => Array.isArray(i.answer) && i.answer.length);
  return false;
}

/**
 * Mark one task. Returns { fields: { key: true|false }, correct, total }.
 * Empty fields count as wrong. Tasks without answer keys return null.
 */
export function markTask(task, taskAnswers = {}) {
  if (!isAutoMarked(task)) return null;
  const fields = {};
  if (task.type === "exam") {
    Object.assign(fields, markExam(task.exam, taskAnswers));
  } else if (task.type === "journey") {
    fields.reply = isAcceptedAnswer(taskAnswers.reply, [task.solution]);
  } else if (task.type === "match" || task.type === "rewrite") {
    for (const item of task.items) {
      if (!Array.isArray(item.answer) || !item.answer.length) continue;
      // In a rewrite task the prompt is the sentence to change, so copying it unchanged
      // is never right, even when it only differs from the answer by a contraction
      // ("Yes, I'm." → "Yes, I am.").
      const unchanged = task.type === "rewrite" && plainText(taskAnswers[item.id]) === plainText(item.prompt);
      fields[item.id] = !unchanged && isAcceptedAnswer(taskAnswers[item.id], item.answer);
    }
  } else if (task.type === "gaps") {
    for (const item of task.items) {
      (item.answers || []).forEach((accepted, gi) => {
        const key = `${item.id}.${gi}`;
        fields[key] = isAcceptedAnswer(taskAnswers[key], accepted);
      });
    }
  }
  const values = Object.values(fields);
  return { fields, correct: values.filter(Boolean).length, total: values.length };
}

export function markAll(content, answers = {}) {
  const byTask = {};
  let correct = 0;
  let total = 0;
  for (const task of content?.tasks || []) {
    const result = markTask(task, answers[task.id]);
    if (!result) continue;
    byTask[task.id] = { correct: result.correct, total: result.total };
    correct += result.correct;
    total += result.total;
  }
  return { correct, total, byTask };
}

// ─── What each role is allowed to see ─────────────────────────────────────

/** Remove answer keys and model answers before sending content to a learner. */
export function contentForLearner(content, { submitted = false } = {}) {
  return {
    ...content,
    tasks: (content?.tasks || []).map((task) => {
      const { models, solution, ...fields } = task;
      // `checkable` tells the page whether to offer "Check my answers".
      // The test is marked when it is handed in, never before.
      if (task.type === "exam") return { ...fields, checkable: false, exam: examForLearner(task.exam, { finished: submitted }) };
      const rest = { ...fields, checkable: isAutoMarked(task) };
      if (task.type === "match" || task.type === "rewrite") {
        return { ...rest, items: task.items.map(({ answer, ...item }) => item) };
      }
      if (task.type === "gaps") {
        return {
          ...rest,
          items: task.items.map(({ answers, ...item }) => ({ ...item, gapCount: (answers || []).length })),
        };
      }
      return rest;
    }),
  };
}

export function buildAssignmentContent(template) {
  // Deep copy so the stored snapshot can never share references with the cache.
  return JSON.parse(JSON.stringify(template));
}
