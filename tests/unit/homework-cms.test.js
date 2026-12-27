import test from "node:test";
import assert from "node:assert/strict";
import { cmsHomework, createCmsHomework, homeworkProblem, readCmsSets } from "../../src/services/homeworkCms.js";
import {
  getHomeworkTemplate,
  listHomeworkTemplates,
  loadHomeworkTemplates,
  refreshHomeworkTemplates,
  suggestTemplateId,
  templatePlace,
} from "../../src/services/homeworkService.js";

const makeSet = (id = "ascend-a0-01-1", extra = {}) => ({
  id,
  version: 1,
  title: "Build it",
  topic: "Speexify Ascend · A0 · Unit 01",
  level: "A0",
  minutes: 20,
  resourceIds: [`resource-speexify-${id.slice(0, -2)}-lesson`, `resource-speexify-${id.slice(0, -2)}-homework-${id.at(-1)}`],
  tasks: [
    { id: "t1", type: "match", title: "Greetings", instructions: "Choose.", options: [{ key: "a", label: "Hi" }], items: [{ id: "i1", prompt: "You meet a friend.", answer: ["a"] }] },
    { id: "t2", type: "gaps", title: "Gaps", instructions: "Write.", bank: [], items: [{ id: "i1", text: "___ you Mei? Yes, I ___.", answers: [["Are"], ["am"]] }] },
    { id: "t3", type: "rewrite", title: "Fix", instructions: "Write.", models: null, items: [{ id: "i1", prompt: "I Leila.", answer: ["I'm Leila."] }] },
    { id: "t4", type: "writing", title: "Write", instructions: "Write.", parts: [], checklist: [] },
    { id: "t5", type: "checklist", title: "Say it", instructions: "Record.", steps: ["Say hello."], checklist: [], reflection: "" },
  ],
  ...extra,
});
const doc = (set) => ({ _id: `homework.${set.id}`, content: JSON.stringify(set) });
const answer = (documents) => ({ ok: true, json: async () => ({ result: documents }) });
const withTask = (task) => makeSet("ascend-a0-01-1", { tasks: [{ id: "t1", title: "T", instructions: "I", ...task }] });

async function withToken(token, run) {
  const before = process.env.SANITY_READ_TOKEN;
  process.env.SANITY_READ_TOKEN = token;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.SANITY_READ_TOKEN;
    else process.env.SANITY_READ_TOKEN = before;
  }
}

test("a good set passes the checks, and every bundled course set would too", () => {
  assert.equal(homeworkProblem(makeSet()), null);
  for (const t of loadHomeworkTemplates().filter((item) => item.tasks.every((task) => task.type !== "journey"))) {
    assert.equal(homeworkProblem(t), null, t.id);
  }
});

test("a set that would break a page or its marking is refused, with the reason", () => {
  const cases = [
    [null, /not a homework set/],
    [makeSet("Ascend 1"), /needs an id/],
    [makeSet("ascend-a0-01-1", { title: " " }), /needs a title/],
    [makeSet("ascend-a0-01-1", { minutes: "soon" }), /minutes/],
    [makeSet("ascend-a0-01-1", { tasks: [] }), /needs tasks/],
    [makeSet("ascend-a0-01-1", { tasks: [makeSet().tasks[0], makeSet().tasks[0]] }), /same id/],
    [withTask({ type: "constructor" }), /unknown type/],
    [withTask({ type: "match", options: [{ key: "a", label: "Hi" }], items: [{ id: "i1", prompt: "P", answer: ["z"] }] }), /not an option/],
    [withTask({ type: "gaps", items: [{ id: "i1", text: "___ and ___", answers: [["a"]] }] }), /number of gaps/],
    [withTask({ type: "rewrite", items: [{ id: "i1", prompt: "" }] }), /without a prompt/],
    [withTask({ type: "writing" }), /needs parts/],
    [withTask({ type: "checklist", steps: [] }), /needs steps/],
  ];
  for (const [set, reason] of cases) assert.match(homeworkProblem(set) || "", reason);
});

