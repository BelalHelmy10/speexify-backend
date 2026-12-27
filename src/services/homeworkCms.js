// src/services/homeworkCms.js
// Homework sets published in the CMS (Sanity), so a new set needs no deploy.
//
// A set is a `homework` document whose `content` is the same JSON as the files
// in src/content/homework. Sets hold answer keys and the dataset is public, so
// their ids start with "homework.": Sanity shows ids with a dot only to
// requests with a token. That is SANITY_READ_TOKEN (a Viewer token). Without
// it nothing is fetched, and only the bundled sets are offered.
//
// The CMS can never break homework: a set that fails the checks is skipped,
// and when the CMS can't be reached the last good sets stay in use.

import { logger } from "../lib/logger.js";

const FRESH_MS = 60 * 1000;
const RETRY_MS = 30 * 1000;
const TIMEOUT_MS = 2500;
const QUERY = `*[_type == "homework" && _id in path("homework.**")] | order(_id asc) { _id, content }`;

const text = (value) => typeof value === "string" && value.trim().length > 0;
const list = (value) => Array.isArray(value) && value.length > 0;
const unique = (values) => new Set(values).size === values.length;
const textOrNone = (value) => value == null || typeof value === "string";
const texts = (value) => value == null || (Array.isArray(value) && value.every(text));

function itemsProblem(task) {
  if (!list(task.items) || !task.items.every((item) => text(item?.id))) return "needs items with ids";
  if (!unique(task.items.map((item) => item.id))) return "has two items with the same id";
  return null;
}

const TASK_CHECKS = {
  match(task) {
    if (!list(task.options) || !task.options.every((o) => text(o?.key) && text(o?.label))) return "needs options";
    const keys = new Set(task.options.map((o) => o.key));
    if (keys.size !== task.options.length) return "has two options with the same key";
    return (
      itemsProblem(task) ||
      (task.items.every((i) => text(i.prompt) && list(i.answer) && i.answer.every((a) => keys.has(a)))
        ? null
        : "has an item without a prompt, or an answer that is not an option")
    );
  },
  gaps(task) {
    if (!texts(task.bank)) return "has a word bank that is not a list of words";
    return (
      itemsProblem(task) ||
      (task.items.every(
        (i) =>
          text(i.text) &&
          list(i.answers) &&
          i.answers.every((a) => list(a) && a.every(text)) &&
          (i.text.match(/___/g) || []).length === i.answers.length
      )
        ? null
        : "has a different number of gaps and answers")
    );
  },
  rewrite(task) {
    return (
      itemsProblem(task) ||
      (task.items.every((i) => text(i.prompt) && texts(i.answer)) ? null : "has an item without a prompt")
    );
  },
  writing(task) {
    if (!Array.isArray(task.parts) || !task.parts.every((p) => text(p?.id) && text(p?.label))) return "needs parts";
    if (!unique(task.parts.map((p) => p.id))) return "has two parts with the same id";
    return texts(task.checklist) ? null : "has a checklist that is not a list of lines";
  },
  // One small activity: choose, put words in order, or say it (recorded).
  journey(task) {
    if (task.mode === "say") return textOrNone(task.example) ? null : "has an example that is not text";
    if (task.mode !== "pick" && task.mode !== "order") return `has an unknown mode "${task.mode}"`;
    if (!list(task.options) || !task.options.every(text) || !unique(task.options)) return "needs options that are all different";
    if (!text(task.solution)) return "needs its solution";
    const words = task.solution.split(" ");
    const fits = task.mode === "pick"
      ? task.options.includes(task.solution)
      : words.length === task.options.length && [...words].sort().join(" ") === [...task.options].sort().join(" ");
    return fits ? null : "has a solution that its options can't make";
  },
  checklist(task) {
    if (!list(task.steps) || !task.steps.every(text)) return "needs steps";
    return texts(task.checklist) && textOrNone(task.reflection) ? null : "has a checklist that is not a list of lines";
  },
};

const fromCms = (url) => /^https:\/\/cdn\.sanity\.io\/(?:files|images)\//.test(url || "");

/** Sounds and pictures a set brings with it: { sounds: { key: { url, from, to } }, pictures: { key: url } }. */
function mediaProblem(set) {
  const { sounds = {}, pictures = {} } = set.media || {};
  for (const [key, sound] of Object.entries(sounds)) {
    const part = sound?.to == null || (Number(sound.from) >= 0 && Number(sound.to) > Number(sound.from));
    if (!fromCms(sound?.url) || !part) return `sound "${key}" is not a CMS file with a start and an end`;
  }
  for (const [key, url] of Object.entries(pictures)) if (!fromCms(url)) return `picture "${key}" is not a CMS file`;
  for (const task of set.tasks) {
    for (const key of [task.sound, task.modelSound]) if (key && !Object.hasOwn(sounds, key)) return `task ${task.id}: no sound "${key}"`;
    if (task.picture && !Object.hasOwn(pictures, task.picture)) return `task ${task.id}: no picture "${task.picture}"`;
    if (task.type === "journey" && !set.media) return `task ${task.id}: the set needs its media`;
  }
  return null;
}

/** What is wrong with a set, in words, or null when it is ready to assign. */
export function homeworkProblem(set) {
  if (!set || typeof set !== "object" || Array.isArray(set)) return "is not a homework set";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(set.id || "") || set.id.length > 64) return "needs an id like ascend-a0-01-1";
  for (const field of ["title", "topic", "level"]) if (!text(set[field])) return `needs a ${field}`;
  if (!Number.isInteger(set.version) || set.version < 1) return "needs a version number";
  if (!(Number(set.minutes) > 0)) return "needs its minutes";
  if (!texts(set.resourceIds)) return "has resourceIds that are not a list of ids";
  if (set.vocab != null && !Array.isArray(set.vocab)) return "has a vocab that is not a list";
  if (!list(set.tasks) || !set.tasks.every((task) => text(task?.id))) return "needs tasks with ids";
  if (!unique(set.tasks.map((task) => task.id))) return "has two tasks with the same id";
  for (const task of set.tasks) {
    if (!Object.hasOwn(TASK_CHECKS, task.type)) return `task ${task.id}: unknown type "${task.type}"`;
    if (!text(task.title) || !text(task.instructions)) return `task ${task.id}: needs a title and instructions`;
    const problem = TASK_CHECKS[task.type](task);
    if (problem) return `task ${task.id}: ${problem}`;
  }
  return mediaProblem(set);
}

/** The sets in a CMS answer that are ready to use. The others are logged and left out. */
export function readCmsSets(documents) {
  const sets = [];
  for (const doc of documents) {
    let set = null;
    let problem = null;
    try {
      set = JSON.parse(doc.content);
      problem = homeworkProblem(set) || (doc._id === `homework.${set.id}` ? null : "has another id than its document");
    } catch {
      problem = "is not valid JSON";
    }
    if (problem) logger.warn({ document: doc?._id, problem }, "homework from the CMS skipped");
    else sets.push(set);
  }
  return sets;
}

async function fetchDocuments({ token, fetchImpl }) {
  const project = process.env.SANITY_PROJECT_ID || "rdg57gpl";
  const dataset = process.env.SANITY_DATASET || "production";
  const params = new URLSearchParams({ query: QUERY, perspective: "published" });
  const response = await fetchImpl(`https://${project}.api.sanity.io/v2025-02-19/data/query/${dataset}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Sanity answered ${response.status}`);
  const { result } = await response.json();
  if (!Array.isArray(result)) throw new Error("Sanity sent no list of homework");
  return result;
}

/**
 * Keeps the CMS sets at hand. `refresh()` asks the CMS at most once a minute
 * (once per 30 seconds after a failure), never throws, and answers with the
 * sets to use now. Requests that arrive together share one call.
 */
export function createCmsHomework({ fetchImpl = (...args) => fetch(...args), now = Date.now } = {}) {
  let sets = [];
  let nextAt = 0;
  let pending = null;

  return {
    current: () => sets,
    refresh() {
      const token = process.env.SANITY_READ_TOKEN;
      if (!token || (now() < nextAt && !pending)) return Promise.resolve(sets);
      pending ||= fetchDocuments({ token, fetchImpl })
        .then((documents) => {
          sets = readCmsSets(documents);
          nextAt = now() + FRESH_MS;
        })
        .catch((err) => {
          nextAt = now() + RETRY_MS;
          logger.warn({ err }, "homework from the CMS unavailable; using the last sets");
        })
        .then(() => {
          pending = null;
          return sets;
        });
      return pending;
    },
  };
}

export const cmsHomework = createCmsHomework();