test("a spoken set with its own sounds and pictures passes, and broken media is refused", () => {
  const file = "https://cdn.sanity.io/files/p/production/a.mp3";
  const spoken = (tasks, media) => makeSet("ascend-a0-01-1", {
    tasks: tasks.map((task, i) => ({ id: `t${i}`, type: "journey", title: "T", instructions: "I", ...task })),
    media: media || { sounds: { hi: { url: file, from: 1, to: 2 } }, pictures: { cup: file } },
  });
  const good = [
    { mode: "pick", options: ["Yes", "No"], solution: "No", sound: "hi", picture: "cup" },
    { mode: "order", options: ["you", "Are", "Tom?"], solution: "Are you Tom?" },
    { mode: "say", example: "I'm Tom.", modelSound: "hi" },
  ];
  assert.equal(homeworkProblem(spoken(good)), null);
  for (const [set, reason] of [
    [spoken([{ mode: "pick", options: ["Yes", "No"], solution: "Maybe" }]), /can't make/],
    [spoken([{ mode: "order", options: ["you", "Are"], solution: "Are you Tom?" }]), /can't make/],
    [spoken([{ mode: "sing" }]), /unknown mode/],
    [spoken([{ mode: "say", sound: "nope" }]), /no sound "nope"/],
    [spoken([{ mode: "say", picture: "nope" }]), /no picture "nope"/],
    [spoken(good, { sounds: { hi: { url: "https://example.com/a.mp3", from: 1, to: 2 } }, pictures: { cup: file } }), /not a CMS file/],
    [spoken(good, { sounds: { hi: { url: file, from: 2, to: 1 } }, pictures: { cup: file } }), /start and an end/],
  ]) assert.match(homeworkProblem(set) || "", reason);
});

test("one broken document never hides the others", () => {
  const good = makeSet();
  const sets = readCmsSets([
    { _id: "homework.broken", content: "{" },
    { _id: "homework.empty", content: null },
    { _id: "homework.other-id", content: JSON.stringify(good) },
    doc(good),
  ]);
  assert.deepEqual(sets.map((s) => s.id), [good.id]);
});

test("without a token the CMS is not asked", async () => {
  await withToken("", async () => {
    const cms = createCmsHomework({ fetchImpl: () => assert.fail("asked the CMS") });
    assert.deepEqual(await cms.refresh(), []);
  });
});

test("the CMS is asked with the token, only for private published sets, once a minute", async () => {
  await withToken("secret", async () => {
    let time = 1000;
    const calls = [];
    const cms = createCmsHomework({
      now: () => time,
      fetchImpl: async (url, options) => {
        calls.push([new URL(url), options]);
        return answer([doc(makeSet())]);
      },
    });
    await Promise.all([cms.refresh(), cms.refresh()]);
    await cms.refresh();
    assert.equal(calls.length, 1, "shared and kept");
    const [url, options] = calls[0];
    assert.equal(options.headers.Authorization, "Bearer secret");
    assert.ok(!url.href.includes("secret"));
    assert.equal(url.searchParams.get("perspective"), "published");
    assert.match(url.searchParams.get("query"), /_id in path\("homework\.\*\*"\)/);
    time += 61_000;
    await cms.refresh();
    assert.equal(calls.length, 2);
  });
});

test("when the CMS fails, the last good sets stay and it is asked again later", async () => {
  await withToken("secret", async () => {
    let time = 1000;
    let up = true;
    let calls = 0;
    const cms = createCmsHomework({
      now: () => time,
      fetchImpl: async () => {
        calls += 1;
        if (!up) return { ok: false, status: 503 };
        return answer([doc(makeSet())]);
      },
    });
    await cms.refresh();
    up = false;
    time += 61_000;
    assert.equal((await cms.refresh()).length, 1);
    await cms.refresh();
    assert.equal(calls, 2, "no retry on every request");
    up = true;
    time += 31_000;
    await cms.refresh();
    assert.equal(calls, 3);
  });
});

test("CMS sets join the bundled ones in the picker, and leave when unpublished", async () => {
  const originals = { ...cmsHomework };
  const bundled = listHomeworkTemplates().length;
  let sets = [makeSet("ascend-a0-99-1"), makeSet("ascend-a0-99-2"), makeSet("general-a0-01", { title: "Corrected" })];
  cmsHomework.current = () => sets;
  cmsHomework.refresh = async () => sets;
  try {
    await refreshHomeworkTemplates();
    assert.equal(listHomeworkTemplates().length, bundled + 2, "a set with a bundled id replaces it");
    assert.equal(getHomeworkTemplate("general-a0-01").title, "Corrected");
    const listed = listHomeworkTemplates().find((t) => t.id === "ascend-a0-99-2");
    assert.deepEqual([listed.course, listed.band, listed.unit, listed.taskCount], ["ascend", "A0", 99, 5]);
    // Opening the lesson suggests the first set; opening a set's own pages suggests that one.
    assert.equal(suggestTemplateId(["resource-speexify-ascend-a0-99-lesson"]), "ascend-a0-99-1");
    assert.equal(suggestTemplateId(["resource-speexify-ascend-a0-99-lesson", "resource-speexify-ascend-a0-99-homework-2"]), "ascend-a0-99-2");
    sets = [];
    assert.equal(listHomeworkTemplates().length, bundled);
    assert.equal(getHomeworkTemplate("ascend-a0-99-1"), null);
  } finally {
    Object.assign(cmsHomework, originals);
  }
});

test("a set's id says where it sits, for any course and band", () => {
  assert.deepEqual(templatePlace({ id: "ascend-a1-1-03-2" }), { course: "ascend", band: "A1.1", unit: 3 });
  assert.deepEqual(templatePlace({ id: "journey-a0-01-3" }), { course: "journey", band: "A0", unit: 1 });
  assert.deepEqual(templatePlace({ id: "general-a1-1-10" }), { course: "general", band: "A1.1", unit: 10 });
  assert.equal(templatePlace({ id: "first-impressions-b1", level: "B1" }).course, "extra");
});
