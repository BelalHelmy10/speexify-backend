import test from "node:test";
import assert from "node:assert/strict";
import {
  contentForLearner,
  countCompletedTasks,
  getHomeworkTemplate,
  isAcceptedAnswer,
  listHomeworkTemplates,
  markAll,
  markTask,
  nextTemplateFor,
  normalizeAnswer,
  sanitizeAnswers,
  suggestTemplateId,
  taskFields,
  templatePlace,
} from "../../src/services/homeworkService.js";

test("all homework templates load with consistent tasks", () => {
  const templates = listHomeworkTemplates();
  assert.deepEqual(
    templates.map((t) => t.id).filter((id) => !id.startsWith("ascend-")),
    ["general-a0-01", "general-a0-02", "general-a0-03", "general-a0-04", "general-a0-05", "general-a0-06", "general-a0-07", "general-a0-08", "general-a0-09", "general-a0-10", "general-a0-11", "general-a0-12", "general-a1-1-01", "general-a1-1-02", "general-a1-1-03", "general-a1-1-04", "general-a1-1-05", "general-a1-1-06", "general-a1-1-07", "general-a1-1-08", "general-a1-1-09", "general-a1-1-10", "general-a1-1-11", "general-a1-1-12", "general-a1-2-01", "general-a1-2-02", "general-a1-2-03", "general-a1-2-04", "general-a1-2-05", "general-a1-2-06", "general-a1-2-07", "general-a1-2-08", "general-a1-2-09", "general-a1-2-10", "general-a1-2-11", "general-a1-2-12", "general-a2-1-01", "general-a2-1-02", "general-a2-1-03", "general-a2-1-04", "general-a2-1-05", "general-a2-1-06", "general-a2-1-07", "general-a2-1-08", "general-a2-1-09", "general-a2-1-10", "general-a2-1-11", "general-a2-1-12", "general-a2-2-01", "general-a2-2-02", "general-a2-2-03", "general-a2-2-04", "general-a2-2-05", "general-a2-2-06", "general-a2-2-07", "general-a2-2-08", "general-a2-2-09", "general-a2-2-10", "general-a2-2-11", "general-a2-2-12", "general-b1-1-01", "general-b1-1-02", "general-b1-1-03", "general-b1-1-04", "general-b1-1-05", "general-b1-1-06", "general-b1-1-07", "general-b1-1-08", "general-b1-1-09", "general-b1-1-10", "general-b1-1-11", "general-b1-1-12", "general-b1-2-01", "general-b1-2-02", "general-b1-2-03", "general-b1-2-04", "general-b1-2-05", "general-b1-2-06", "general-b1-2-07", "general-b1-2-08", "general-b1-2-09", "general-b1-2-10", "general-b1-2-11", "general-b1-2-12", "general-b2-1-01", "general-b2-1-02", "general-b2-1-03", "general-b2-1-04", "general-b2-1-05", "general-b2-1-06", "general-b2-1-07", "general-b2-1-08", "general-b2-1-09", "general-b2-1-10", "general-b2-1-11", "general-b2-1-12", "general-b2-2-01", "first-impressions-a1", "first-impressions-a2", "first-impressions-b1", "first-impressions-b2", "first-impressions-c1", "journey-a0-01-1", "journey-a0-01-2", "journey-a0-01-3"]
  );
  // Ascend grows unit by unit, always with sets 1, 2 and 3.
  const ascend = templates.map((t) => t.id).filter((id) => id.startsWith("ascend-"));
  const units = [...new Set(ascend.map((id) => id.slice(0, -2)))];
  assert.ok(units.includes("ascend-a0-01"));
  assert.deepEqual(ascend, units.flatMap((unit) => [1, 2, 3].map((set) => `${unit}-${set}`)));
  for (const summary of templates) {
    const t = getHomeworkTemplate(summary.id);
    assert.ok(t.tasks.length >= 6, `${t.id} has at least 6 tasks`);
    for (const task of t.tasks) {
      assert.ok(taskFields(task).length > 0, `${t.id} ${task.id} has fields`);
      if (task.type === "gaps") {
        for (const item of task.items) {
          const gaps = (item.text.match(/___/g) || []).length;
          assert.equal(gaps, item.answers.length, `${t.id} ${task.id} ${item.id} gap count`);
        }
      }
      if (task.type === "match") {
        const keys = new Set(task.options.map((o) => o.key));
        for (const item of task.items) for (const a of item.answer) assert.ok(keys.has(a), `${t.id} ${task.id} answer ${a} is an option`);
      }
    }
  }
});

test("normalizeAnswer forgives case, curly quotes, final punctuation and contractions", () => {
  assert.equal(normalizeAnswer("  I’m from Cairo. "), normalizeAnswer("i am from cairo"));
  assert.ok(isAcceptedAnswer("It is really hot today, isn’t it", ["It's really hot today, isn't it?"]));
  assert.ok(isAcceptedAnswer("Let us catch up later", ["Let's catch up later!"]));
  assert.ok(!isAcceptedAnswer("", ["anything"]));
  assert.ok(!isAcceptedAnswer("I'm from in Cairo.", ["I'm from Cairo."]));
});

test("a missing, extra or Arabic comma never makes a right answer wrong", () => {
  for (const given of ["Yes I do", "Yes, I do.", "Yes,I do", "yes , I do", "Yes، I do"]) {
    assert.ok(isAcceptedAnswer(given, ["Yes, I do."]), given);
  }
  assert.ok(isAcceptedAnswer("Can I have a coffee please", ["Can I have a coffee, please?"]));
  assert.ok(isAcceptedAnswer("She can swim, very well.", ["She can swim very well."]), "an extra comma");
  assert.equal(normalizeAnswer("It's 1,000 pounds."), normalizeAnswer("It's 1000 pounds"));
  assert.notEqual(normalizeAnswer("1,5"), normalizeAnswer("15"), "not a thousands comma");
  for (const wrong of ["Yes I does", "Yes do I", "No I don't", "I do", ",", "، ,"]) {
    assert.ok(!isAcceptedAnswer(wrong, ["Yes, I do."]), wrong);
  }
});

test("changing only the commas in a rewrite prompt still counts as unchanged", () => {
  const a01 = getHomeworkTemplate("general-a0-01").tasks.find((t) => t.id === "t4");
  const prompt = a01.items.find((i) => i.id === "i2").prompt;
  assert.ok(prompt.includes(","), "this prompt has a comma");
  for (const copy of [prompt.replaceAll(",", ""), prompt.replaceAll(",", "،"), `${prompt},`]) {
    assert.equal(markTask(a01, { i2: copy }).fields.i2, false, copy);
  }
  assert.equal(markTask(a01, { i2: "Yes I am" }).fields.i2, true, "fixed, without the comma");
});

test("markTask marks match, gaps and keyed rewrite tasks; open tasks return null", () => {
  const a1 = getHomeworkTemplate("first-impressions-a1");
  const [match, gaps, rewrite, writing] = a1.tasks;

  const m = markTask(match, { i1: "c", i2: "e", i3: "b" });
  assert.equal(m.fields.i1, true);
  assert.equal(m.fields.i2, true, "d|e alternatives accepted");
  assert.equal(m.fields.i3, false);
  assert.equal(m.total, 6);

  const g = markTask(gaps, { "i1.0": "am", "i2.0": "from", "i2.1": "lives" });
  assert.deepEqual([g.fields["i1.0"], g.fields["i2.0"], g.fields["i2.1"]], [true, true, false]);

  const r = markTask(rewrite, { i1: "I am from Cairo", i2: "I'm engineer." });
  assert.equal(r.fields.i1, true);
  assert.equal(r.fields.i2, false);

  assert.equal(markTask(writing, { p1: "Hi, I'm Omar" }), null);
});

test("sanitizeAnswers keeps only known fields with the right types", () => {
  const a1 = getHomeworkTemplate("first-impressions-a1");
  const clean = sanitizeAnswers(a1, {
    t1: { i1: "c", hacked: "x", i2: 5 },
    t5: { "step.0": true, "step.1": "yes", reflection: "  " },
    tX: { i1: "nope" },
  });
  assert.deepEqual(clean, { t1: { i1: "c" }, t5: { "step.0": true } });
});

test("progress counts a task only when every required field is done", () => {
  const a1 = getHomeworkTemplate("first-impressions-a1");
  const match = a1.tasks[0];
  const all = Object.fromEntries(match.items.map((i) => [i.id, "a"]));
  assert.equal(countCompletedTasks(a1, { t1: all }), 1);
  const partial = { ...all };
  delete partial.i6;
  assert.equal(countCompletedTasks(a1, { t1: partial }), 0);
  const steps = Object.fromEntries(a1.tasks[4].steps.map((_, i) => [`step.${i}`, true]));
  assert.equal(countCompletedTasks(a1, { t1: all, t5: steps }), 2, "reflection is optional");
});

test("contentForLearner removes every answer key and model answer", () => {
  for (const { id } of listHomeworkTemplates()) {
    const safe = JSON.stringify(contentForLearner(getHomeworkTemplate(id)));
    assert.ok(!safe.includes('"answer"'), `${id}: no answer fields`);
    assert.ok(!safe.includes('"answers"'), `${id}: no gap answers`);
    assert.ok(!safe.includes('"models"'), `${id}: no model answers`);
  }
  const b1 = contentForLearner(getHomeworkTemplate("first-impressions-b1"));
  assert.equal(b1.tasks[1].items[0].gapCount, 2);
  assert.deepEqual(
    b1.tasks.map((t) => t.checkable),
    [true, true, false, true, false, false],
    "match, gaps and keyed rewrite tasks are checkable"
  );
});

test("markAll totals only auto-marked tasks", () => {
  const b2 = getHomeworkTemplate("first-impressions-b2");
  const result = markAll(b2, { t1: { i1: "d" } });
  assert.deepEqual(Object.keys(result.byTask), ["t1", "t2"]);
  assert.equal(result.byTask.t1.correct, 1);
  assert.equal(result.total, 6 + 7);
});

test("suggestTemplateId matches the lesson opened in class", () => {
  assert.equal(
    suggestTemplateId([{ id: "resource-speexify-trial-b2-first-impressions-lesson" }]),
    "first-impressions-b2"
  );
  assert.equal(suggestTemplateId(["something-else"]), null);
  assert.equal(suggestTemplateId(null), null);
});

test("General A0 Unit 01 homework marks greetings, gaps, order and corrections", () => {
  const t = getHomeworkTemplate("general-a0-01");
  assert.equal(t.level, "A0");
  const [greet, gaps, order, fix] = t.tasks;
  assert.equal(markTask(greet, { i1: "a", i2: "b", i3: "c", i4: "a" }).correct, 3);
  const g = markTask(gaps, { "i1.0": "are", "i2.0": "am", "i4.0": "’re", "i6.0": "am" });
  assert.deepEqual([g.fields["i1.0"], g.fields["i2.0"], g.fields["i4.0"], g.fields["i6.0"]], [true, true, true, true]);
  assert.equal(markTask(order, { i1: "b", i2: "d", i3: "a", i4: "e", i5: "c", i6: "f" }).correct, 6);
  const f = markTask(fix, { i1: "I am from Cairo", i5: "No, I'm not.", i6: "Where you are from?" });
  assert.deepEqual([f.fields.i1, f.fields.i5, f.fields.i6], [true, true, false]);
  assert.equal(suggestTemplateId([{ id: "resource-speexify-general-a0-01-lesson" }]), "general-a0-01");
});

test("General A0 Unit 02 homework marks sounds, numbers, the clinic dialogue and corrections", () => {
  const t = getHomeworkTemplate("general-a0-02");
  const [sounds, numbers, clinic, fix] = t.tasks;
  assert.equal(markTask(sounds, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "f", i6: "g", i7: "a", i8: "b" }).correct, 8);
  const n = markTask(numbers, { "i1.0": "14", "i2.0": "eleven", "i3.0": " 20 " });
  assert.deepEqual([n.fields["i1.0"], n.fields["i2.0"], n.fields["i3.0"]], [true, false, true]);
  assert.equal(markTask(clinic, { "i6.0": "perfect" }).fields["i6.0"], true);
  const f = markTask(fix, { i3: "My surname's Adel", i6: "Yes, that is right." });
  assert.deepEqual([f.fields.i3, f.fields.i6], [true, true]);
});

test("General A0 Unit 03 homework marks family words, he/she, the reading and corrections", () => {
  const t = getHomeworkTemplate("general-a0-03");
  const [family, pronouns, reading, fix] = t.tasks;
  assert.equal(markTask(family, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(pronouns, { "i1.0": "he", "i3.0": "Her" }).correct, 1);
  assert.equal(markTask(reading, { i1: "t", i2: "f", i3: "f", i4: "t", i5: "t", i6: "t" }).correct, 6);
  const f = markTask(fix, { i1: "She's my sister", i2: "His name is Ali.", i4: "My son is ten." });
  assert.deepEqual([f.fields.i1, f.fields.i2, f.fields.i4], [true, true, true]);
});

test("General A0 Unit 04 homework marks things, a/an, plurals, have and corrections", () => {
  const t = getHomeworkTemplate("general-a0-04");
  assert.equal(t.tasks.length, 7);
  const [things, aan, plurals, have, fix] = t.tasks;
  assert.equal(markTask(things, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(aan, { "i1.0": "an", "i2.0": "a", "i6.0": "a" }).correct, 2, "an ATM, not a ATM");
  assert.equal(markTask(plurals, { "i2.0": "watches", "i5.0": "persons" }).correct, 1);
  assert.equal(markTask(have, { "i2.0": "don’t" }).fields["i2.0"], true, "curly apostrophe accepted");
  assert.equal(markTask(fix, { i3: "I do not have a car", i4: "Yes, I do." }).correct, 2);
});

test("general-a0-05 marks rooms, prepositions and there is / there are", () => {
  const t = getHomeworkTemplate("general-a0-05");
  assert.equal(t.tasks.length, 7);
  const [rooms, where, thereIs, questions, fix] = t.tasks;
  assert.equal(markTask(rooms, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(where, { "i1.0": "under", "i5.0": "Next to", "i6.0": "in" }).correct, 2, "next to is case-insensitive, the phone is on the chair");
  assert.equal(markTask(thereIs, { "i1.0": "There is", "i3.0": "There isn’t", "i5.0": "There aren't" }).correct, 2, "There aren't any needs any");
  assert.equal(markTask(questions, { i2: "Are there any shops near your home?", i6: "How many bedrooms are there" }).correct, 2);
  assert.equal(markTask(fix, { i2: "There are two bathrooms.", i6: "Yes, there is." , i3: "There aren't some chairs." }).correct, 2);
});

test("general-a0-06 marks routines, times and the third person -s", () => {
  const t = getHomeworkTemplate("general-a0-06");
  assert.equal(t.tasks.length, 7);
  const [activities, times, iOrShe, questions, fix] = t.tasks;
  assert.equal(markTask(activities, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(times, { "i1.0": "half past six", "i2.0": "a quarter past eight", "i6.0": "ten and a half" }).correct, 2, "not ten and a half");
  assert.equal(markTask(iOrShe, { "i1.0": "get up", "i2.0": "get up", "i5.0": "watches", "i7.0": "doesn’t work" }).correct, 3, "my brother gets up, with -s");
  assert.equal(markTask(questions, { i1: "Do you get up early", i2: "What time you start work?" }).correct, 1);
  assert.equal(markTask(fix, { i3: "She gets up at six.", i6: "It is half past seven", i5: "He watchs TV every evening." }).correct, 2);
});

test("general-a0-07 marks food words, likes and polite café orders", () => {
  const t = getHomeworkTemplate("general-a0-07");
  assert.equal(t.tasks.length, 7);
  const [food, likes, cafe, polite, fix] = t.tasks;
  assert.equal(markTask(food, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(likes, { "i1.0": "love", "i5.0": "like", "i6.0": "doesn’t like" }).correct, 2, "my sister likes, with -s");
  assert.equal(markTask(cafe, { "i1.0": "help", "i2.0": "can i have", "i6.0": "check" }).correct, 2);
  assert.equal(markTask(polite, { i3: "Can I have a bottle of water, please?", i1: "I want a coffee, please." }).correct, 1);
  assert.equal(markTask(fix, { i1: "I like coffee very much.", i6: "Tea, please.", i3: "I no like milk." }).correct, 2);
});

test("general-a0-08 marks places, positions and directions", () => {
  const t = getHomeworkTemplate("general-a0-08");
  assert.equal(t.tasks.length, 7);
  const [places, positions, thereIs, way, fix] = t.tasks;
  assert.equal(markTask(places, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(positions, { i1: "a", i2: "b", i4: "c" }).correct, 2, "where two streets meet is on the corner");
  assert.equal(markTask(thereIs, { "i1.0": "Is", "i3.0": "isn’t", "i4.0": "Is" }).correct, 2, "Are there any shops");
  assert.equal(markTask(way, { "i3.0": "straight", "i4.0": "Left", "i5.0": "left" }).correct, 2, "the arrow points right");
  assert.equal(markTask(fix, { i2: "It's in front of the cinema.", i3: "It's opposite of the school.", i5: "Are there any shops near here" }).correct, 2);
});

test("general-a0-09 marks clothes, prices and this / these", () => {
  const t = getHomeworkTemplate("general-a0-09");
  assert.equal(t.tasks.length, 7);
  const [clothes, prices, thisThese, shop, fix] = t.tasks;
  assert.equal(markTask(clothes, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(prices, { "i1.0": "thirty pounds", "i2.0": "thirty pounds", "i5.0": "two hundred and fifty pounds" }).correct, 2, "13 is thirteen");
  assert.equal(markTask(thisThese, { "i1.0": "is", "i2.0": "this", "i4.0": "They’re" }).correct, 2, "these shoes");
  assert.equal(markTask(shop, { "i3.0": "try it on", "i6.0": "cash" }).correct, 1, "trousers are plural: try them on");
  assert.equal(markTask(fix, { i1: "How much is this bag?", i4: "Can I try?", i6: "Thirty pounds" }).correct, 2);
});

test("general-a0-10 marks transport, the departures board and ticket questions", () => {
  const t = getHomeworkTemplate("general-a0-10");
  assert.equal(t.tasks.length, 7);
  const [transport, getThere, board, ticket, fix] = t.tasks;
  assert.equal(markTask(transport, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(getThere, { "i1.0": "by", "i2.0": "by", "i5.0": "takes" }).correct, 2, "on foot, not by foot");
  assert.equal(markTask(board, { "i1.0": "9:45", "i2.0": "3", "i3.0": "port said", "i5.0": "Aswan" }).correct, 3, "platform six is Tanta");
  assert.equal(markTask(ticket, { "i1.0": "return", "i3.0": "next", "i6.0": "Thanks" }).correct, 2);
  assert.equal(markTask(fix, { i1: "I go by metro.", i3: "I walk", i6: "I go to work by the car." }).correct, 2);
});

test("general-a0-11 marks weather words, clothes and the present continuous", () => {
  const t = getHomeworkTemplate("general-a0-11");
  assert.equal(t.tasks.length, 7);
  const [weather, words, clothes, now, fix] = t.tasks;
  assert.equal(markTask(weather, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(words, { "i1.0": "sunny", "i2.0": "rain", "i3.0": "cloudy" }).correct, 2, "rain must become raining");
  assert.equal(markTask(clothes, { i4: "d", i5: "e" }).correct, 2);
  assert.equal(markTask(now, { "i1.0": "am wearing", "i4.0": "are", "i4.1": "doing", "i6.0": "Is", "i6.1": "sleep" }).correct, 4, "each gap counts; sleep needs -ing");
  assert.equal(markTask(fix, { i1: "I'm wearing a jacket.", i3: "The weather is sun.", i6: "It is very hot today" }).correct, 2);
});

test("general-a0-12 marks the body, illness and asking for help", () => {
  const t = getHomeworkTemplate("general-a0-12");
  assert.equal(t.tasks.length, 7);
  const [body, wrong, feel, advice, fix] = t.tasks;
  assert.equal(markTask(body, { "i1.0": "head", "i2.0": "eyes", "i8.0": "foots" }).correct, 2, "feet, not foots");
  assert.equal(markTask(wrong, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(feel, { "i4.0": "hurts", "i5.0": "hurts", "i2.0": "don’t feel" }).correct, 2, "my eyes hurt, no -s");
  assert.equal(markTask(advice, { "i1.0": "take", "i4.0": "Go" }).correct, 2);
  assert.equal(markTask(fix, { i1: "I have a headache.", i2: "My head is hurt.", i4: "Can you help me" }).correct, 2);
});

test("general-a1-1-01 marks feelings, nationalities, be and small talk", () => {
  const t = getHomeworkTemplate("general-a1-1-01");
  assert.equal(t.tasks.length, 7);
  const [feelings, nationalities, be, smallTalk, fix] = t.tasks;
  assert.equal(markTask(feelings, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(nationalities, { "i1.0": "Egyptian", "i3.0": "English", "i6.0": "french" }).correct, 2, "the UK is British");
  assert.equal(markTask(be, { "i3.0": "Are", "i3.1": "aren’t", "i5.0": "Is", "i5.1": "is", "i1.0": "is" }).correct, 4, "I'm, not I is");
  assert.equal(markTask(smallTalk, { i1: "c", i2: "a", i3: "f", i6: "b" }).correct, 3);
  assert.equal(markTask(fix, { i1: "We're from Egypt.", i3: "Where you are from?", i6: "Nice to meet you too" }).correct, 2);
});

test("couldn't, wouldn't, shouldn't, hadn't and mustn't match their full forms", () => {
  for (const verb of ["could", "would", "should", "had", "must"]) {
    const gaps = { type: "gaps", items: [{ id: "i1", answers: [[`${verb}n't`]] }, { id: "i2", answers: [[`${verb} not`]] }] };
    assert.equal(markTask(gaps, { "i1.0": `${verb} not`, "i2.0": `${verb}n’t` }).correct, 2, verb);
    assert.equal(markTask(gaps, { "i1.0": verb, "i2.0": verb }).correct, 0, `${verb} is the opposite`);
  }
  const rewrite = { type: "rewrite", items: [{ id: "i1", prompt: "She didn't could drive.", answer: ["She couldn't drive."] }] };
  assert.equal(markTask(rewrite, { i1: "She could not drive" }).correct, 1);
  assert.equal(markTask(rewrite, { i1: "She did not could drive." }).correct, 0);
  const longForm = { type: "rewrite", items: [{ id: "i1", prompt: "I couldn't swim.", answer: ["I could not swim."] }] };
  assert.equal(markTask(longForm, { i1: "I couldn't swim" }).correct, 0, "copied from the prompt");
  assert.notEqual(normalizeAnswer("I'd like to learn."), normalizeAnswer("I had like to learn."));
});

test("a rewrite answer copied unchanged from the prompt is wrong, even if only a contraction differs", () => {
  const a01 = getHomeworkTemplate("general-a0-01").tasks.find((t) => t.id === "t4");
  const prompt = a01.items.find((i) => i.id === "i2").prompt;
  assert.equal(markTask(a01, { i2: prompt }).fields.i2, false, "unchanged prompt");
  assert.equal(markTask(a01, { i2: "Yes, I am." }).fields.i2, true, "the fixed sentence");
  const a05 = getHomeworkTemplate("general-a0-05").tasks.find((t) => t.id === "t5");
  assert.equal(markTask(a05, { i6: "Is there a balcony? — Yes, there's." }).fields.i6, false);
  assert.equal(markTask(a05, { i6: "Yes, there is." }).fields.i6, true);
});

test("general-a1-1-02 marks family words, possessives and object pronouns", () => {
  const t = getHomeworkTemplate("general-a1-1-02");
  assert.equal(t.tasks.length, 7);
  const [family, possessive, apostrophe, pronouns, fix] = t.tasks;
  assert.equal(markTask(family, { "i1.0": "aunt", "i4.0": "niece", "i5.0": "niece" }).correct, 2, "a sister's son is a nephew");
  assert.equal(markTask(possessive, { "i3.0": "her", "i4.0": "her" }).correct, 1, "Omar loves his job");
  assert.equal(markTask(apostrophe, { i1: "Dina's husband", i5: "my parents's flat", i6: "the children's school" }).correct, 2);
  assert.equal(markTask(pronouns, { "i1.0": "them", "i2.0": "he", "i6.0": "her" }).correct, 2, "likes him, not he");
  assert.equal(markTask(fix, { i1: "I like her.", i2: "This is the car of my father.", i5: "Omar and his wife live in Giza" }).correct, 2);
});

test("general-a1-1-03 marks jobs and the present simple with he / she", () => {
  const t = getHomeworkTemplate("general-a1-1-03");
  assert.equal(t.tasks.length, 7);
  const [jobs, verbs, questions, short, fix] = t.tasks;
  assert.equal(markTask(jobs, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(verbs, { "i1.0": "works", "i2.0": "teachs", "i3.0": "doesn’t like" }).correct, 2, "teaches, not teachs");
  assert.equal(markTask(questions, { i1: "What does she do?", i3: "Does she likes her job?" }).correct, 1);
  assert.equal(markTask(short, { "i3.0": "doesn't", "i4.0": "doesn't", "i5.0": "is" }).correct, 2, "they don't");
  assert.equal(markTask(fix, { i1: "What does she do", i4: "He don't like his job.", i6: "She works in a hotel." }).correct, 2);
});

test("general-a1-1-04 marks home words, this / these, positions and a lot of / many / much", () => {
  const t = getHomeworkTemplate("general-a1-1-04");
  assert.equal(t.tasks.length, 7);
  const [home, demonstratives, where, area, fix] = t.tasks;
  assert.equal(markTask(home, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(demonstratives, { "i1.0": "This", "i2.0": "These", "i3.0": "These" }).correct, 2, "far + two = those");
  assert.equal(markTask(where, { "i1.0": "above", "i2.0": "below", "i5.0": "next to" }).correct, 2, "the window is between");
  assert.equal(markTask(area, { "i4.0": "a lot of", "i5.0": "much", "i6.0": "much" }).correct, 2, "not many parks");
  assert.equal(markTask(fix, { i1: "These keys are for the door.", i4: "There are a lot of traffic.", i6: "My area is very safe" }).correct, 2);
});

test("general-a1-1-05 marks food words, a / an / some / any, much / many and ordering", () => {
  const t = getHomeworkTemplate("general-a1-1-05");
  assert.equal(t.tasks.length, 7);
  const [food, articles, muchMany, restaurant, fix] = t.tasks;
  assert.equal(markTask(food, { i1: "a", i2: "b", i3: "c", i4: "d", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(articles, { "i1.0": "an", "i2.0": "some", "i4.0": "some" }).correct, 2, "there aren't any eggs");
  assert.equal(markTask(muchMany, { "i1.0": "much", "i2.0": "much", "i3.0": "much" }).correct, 2, "how many potatoes");
  assert.equal(markTask(restaurant, { "i1.0": "reservation", "i4.0": "Can", "i6.0": "bill" }).correct, 3);
  assert.equal(markTask(fix, { i1: "I'd like some bread, please.", i2: "Is there any eggs?", i6: "How much is the soup?" }).correct, 2);
});

test("general-a1-1-06 marks free-time words, play / go / do, like + -ing and can / can't", () => {
  const t = getHomeworkTemplate("general-a1-1-06");
  assert.equal(t.tasks.length, 7);
  const [words, verbs, ing, can, fix] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "d", i3: "a", i4: "f", i5: "c", i6: "e" }).correct, 6);
  assert.equal(markTask(verbs, { "i1.0": "do", "i2.0": "play", "i3.0": "do", "i4.0": "play", "i5.0": "do", "i6.0": "go" }).correct, 5, "go shopping");
  assert.equal(markTask(ing, { "i1.0": "swiming", "i2.0": "danceing", "i3.0": "Cooking", "i4.0": "running", "i5.0": "taking", "i6.0": "playing" }).correct, 4, "swimming and dancing");
  assert.equal(markTask(can, { "i1.0": "can", "i2.0": "cannot", "i3.0": "can’t", "i4.0": "can't", "i5.0": "can't", "i6.0": "can" }).correct, 5, "a singer can sing");
  assert.equal(markTask(fix, { i1: "I like to play football.", i2: "She cans swim.", i3: "can you drive", i4: "I like music very much.", i5: "He can sings.", i6: "They go swimming on Fridays." }).correct, 4);
});

test("general-a1-1-07 marks gifts, this / that / these / those, one / ones and opinions", () => {
  const t = getHomeworkTemplate("general-a1-1-07");
  assert.equal(t.tasks.length, 7);
  const [gifts, demonstratives, ones, opinions, fix] = t.tasks;
  assert.equal(markTask(gifts, { i1: "c", i2: "e", i3: "d", i4: "f", i5: "a", i6: "b" }).correct, 6);
  assert.equal(markTask(demonstratives, { "i1.0": "this", "i2.0": "those", "i3.0": "this", "i4.0": "That", "i5.0": "these", "i6.0": "that" }).correct, 5, "these two mugs");
  assert.equal(markTask(ones, { "i1.0": "one", "i2.0": "ones", "i3.0": "one", "i4.0": "one", "i5.0": "one", "i6.0": "ones" }).correct, 5, "small ones");
  assert.equal(markTask(opinions, { "i1.0": "of", "i2.0": "think", "i3.0": "very", "i4.0": "too", "i5.0": "agree", "i6.0": "don’t" }).correct, 4, "too expensive, very beautiful");
  assert.equal(markTask(fix, { i1: "How much is this mug?", i2: "look at those lanterns", i3: "I like the blues ones.", i4: "I think it is beautiful.", i5: "It's too much expensive.", i6: "What do you think about this bag?" }).correct, 4);
  assert.equal(markTask(fix, { i5: "It's very expensive." }).correct, 0, "very and too are different");
});

test("general-a1-1-08 marks things to do, can / can't on signs, polite phrases and directions", () => {
  const t = getHomeworkTemplate("general-a1-1-08");
  assert.equal(t.tasks.length, 7);
  const [things, signs, polite, directions, fix] = t.tasks;
  assert.equal(markTask(things, { i1: "f", i2: "b", i3: "e", i4: "c", i5: "a", i6: "d" }).correct, 6);
  assert.equal(markTask(signs, { "i1.0": "can’t", "i2.0": "can", "i3.0": "can", "i4.0": "Can", "i5.0": "cannot", "i6.0": "can't" }).correct, 4, "can and can't are different");
  assert.equal(markTask(polite, { "i1.0": "can", "i2.0": "course", "i3.0": "where", "i4.0": "ahead", "i5.0": "can't", "i6.0": "can't" }).correct, 5, "I'm sorry");
  assert.equal(markTask(directions, { "i1.0": "past", "i2.0": "cross", "i3.0": "lights", "i4.0": "two", "i5.0": "left", "i6.0": "about" }).correct, 5, "the second street");
  assert.equal(markTask(fix, { i1: "can I park here", i2: "Where I can change money?", i3: "You cannot take photos here.", i4: "Go past the bank.", i5: "Take the 2nd street on the left.", i6: "Turn to right at the lights." }).correct, 4);
});

test("general-a1-1-09 marks travel words, travel questions, need / need to and hotel English", () => {
  const t = getHomeworkTemplate("general-a1-1-09");
  assert.equal(t.tasks.length, 7);
  const [words, questions, need, reception, fix] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "c", i3: "d", i4: "b", i5: "a", i6: "e" }).correct, 6);
  assert.equal(markTask(questions, { "i1.0": "time", "i2.0": "which", "i3.0": "long", "i4.0": "much", "i5.0": "does", "i6.0": "how" }).correct, 5, "how many bags");
  assert.equal(markTask(need, { "i1.0": "need to", "i2.0": "need to", "i3.0": "needs", "i4.0": "needs", "i5.0": "need", "i6.0": "Need to" }).correct, 4, "need a taxi, needs to get up");
  assert.equal(markTask(reception, { "i1.0": "booking", "i2.0": "single", "i3.0": "include", "i4.0": "card", "i5.0": "Can", "i6.0": "course" }).correct, 5, "is breakfast included");
  assert.equal(markTask(fix, { i1: "what time does the flight leave", i2: "How many bags can I take?", i3: "I need check in.", i4: "She needs to a taxi.", i5: "Is breakfast included?", i6: "Could you help me?" }).correct, 4);
});

test("general-a1-1-10 marks habits, advice, how often and more / less", () => {
  const t = getHomeworkTemplate("general-a1-1-10");
  assert.equal(t.tasks.length, 7);
  const [habits, advice, often, moreLess, fix] = t.tasks;
  assert.equal(markTask(habits, { i1: "d", i2: "b", i3: "a", i4: "e", i5: "c", i6: "f" }).correct, 6);
  assert.equal(markTask(advice, { "i1.0": "drink", "i2.0": "Do not", "i3.0": "to", "i4.0": "to", "i5.0": "Take", "i6.0": "be" }).correct, 5, "try not to work late");
  assert.equal(markTask(often, { "i1.0": "often", "i2.0": "one", "i3.0": "twice", "i4.0": "times", "i5.0": "every", "i6.0": "a" }).correct, 5, "once a week");
  assert.equal(markTask(moreLess, { "i1.0": "more", "i2.0": "less", "i3.0": "More", "i4.0": "more", "i5.0": "more", "i6.0": "less" }).correct, 5, "less sugar");
  assert.equal(markTask(fix, { i1: "never eat late at night", i2: "Don't to sit all day.", i3: "Try to go for a walk.", i4: "I swim two times a week.", i5: "How often you walk?", i6: "Always be active." }).correct, 4);
});

test("general-a1-1-11 marks online words, dates, in / on / at and invitations", () => {
  const t = getHomeworkTemplate("general-a1-1-11");
  assert.equal(t.tasks.length, 7);
  const [words, dates, prepositions, invitation, fix] = t.tasks;
  assert.equal(markTask(words, { i1: "d", i2: "c", i3: "f", i4: "a", i5: "b", i6: "e" }).correct, 6);
  assert.equal(markTask(dates, { "i1.0": "First", "i2.0": "two", "i3.0": "third", "i4.0": "fiveth", "i5.0": "twelfth", "i6.0": "twentieth" }).correct, 4, "second and fifth");
  assert.equal(markTask(prepositions, { "i1.0": "on", "i2.0": "in", "i3.0": "at", "i4.0": "at", "i5.0": "in", "i6.0": "at" }).correct, 5, "on Thursday");
  assert.equal(markTask(invitation, { "i1.0": "free", "i2.0": "come", "i3.0": "love", "i4.0": "busy", "i5.0": "busy", "i6.0": "Let’s" }).correct, 5, "I'm sorry");
  assert.equal(markTask(fix, { i1: "What is the date today?", i2: "It's the 5th of June.", i3: "My birthday is on the third of April", i4: "Would you like come to my party?", i5: "yes I would love to", i6: "Let's to meet at six." }).correct, 4);
  for (const answer of ["My birthday is on 3 April.", "My birthday is on 3rd April.", "My birthday is on April 3rd."]) {
    assert.equal(markTask(fix, { i3: answer }).correct, 1, answer);
  }
});

test("general-a1-1-12 marks goals, want to / would like to and the A1.1 review", () => {
  const t = getHomeworkTemplate("general-a1-1-12");
  assert.equal(t.tasks.length, 7);
  const [goals, want, review1, review2, fix, writing] = t.tasks;
  assert.equal(markTask(goals, { i1: "d", i2: "b", i3: "f", i4: "a", i5: "e", i6: "c" }).correct, 6);
  assert.equal(markTask(want, { "i1.0": "want", "i2.0": "want", "i3.0": "I’d", "i4.0": "would", "i5.0": "do not", "i6.0": "to" }).correct, 5, "my sister wants");
  assert.equal(markTask(want, { "i3.0": "I would" }).correct, 1);
  assert.equal(markTask(review1, { "i1.0": "are", "i2.0": "her", "i3.0": "does not", "i4.0": "those", "i5.0": "any", "i6.0": "any" }).correct, 5, "how much sugar");
  assert.equal(markTask(review2, { "i1.0": "swimming", "i2.0": "one", "i3.0": "can", "i4.0": "to", "i5.0": "once", "i6.0": "to" }).correct, 5, "on 9 March");
  assert.equal(markTask(fix, { i1: "I want learn English.", i2: "she wants to travel", i3: "I would like to learn to drive.", i4: "He can swim.", i5: "How much bag do you have?", i6: "My birthday is on the 5th of May." }).correct, 4);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
  assert.equal(markTask(writing, { p1: "Hello, everyone." }), null, "the trainer marks the presentation");
});

test("general-a1-2-01 marks weekend activities, was / were, regular past verbs and did / didn't", () => {
  const t = getHomeworkTemplate("general-a1-2-01");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 01");
  assert.equal(t.tasks.length, 7);
  const [activities, be, past, did, fix] = t.tasks;
  assert.equal(markTask(activities, { i1: "f", i2: "c", i3: "b", i4: "e", i5: "a", i6: "d" }).correct, 6);
  assert.equal(markTask(be, { "i1.0": "was", "i2.0": "was", "i3.0": "was not", "i4.0": "weren’t", "i5.0": "were", "i6.0": "Was" }).correct, 5, "my parents were");
  assert.equal(markTask(past, { "i1.0": "watched", "i2.0": "studyed", "i3.0": "Cleaned", "i4.0": "inviteed", "i5.0": "stoped", "i6.0": "tried" }).correct, 3, "studied, invited, stopped");
  assert.equal(markTask(did, { "i1.0": "did", "i2.0": "did not", "i3.0": "did", "i4.0": "visited", "i5.0": "call", "i6.0": "finished" }).correct, 5, "did they visit");
  assert.equal(markTask(fix, { i1: "I was at home last night", i2: "We were very tired.", i3: "Yesterday I worked late", i4: "She studyed for her test.", i5: "I did not watch the match.", i6: "Did you cooked dinner" }).correct, 4);
  assert.equal(markTask(fix, { i3: "Yesterday I work late." }).correct, 0, "unchanged apart from the comma");
});

test("general-a1-2-02 marks special days, irregular past verbs, did / didn't and dates", () => {
  const t = getHomeworkTemplate("general-a1-2-02");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 02");
  assert.equal(t.tasks.length, 7);
  const [days, past, did, dates, fix, writing] = t.tasks;
  assert.equal(markTask(days, { i1: "e", i2: "f", i3: "b", i4: "a", i5: "d", i6: "c" }).correct, 6);
  assert.equal(markTask(past, { "i1.0": "goed", "i2.0": "made", "i3.0": "Wore", "i4.0": "eat", "i5.0": "gave", "i6.0": "seen" }).correct, 3, "went, ate, saw");
  assert.equal(markTask(did, { "i1.0": "did", "i2.0": "had", "i3.0": "did not", "i4.0": "got", "i5.0": "came", "i6.0": "ate" }).correct, 4, "did + get, did + eat");
  assert.equal(markTask(dates, { "i1.0": "born", "i2.0": "in", "i3.0": "on", "i4.0": "ago", "i5.0": "last", "i6.0": "second" }).correct, 4, "on 10 June, in 2018");
  assert.equal(markTask(fix, { i1: "I went to a wedding", i2: "We did not go home.", i3: "Did you had fun?", i4: "she bought a cake", i5: "Two years ago I saw him.", i6: "They got married at 2018." }).correct, 4);
  assert.equal(markTask(fix, { i5: "I saw him before two years." }).correct, 0, "two years ago");
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-03 marks personality words, What's she like?, life verbs and life stories", () => {
  const t = getHomeworkTemplate("general-a1-2-03");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 03");
  assert.equal(t.tasks.length, 7);
  const [personality, like, past, story, fix, writing] = t.tasks;
  assert.equal(markTask(personality, { i1: "e", i2: "f", i3: "a", i4: "c", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(like, { "i1.0": "What is", "i2.0": "is", "i3.0": "like", "i4.0": "A", "i5.0": "kinds", "i6.0": "person" }).correct, 4, "what does she like, kind people");
  assert.equal(markTask(past, { "i1.0": "growed", "i2.0": "left", "i3.0": "Met", "i4.0": "become", "i5.0": "got", "i6.0": "moved" }).correct, 4, "grew, became");
  assert.equal(markTask(story, { "i1.0": "born", "i2.0": "at", "i3.0": "when", "i4.0": "later", "i5.0": "was", "i6.0": "now" }).correct, 5, "in Cairo");
  assert.equal(markTask(fix, { i1: "He is a brave man", i2: "They are kind people.", i3: "How is your sister?", i4: "We moved when I was ten", i5: "He was graduated in 2015", i6: "they met at work" }).correct, 4);
  for (const answer of ["When I was ten we moved.", "When I was ten years old, we moved."]) {
    assert.equal(markTask(fix, { i4: answer }).correct, 1, answer);
  }
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-04 marks skills, can / could, verbs with to and learning words", () => {
  const t = getHomeworkTemplate("general-a1-2-04");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 04");
  assert.equal(t.tasks.length, 7);
  const [skills, can, verbs, words, fix, writing] = t.tasks;
  assert.equal(markTask(skills, { i1: "e", i2: "f", i3: "a", i4: "b", i5: "d", i6: "c" }).correct, 6);
  assert.equal(markTask(can, { "i1.0": "can", "i2.0": "can", "i3.0": "could not", "i4.0": "cannot", "i5.0": "could", "i6.0": "Could" }).correct, 4, "he could read, can you bake");
  assert.equal(markTask(verbs, { "i1.0": "hope", "i2.0": "decide", "i3.0": "need", "i4.0": "to", "i5.0": "would", "i6.0": "practise" }).correct, 4, "decided, needs");
  assert.equal(markTask(words, { "i1.0": "lesson", "i2.0": "course", "i3.0": "Mistakes", "i4.0": "taught", "i5.0": "better", "i6.0": "passed" }).correct, 4, "course and lesson");
  assert.equal(markTask(fix, { i1: "At six I could swim", i2: "She could not drive.", i3: "could you read at five", i4: "I hope learn English", i5: "He decided to learn the piano", i6: "My aunt teached me to bake." }).correct, 4);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-05 marks plans, going to, future time phrases and invitations", () => {
  const t = getHomeworkTemplate("general-a1-2-05");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 05");
  assert.equal(t.tasks.length, 7);
  const [plans, goingTo, when, phrases, fix, writing] = t.tasks;
  assert.equal(markTask(plans, { i1: "c", i2: "e", i3: "b", i4: "a", i5: "f", i6: "d" }).correct, 6);
  assert.equal(markTask(goingTo, { "i1.0": "am", "i2.0": "are", "i3.0": "going", "i4.0": "are not", "i5.0": "are", "i6.0": "too" }).correct, 4, "my sister is, going to");
  assert.equal(markTask(when, { "i1.0": "Tomorrow", "i2.0": "after", "i3.0": "next", "i4.0": "tonight", "i5.0": "next", "i6.0": "evening" }).correct, 4, "in two weeks, this weekend");
  assert.equal(markTask(phrases, { "i1.0": "like", "i2.0": "cannot", "i3.0": "do not", "i4.0": "about", "i5.0": "idea", "i6.0": "take" }).correct, 5, "I'd love to");
  assert.equal(markTask(fix, { i1: "I am going to cook dinner", i2: "She's going to works late", i3: "We're not going to go", i4: "why don't we go out", i5: "How about to go to the beach?", i6: "In two days I'm going to travel" }).correct, 4);
  assert.equal(markTask(fix, { i3: "We are not going to go." }).correct, 1);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-06 marks holiday activities, travel verbs, trip questions and was / were / did", () => {
  const t = getHomeworkTemplate("general-a1-2-06");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 06");
  assert.equal(t.tasks.length, 7);
  const [activities, verbs, questions, wasDid, fix, writing] = t.tasks;
  assert.equal(markTask(activities, { i1: "c", i2: "d", i3: "b", i4: "a", i5: "f", i6: "e" }).correct, 6);
  assert.equal(markTask(verbs, { "i1.0": "flew", "i2.0": "drived", "i3.0": "rode", "i4.0": "slept", "i5.0": "sended", "i6.0": "spent" }).correct, 4, "drove, sent");
  assert.equal(markTask(questions, { "i1.0": "Where", "i2.0": "who", "i3.0": "How", "i4.0": "Where", "i5.0": "What", "i6.0": "did" }).correct, 5, "When did you go? Last August.");
  assert.equal(markTask(wasDid, { "i1.0": "was", "i2.0": "was", "i3.0": "was not", "i4.0": "did not", "i5.0": "did", "i6.0": "did" }).correct, 5, "the beaches were");
  assert.equal(markTask(fix, { i1: "Where did you go last summer", i2: "How did you got there?", i3: "We flew to Aswan.", i4: "Did you swim in the sea?", i5: "Was the people friendly?", i6: "We spent a week there" }).correct, 4);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-07 marks service places, Can I / Could you, phone words and phone phrases", () => {
  const t = getHomeworkTemplate("general-a1-2-07");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 07");
  assert.equal(t.tasks.length, 7);
  const [places, requests, phone, call, fix, writing] = t.tasks;
  assert.equal(markTask(places, { i1: "d", i2: "f", i3: "e", i4: "c", i5: "b", i6: "a" }).correct, 6);
  assert.equal(markTask(requests, { "i1.0": "Can I", "i2.0": "Can you", "i3.0": "Have you got", "i4.0": "Have you got", "i5.0": "Could you", "i6.0": "could you" }).correct, 4, "do you sell, can I try it on");
  assert.equal(markTask(phone, { "i1.0": "press", "i2.0": "leave", "i3.0": "hold", "i4.0": "back", "i5.0": "appointment", "i6.0": "call" }).correct, 6);
  assert.equal(markTask(call, { "i1.0": "speaking", "i2.0": "calling", "i3.0": "wait", "i4.0": "say", "i5.0": "that is", "i6.0": "help" }).correct, 5, "thank you for waiting");
  assert.equal(markTask(fix, { i1: "Could you help me", i2: "Can I paying by card?", i3: "Do you have this in blue?", i4: "I'm calling to ask about the price.", i5: "Could you hold on a minute?", i6: "I'd like to make an appointment." }).correct, 5);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-08 marks everyday problems, apologies, should and offers", () => {
  const t = getHomeworkTemplate("general-a1-2-08");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 08");
  assert.equal(t.tasks.length, 7);
  const [problems, sorry, should, offers, fix, writing] = t.tasks;
  assert.equal(markTask(problems, { i1: "f", i2: "c", i3: "e", i4: "a", i5: "d", i6: "b" }).correct, 6);
  assert.equal(markTask(sorry, { "i1.0": "late", "i2.0": "so", "i3.0": "all right", "i4.0": "problem", "i5.0": "worry", "i6.0": "really" }).correct, 6, "really and so both fit");
  assert.equal(markTask(should, { "i1.0": "should", "i2.0": "should", "i3.0": "should", "i4.0": "should not", "i5.0": "should", "i6.0": "should" }).correct, 5, "it's late: you shouldn't drink coffee");
  assert.equal(markTask(offers, { "i1.0": "Shall I", "i2.0": "I will", "i3.0": "I'll", "i4.0": "shall i", "i5.0": "Why don't you", "i6.0": "Why you don't" }).correct, 5);
  assert.equal(markTask(fix, { i1: "You should call the bank", i2: "Let me help you with your bag.", i3: "Shall I to open the window?", i4: "Why don't you restart it?", i5: "I am sorry I am late.", i6: "You should not wait." }).correct, 5);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-09 marks kinds of film, -ed / -ing adjectives, opinions and object pronouns", () => {
  const t = getHomeworkTemplate("general-a1-2-09");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 09");
  assert.equal(t.tasks.length, 7);
  const [films, edIng, opinions, talk, fix, writing] = t.tasks;
  assert.equal(markTask(films, { i1: "d", i2: "c", i3: "f", i4: "e", i5: "a", i6: "b" }).correct, 6);
  assert.equal(markTask(edIng, { "i1.0": "boring", "i2.0": "boring", "i3.0": "interested", "i4.0": "interesting", "i5.0": "excited", "i6.0": "excited" }).correct, 4, "I'm bored; the match was exciting");
  assert.equal(markTask(opinions, { "i1.0": "funny", "i2.0": "scary", "i3.0": "sad", "i4.0": "beautiful", "i5.0": "awful", "i6.0": "great" }).correct, 6);
  assert.equal(markTask(talk, { "i1.0": "kind", "i2.0": "about", "i3.0": "should", "i4.0": "they", "i5.0": "it", "i6.0": "her" }).correct, 5, "I don't like them");
  assert.equal(markTask(fix, { i1: "I am bored in this film.", i2: "The match was very excited.", i3: "I'm interested in jazz", i4: "I love him.", i5: "Horror films? I don't like them.", i6: "It's about a little robot." }).correct, 5);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-10 marks feelings, because / so, friendship words and support phrases", () => {
  const t = getHomeworkTemplate("general-a1-2-10");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 10");
  assert.equal(t.tasks.length, 7);
  const [feelings, becauseSo, friends, help, fix, writing] = t.tasks;
  assert.equal(markTask(feelings, { i1: "d", i2: "e", i3: "b", i4: "a", i5: "c", i6: "f" }).correct, 6);
  assert.equal(markTask(becauseSo, { "i1.0": "so", "i2.0": "because", "i3.0": "so", "i4.0": "so", "i5.0": "because", "i6.0": "so" }).correct, 5, "I'm thirsty because it's hot");
  assert.equal(markTask(friends, { "i1.0": "best", "i2.0": "get", "i3.0": "common", "i4.0": "made", "i5.0": "keep", "i6.0": "meet" }).correct, 6);
  assert.equal(markTask(help, { "i1.0": "okay", "i2.0": "matter", "i3.0": "hear", "i4.0": "worry", "i5.0": "do", "i6.0": "do" }).correct, 5, "Why don't we…?");
  assert.equal(markTask(fix, { i1: "I am hungry.", i2: "She looks happily.", i3: "He's nervous because he has an exam", i4: "Don't worry.", i5: "We get on very well.", i6: "I am sorry to hear that." }).correct, 5);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-11 marks places in nature, comparatives, superlatives and than / the / more / most", () => {
  const t = getHomeworkTemplate("general-a1-2-11");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 11");
  assert.equal(t.tasks.length, 7);
  const [places, comparatives, superlatives, words, fix, writing] = t.tasks;
  assert.equal(places.items.length, 6);
  assert.equal(markTask(places, { i1: "c", i2: "e", i3: "f", i4: "a", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(comparatives, { "i1.0": "bigger", "i2.0": "warmer", "i3.0": "more quiet", "i4.0": "colder", "i5.0": "more difficult", "i6.0": "gooder" }).correct, 4, "quieter; better");
  assert.equal(markTask(superlatives, { "i1.0": "the highest", "i2.0": "the biggest", "i3.0": "the quietest", "i4.0": "the most beautiful", "i5.0": "the worst", "i6.0": "hottest" }).correct, 5, "the hottest needs the");
  assert.equal(markTask(words, { "i1.0": "than", "i2.0": "the", "i3.0": "more", "i4.0": "most", "i5.0": "better", "i6.0": "best" }).correct, 6);
  assert.equal(markTask(fix, { i1: "The Nile is longer than the Thames", i2: "Dahab is hoter than Alexandria.", i3: "Everest is the highest mountain in the world.", i4: "Siwa is quieter than Cairo.", i5: "It is the biggest desert in Africa.", i6: "This is the most beautiful place in Egypt." }).correct, 5);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a1-2-12 marks community words, phrasal verbs, will / going to and suggestions", () => {
  const t = getHomeworkTemplate("general-a1-2-12");
  assert.equal(t.topic, "Speexify General · A1.2 · Unit 12");
  assert.equal(t.tasks.length, 7);
  const [community, phrasal, future, suggest, fix, writing] = t.tasks;
  assert.equal(markTask(community, { i1: "e", i2: "f", i3: "a", i4: "c", i5: "d", i6: "b" }).correct, 6);
  assert.equal(markTask(phrasal, { "i1.0": "up", "i2.0": "after", "i3.0": "off", "i4.0": "up", "i5.0": "off", "i6.0": "up" }).correct, 5, "I looked it up");
  assert.equal(markTask(future, { "i1.0": "going to", "i2.0": "'ll", "i3.0": "won't", "i4.0": "going to", "i5.0": "will", "i6.0": "will not" }).correct, 6, "'ll and will not are fine");
  assert.equal(markTask(suggest, { "i1.0": "let's", "i2.0": "could", "i3.0": "don't", "i4.0": "about", "i5.0": "idea", "i6.0": "sure" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I will help you.", i2: "We going to clean the park.", i3: "Don't worry, I will help you.", i4: "Why don't we plant trees?", i5: "Please pick it up.", i6: "How about planting some trees?" }).correct, 5);
  assert.deepEqual([writing.minWords, writing.maxWords], [40, 80]);
});

test("general-a2-1-01 marks work words, questions, present simple / continuous and career words", () => {
  const t = getHomeworkTemplate("general-a2-1-01");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 01");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, questions, present, career, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "d", i3: "a", i4: "e", i5: "b", i6: "c" }).correct, 6);
  assert.equal(markTask(questions, { "i1.0": "what kind", "i2.0": "do", "i3.0": "do", "i4.0": "did", "i5.0": "do", "i6.0": "How long" }).correct, 4, "where does he live, what are you doing");
  assert.equal(markTask(present, { "i1.0": "have", "i2.0": "'s sleeping", "i3.0": "is speaking", "i4.0": "’re staying", "i5.0": "am knowing", "i6.0": "are looking" }).correct, 4, "speaks, know");
  assert.equal(markTask(career, { "i1.0": "interview", "i2.0": "offered", "i3.0": "pay", "i4.0": "contract", "i5.0": "Business", "i6.0": "industry" }).correct, 4, "read the contract, the pay");
  assert.equal(markTask(fix, { i1: "Where do you work", i2: "What you are doing?", i3: "Does she work in a bank", i4: "I know the answer", i5: "Today he is working from home", i6: "I'm usually get up at six." }).correct, 4);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-02 marks energy words, adverb word order, adverbs of manner and play / do / go", () => {
  const t = getHomeworkTemplate("general-a2-1-02");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 02");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [energy, place, manner, sports, fix, writing] = t.tasks;
  assert.equal(markTask(energy, { i1: "e", i2: "d", i3: "f", i4: "b", i5: "a", i6: "c" }).correct, 6);
  assert.equal(markTask(place, { i1: "Usually I go to bed late", i2: "She is always tired.", i3: "They work out hardly ever.", i4: "We do not eat out often", i5: "I never am late for work.", i6: "He swims twice a week" }).correct, 4, "they hardly ever work out, I'm never late");
  assert.equal(markTask(place, { i1: "I go to bed late. (usually)", i6: "He twice a week swims." }).correct, 0, "copied; wrong place");
  assert.equal(markTask(manner, { "i1.0": "good", "i2.0": "Carefully", "i3.0": "hardly", "i4.0": "easily", "i5.0": "slowly", "i6.0": "badly" }).correct, 4, "well, hard");
  assert.equal(markTask(sports, { "i1.0": "do", "i2.0": "play", "i3.0": "go", "i4.0": "play", "i5.0": "do", "i6.0": "play" }).correct, 4, "go windsurfing, do tai chi");
  assert.equal(markTask(fix, { i1: "He drives well", i2: "I speak English good.", i3: "She works hard so she is tired", i4: "Usually I go by bus", i5: "I never go running", i6: "You looks tired today." }).correct, 4);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-03 marks kitchen verbs, containers, quantifiers and too / enough", () => {
  const t = getHomeworkTemplate("general-a2-1-03");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 03");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [kitchen, containers, howMuch, tooMuch, fix, writing] = t.tasks;
  assert.equal(markTask(kitchen, { i1: "c", i2: "f", i3: "b", i4: "d", i5: "a", i6: "e" }).correct, 6);
  assert.equal(markTask(containers, { "i1.0": "Packet", "i2.0": "mug", "i3.0": "jar", "i4.0": "tube", "i5.0": "bowl", "i6.0": "bottle" }).correct, 4, "a bottle of water, a bowl of soup");
  assert.equal(markTask(howMuch, { "i1.0": "much", "i2.0": "many", "i3.0": "A little", "i4.0": "a little", "i5.0": "many", "i6.0": "many" }).correct, 4, "a few eggs, much time");
  assert.equal(markTask(tooMuch, { "i1.0": "too much", "i2.0": "too much", "i3.0": "enough", "i4.0": "too many", "i5.0": "Enough", "i6.0": "too much" }).correct, 4, "too tired, too many cakes");
  assert.equal(markTask(fix, { i1: "This soup is too hot", i2: "There is not much salt.", i3: "I have many friends", i4: "The tea isn't enough sweet.", i5: "i drink too much coffee", i6: "We only have few eggs." }).correct, 4, "sweet enough, a few eggs");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-04 marks travel words, airport places, the past continuous and the past simple", () => {
  const t = getHomeworkTemplate("general-a2-1-04");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 04");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [road, airport, happening, happened, fix, writing] = t.tasks;
  assert.equal(markTask(road, { i1: "d", i2: "b", i3: "e", i4: "c", i5: "f", i6: "a" }).correct, 6);
  assert.equal(markTask(airport, { "i1.0": "Security", "i2.0": "arrivals hall", "i3.0": "baggage reclaim", "i4.0": "check-in desk", "i5.0": "departure lounge", "i6.0": "passport control" }).correct, 4, "wait in the departure lounge, meet in the arrivals hall");
  assert.equal(markTask(happening, { "i1.0": "was driving", "i2.0": "was waiting", "i3.0": "was not listening", "i4.0": "were not sleeping", "i5.0": "Were", "i6.0": "were" }).correct, 4, "full forms count; we were, Omar was");
  assert.equal(markTask(happened, { "i1.0": "called", "i2.0": "played", "i3.0": "lost", "i4.0": "were looking", "i5.0": "send", "i6.0": "was sleeping" }).correct, 4, "were playing, sent");
  assert.equal(markTask(fix, { i1: "I was waiting for the bus", i2: "They was sleeping at midnight.", i3: "what were you doing at eight", i4: "She was not listening to me.", i5: "I was know the answer.", i6: "When I saw Ali he was eating" }).correct, 4);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-05 marks money words, prepositions, possessive pronouns and comparatives", () => {
  const t = getHomeworkTemplate("general-a2-1-05");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 05");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [money, small, whose, compare, fix, writing] = t.tasks;
  assert.equal(markTask(money, { i1: "c", i2: "a", i3: "e", i4: "f", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(small, { "i1.0": "on", "i2.0": "For", "i3.0": "to", "i4.0": "from", "i5.0": "by", "i6.0": "for" }).correct, 4, "borrow from, lend to");
  assert.equal(markTask(whose, { "i1.0": "his", "i2.0": "my", "i3.0": "Hers", "i4.0": "yours", "i5.0": "ours", "i6.0": "their" }).correct, 4, "mine, theirs");
  assert.equal(markTask(compare, { "i1.0": "cheaper", "i2.0": "heavyer", "i3.0": "more expensive", "i4.0": "more good", "i5.0": "bigger", "i6.0": "cheapest" }).correct, 4, "heavier, better");
  assert.equal(markTask(fix, { i1: "This is my phone", i2: "Who's bag is this?", i3: "her car is better than mine", i4: "My bag is more cheaper than his.", i5: "I spent 200 pounds on a bag", i6: "I borrowed his pen yesterday." }).correct, 4, "whose, cheaper");
  assert.equal(markTask(fix, { i2: "Whose is this bag?", i6: "He lent his pen to me yesterday" }).correct, 2);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-06 marks place words, home phrases, as … as and a bit / much", () => {
  const t = getHomeworkTemplate("general-a2-1-06");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 06");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [places, home, same, much, fix, writing] = t.tasks;
  assert.equal(markTask(places, { i1: "d", i2: "a", i3: "f", i4: "e", i5: "b", i6: "c" }).correct, 6);
  assert.equal(markTask(home, { "i1.0": "miss", "i2.0": "Settle", "i3.0": "cost", "i4.0": "feel", "i5.0": "get", "i6.0": "belong" }).correct, 4, "get to know, feel at home");
  assert.equal(markTask(same, { "i1.0": "is as big as", "i2.0": "is not as quiet as", "i3.0": "isn’t as expensive as", "i4.0": "is as older as", "i5.0": "as", "i6.0": "of" }).correct, 4, "as old as, different from");
  assert.equal(markTask(much, { "i1.0": "much bigger", "i2.0": "A bit more expensive", "i3.0": "a bit hotter", "i4.0": "very faster", "i5.0": "a bit younger", "i6.0": "much more better" }).correct, 4, "much faster, much better");
  assert.equal(markTask(much, { "i1.0": "a bit bigger", "i3.0": "much hotter" }).correct, 0, "the size of the difference matters");
  assert.equal(markTask(fix, { i1: "my area is as safe as yours", i2: "Her flat is not as big as mine.", i3: "My street is different from yours", i4: "Today is more hotter than yesterday.", i5: "This flat is a bit of cheaper than ours.", i6: "I miss my old school." }).correct, 4, "much hotter, a bit cheaper");
  assert.equal(markTask(fix, { i2: "Her flat isn't bigger than mine.", i3: "My street is different to yours" }).correct, 2);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-07 marks study words, study habits, have to and should", () => {
  const t = getHomeworkTemplate("general-a2-1-07");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 07");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, habits, haveTo, advice, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "d", i2: "f", i3: "b", i4: "e", i5: "a", i6: "c" }).correct, 6);
  assert.equal(markTask(habits, { "i1.0": "subject", "i2.0": "Break", "i3.0": "heart", "i4.0": "loud", "i5.0": "yourself", "i6.0": "memory" }).correct, 4, "a bad memory, by heart");
  assert.equal(markTask(haveTo, { "i1.0": "has to", "i2.0": "do not have to", "i3.0": "have to", "i4.0": "does", "i5.0": "doesn't has to", "i6.0": "has to" }).correct, 4, "doesn't have to, we have to");
  assert.equal(markTask(haveTo, { "i1.0": "have to", "i2.0": "doesn't have to", "i4.0": "Do", "i5.0": "doesn’t have to" }).correct, 1, "only the last one is right");
  assert.equal(markTask(advice, { "i1.0": "shouldn't", "i2.0": "should not", "i3.0": "have to", "i4.0": "Should", "i5.0": "should", "i6.0": "have to" }).correct, 4, "don't have to = your choice");
  assert.equal(markTask(fix, { i1: "she has to study tonight", i2: "He does not have to pay.", i3: "Do you have to work today", i4: "He should to ask for help.", i5: "I learned the song by heart", i6: "I'm making a good progress." }).correct, 4, "should ask, good progress");
  assert.equal(markTask(fix, { i3: "Have you got to work today?", i5: "I learnt the song by heart." }).correct, 2);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-08 marks online words, devices, polite questions and instructions", () => {
  const t = getHomeworkTemplate("general-a2-1-08");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 08");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, devices, ask, steps, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "d", i2: "f", i3: "a", i4: "e", i5: "b", i6: "c" }).correct, 6);
  assert.equal(markTask(devices, { "i1.0": "away", "i2.0": "Plug", "i3.0": "down", "i4.0": "click", "i5.0": "silent", "i6.0": "scroll" }).correct, 4, "turn it down, put your phone away");
  assert.equal(markTask(ask, { "i1.0": "could", "i2.0": "ok", "i3.0": "may", "i4.0": "afraid", "i5.0": "if", "i6.0": "think" }).correct, 4, "Do you think…, Is it OK if…");
  assert.equal(markTask(steps, { "i1.0": "log", "i2.0": "do not click", "i3.0": "to mute", "i4.0": "Don’t share", "i5.0": "ask", "i6.0": "Not look" }).correct, 4, "Please mute, Don't look");
  assert.equal(markTask(steps, { "i2.0": "click", "i4.0": "share", "i6.0": "look" }).correct, 0, "✗ needs don't");
  assert.equal(markTask(fix, { i1: "may I sit here", i2: "Is it OK if I take a photo?", i3: "Do you think can I use your wifi?", i4: "Please mute your microphone", i5: "Can you turn it down please", i6: "What it means?" }).correct, 4, "I could, What does it mean?");
  assert.equal(markTask(fix, { i2: "Is it okay if I take a photo?", i3: "Do you think I could use your wi-fi?" }).correct, 2);
  assert.equal(markTask(fix, { i3: "Do you think I can use your wifi?" }).correct, 1, "can is fine here too");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-09 marks review words, past participles and present perfect or past simple", () => {
  const t = getHomeworkTemplate("general-a2-1-09");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 09");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, like, forms, tense, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "d", i2: "e", i3: "a", i4: "b", i5: "f", i6: "c" }).correct, 6);
  assert.equal(markTask(like, { "i1.0": "predictable", "i2.0": "Moving", "i3.0": "brilliant", "i4.0": "disappointing", "i5.0": "slow", "i6.0": "worth" }).correct, 4, "too slow, really disappointing");
  assert.equal(markTask(forms, { "i1.0": "rode", "i2.0": "seen", "i3.0": "been", "i4.0": "ate", "i5.0": "slept", "i6.0": "Watched" }).correct, 4, "ridden, eaten");
  assert.equal(markTask(tense, { "i1.0": "have", "i2.0": "have seen", "i3.0": "has", "i4.0": "did", "i5.0": "have been", "i6.0": "have" }).correct, 4, "saw last night, went in 2024");
  assert.equal(markTask(fix, { i1: "she has never eaten sushi", i2: "I have seen a great film last night.", i3: "When did you see it", i4: "Has he ever seen a play?", i5: "This series is worth watching", i6: "The ending was very disappoint." }).correct, 4, "I saw, disappointing");
  assert.equal(markTask(fix, { i4: "Did he ever see a play?", i5: "This series is worth a watch." }).correct, 2);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-10 marks people words, plans, arrangements and offers", () => {
  const t = getHomeworkTemplate("general-a2-1-10");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 10");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [people, time, meeting, choose, fix, writing] = t.tasks;
  assert.equal(markTask(people, { i1: "b", i2: "c", i3: "f", i4: "a", i5: "d", i6: "e" }).correct, 6);
  assert.equal(markTask(time, { "i1.0": "close", "i2.0": "Free", "i3.0": "make", "i4.0": "stay", "i5.0": "spend", "i6.0": "cancel" }).correct, 4, "spend time, make plans");
  assert.equal(markTask(meeting, { "i1.0": "are having", "i2.0": "meeting", "i3.0": "is not working", "i4.0": "are", "i5.0": "do", "i6.0": "aren’t coming" }).correct, 4, "is meeting, doing");
  assert.equal(markTask(meeting, { "i1.0": "'re having", "i2.0": "’s meeting", "i3.0": "’s not working" }).correct, 3, "short forms are fine");
  assert.equal(markTask(choose, { "i1.0": "am meeting", "i2.0": "am helping", "i3.0": "am going to buy", "i4.0": "is sleeping", "i5.0": "that I help", "i6.0": "are you doing" }).correct, 4, "will help, me to help");
  assert.equal(markTask(choose, { "i1.0": "'m meeting", "i2.0": "’ll help", "i3.0": "'m going to buy", "i4.0": "’s sleeping" }).correct, 4, "short forms are fine here too");
  assert.equal(markTask(fix, { i1: "I am meeting my cousin tonight", i2: "What are you doing on Friday", i3: "She is not coming to the party.", i4: "I'd love to come but I'm afraid I can't", i5: "Do you want me call them?", i6: "Thank you for invited me." }).correct, 4, "me to call, for inviting");
  assert.equal(markTask(fix, { i1: "I'm going to meet my cousin tonight.", i3: "She's not coming to the party." }).correct, 2);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-11 marks home problems, participles, just / already / yet and finished times", () => {
  const t = getHomeworkTemplate("general-a2-1-11");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 11");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [home, happened, adverbs, time, fix, writing] = t.tasks;
  assert.equal(markTask(home, { i1: "d", i2: "f", i3: "b", i4: "e", i5: "c", i6: "a" }).correct, 6);
  assert.equal(markTask(happened, { "i1.0": "stopped", "i2.0": "Gone", "i3.0": "broken", "i4.0": "forgotten", "i5.0": "dropped", "i6.0": "lost" }).correct, 4, "lost my ring, forgotten a name");
  assert.equal(markTask(adverbs, { "i1.0": "yet", "i2.0": "just", "i3.0": "yet", "i4.0": "Yet", "i5.0": "just", "i6.0": "yet" }).correct, 4, "already, twice");
  assert.equal(markTask(time, { "i1.0": "have called", "i2.0": "come", "i3.0": "did", "i4.0": "broke", "i5.0": "went", "i6.0": "have" }).correct, 4, "called at nine, I've broken");
  assert.equal(markTask(fix, { i1: "I have already called the plumber", i2: "I haven't finished yet.", i3: "They have not come yet.", i4: "I have broke it an hour ago.", i5: "My phone has stopped working", i6: "It's broken, isn't?" }).correct, 4, "I broke it, isn't it?");
  assert.equal(markTask(fix, { i1: "I've called the plumber already.", i6: "Its broken isnt it" }).correct, 1, "already can go at the end; the second one needs its apostrophes");
  assert.equal(markTask(fix, { i6: "It is broken isn't it" }).correct, 1);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-1-12 marks dreams and decisions, will / might / won't and if sentences", () => {
  const t = getHomeworkTemplate("general-a2-1-12");
  assert.equal(t.topic, "Speexify General · A2.1 · Unit 12");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [dreams, believe, might, ifs, fix, writing] = t.tasks;
  assert.equal(markTask(dreams, { i1: "d", i2: "f", i3: "b", i4: "a", i5: "c", i6: "e" }).correct, 6);
  assert.equal(markTask(believe, { "i1.0": "True", "i2.0": "fluent", "i3.0": "pessimist", "i4.0": "believe", "i5.0": "chance", "i6.0": "bright" }).correct, 5, "Dad expects good things");
  assert.equal(markTask(might, { "i1.0": "might", "i2.0": "might not", "i3.0": "won't", "i4.0": "won't", "i5.0": "might", "i6.0": "won't" }).correct, 4, "you always study, she hasn't decided");
  assert.equal(markTask(ifs, { "i1.0": "gets", "i2.0": "practice", "i3.0": "will not know", "i4.0": "'m", "i5.0": "does not call", "i6.0": "will" }).correct, 6);
  assert.equal(markTask(ifs, { "i1.0": "will get", "i4.0": "will be" }).correct, 0, "no will after if");
  assert.equal(markTask(fix, { i1: "I might change jobs", i2: "She might comes tonight.", i3: "If I have time, I will help you.", i4: "If she studies, she'll pass.", i5: "What you will do if you fail?", i6: "My dream came true." }).correct, 4, "might comes, word order");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-01 marks life changes, used to / didn't use to and use or used", () => {
  const t = getHomeworkTemplate("general-a2-2-01");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 01");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [changes, thenNow, usedTo, useUsed, fix, writing] = t.tasks;
  assert.equal(markTask(changes, { i1: "a", i2: "e", i3: "f", i4: "c", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(thenNow, { "i1.0": "retired", "i2.0": "anymore", "i3.0": "Still", "i4.0": "mind", "i5.0": "ahead", "i6.0": "fresh start" }).correct, 6);
  assert.equal(markTask(usedTo, { "i1.0": "used to live", "i2.0": "did not use to have", "i3.0": "didn't used to wear", "i4.0": "use to drive", "i5.0": "used to stay up", "i6.0": "didn't use to like" }).correct, 4, "didn't used to, use to");
  assert.equal(markTask(usedTo, { "i1.0": "lived", "i4.0": "drove" }).correct, 0, "the task asks for used to");
  assert.equal(markTask(useUsed, { "i1.0": "used", "i2.0": "used", "i3.0": "Did", "i4.0": "didn't", "i5.0": "to", "i6.0": "use" }).correct, 5, "didn't use, not didn't used");
  assert.equal(markTask(fix, { i1: "I used to live in Tanta", i2: "She didn't used to like tea.", i3: "Did you use to walk to school?", i4: "I used to play football.", i5: "I started a new job in 2021.", i6: "We don't live there anymore." }).correct, 5, "the second one is unchanged");
  assert.equal(markTask(fix, { i5: "In 2021, I used to start a new job." }).correct, 0);
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-02 marks symptoms, the body, verb + -ing or to and -ing as a subject", () => {
  const t = getHomeworkTemplate("general-a2-2-02");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 02");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [feel, doctor, pattern, uses, fix, writing] = t.tasks;
  assert.equal(markTask(feel, { i1: "e", i2: "a", i3: "f", i4: "b", i5: "d", i6: "c" }).correct, 6);
  assert.equal(markTask(doctor, { "i1.0": "ankle", "i2.0": "throat", "i3.0": "worried", "i4.0": "better", "i5.0": "symptoms", "i6.0": "wrist" }).correct, 6);
  assert.equal(markTask(pattern, { "i1.0": "listening", "i2.0": "taking", "i3.0": "talking", "i4.0": "to drink", "i5.0": "to have", "i6.0": "to see" }).correct, 4, "decide + to, avoid + -ing");
  assert.equal(markTask(uses, { "i1.0": "swimming", "i2.0": "getting", "i3.0": "for staying", "i4.0": "to eat", "i5.0": "going", "i6.0": "to fail" }).correct, 4, "to for a reason, -ing after about");
  assert.equal(markTask(fix, { i1: "I enjoy cooking for my family", i2: "She decided going to the doctor.", i3: "Walking is good for your mind.", i4: "I'm good at making people laugh.", i5: "I went to the pharmacy to buy medicine.", i6: "It is important to drink water." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-03 marks shopping words, who / which / where and suggestions", () => {
  const t = getHomeworkTemplate("general-a2-2-03");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 03");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [smart, before, rel, how, fix, writing] = t.tasks;
  assert.equal(markTask(smart, { i1: "e", i2: "c", i3: "f", i4: "b", i5: "a", i6: "d" }).correct, 6);
  assert.equal(markTask(before, { "i1.0": "bargain", "i2.0": "compared", "i3.0": "receipt", "i4.0": "return", "i5.0": "reviews", "i6.0": "value" }).correct, 6);
  assert.equal(markTask(rel, { "i1.0": "that", "i2.0": "which", "i3.0": "which", "i4.0": "who", "i5.0": "that", "i6.0": "that" }).correct, 4, "a shop where, a market where");
  assert.equal(markTask(how, { "i1.0": "about", "i2.0": "sure", "i3.0": "could", "i4.0": "sounds", "i5.0": "don't", "i6.0": "fine" }).correct, 6);
  assert.equal(markTask(fix, { i1: "She's the woman that helped me", i2: "It's a place which you can buy shoes.", i3: "The phone I bought is great.", i4: "He's the man who fixed my laptop.", i5: "This is the shop where I bought it.", i6: "How about a voucher?" }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-04 marks appointments, phone words and polite indirect questions", () => {
  const t = getHomeworkTemplate("general-a2-2-04");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 04");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [book, phone, polite, form, fix, writing] = t.tasks;
  assert.equal(markTask(book, { i1: "d", i2: "c", i3: "e", i4: "a", i5: "f", i6: "b" }).correct, 6);
  assert.equal(markTask(phone, { "i1.0": "message", "i2.0": "hold", "i3.0": "through", "i4.0": "available", "i5.0": "call", "i6.0": "confirm" }).correct, 6);
  assert.equal(markTask(polite, { i1: "Could you tell me where the pharmacy is", i2: "Do you know what time does the bank open?", i3: "I'd like to know whether the dentist is free today.", i4: "Can you tell me how much does the course cost?", i5: "Do you know if I need an appointment?", i6: "Could you tell me when the next train leaves?" }).correct, 4, "no does in polite questions");
  assert.equal(markTask(form, { "i1.0": "opens", "i2.0": "are", "i3.0": "whether", "i4.0": "cost", "i5.0": "if", "i6.0": "is" }).correct, 5, "a ticket costs");
  assert.equal(markTask(fix, { i1: "Could you tell me where the station is?", i2: "Do you know what time it starts?", i3: "Can you tell me if I need a ticket?", i4: "I'd like to know if is the café open.", i5: "Can I leave a message for Mona?", i6: "I'm calling to book an appointment." }).correct, 5, "the fourth one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-05 marks news words, personal news and the passive", () => {
  const t = getHomeworkTemplate("general-a2-2-05");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 05");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [news, big, passive, form, fix, writing] = t.tasks;
  assert.equal(markTask(news, { i1: "d", i2: "e", i3: "a", i4: "c", i5: "f", i6: "b" }).correct, 6);
  assert.equal(markTask(big, { "i1.0": "engaged", "i2.0": "passed", "i3.0": "graduated", "i4.0": "won", "i5.0": "broke", "i6.0": "argument" }).correct, 6);
  assert.equal(markTask(passive, { i1: "Newspapers are sold at the station", i2: "This article written in 2020.", i3: "These cameras were made by a French company.", i4: "Millions of photos are posted every day by people.", i5: "The new bridge was build last year.", i6: "The truth was found by a journalist." }).correct, 4, "was written, was built");
  assert.equal(markTask(form, { "i1.0": "was shared", "i2.0": "is spoken", "i3.0": "was made", "i4.0": "was found", "i5.0": "are sold", "i6.0": "were sent" }).correct, 5, "the cameras were made");
  assert.equal(markTask(fix, { i1: "The bridge was built in 1990.", i2: "This photo was taken in Siwa.", i3: "Fake news are shared every day.", i4: "The film was made by a Spanish company.", i5: "Guess what! I have got some amazing news.", i6: "I am so sorry to hear that." }).correct, 5, "news is singular");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-06 marks green words, nature words and for / since", () => {
  const t = getHomeworkTemplate("general-a2-2-06");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 06");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [green, nature, forSince, howLong, fix, writing] = t.tasks;
  assert.equal(markTask(green, { i1: "e", i2: "f", i3: "a", i4: "c", i5: "d", i6: "b" }).correct, 6);
  assert.equal(markTask(nature, { "i1.0": "coast", "i2.0": "mountain range", "i3.0": "stream", "i4.0": "national park", "i5.0": "valley", "i6.0": "countryside" }).correct, 6);
  assert.equal(markTask(forSince, { "i1.0": "since", "i2.0": "for", "i3.0": "for", "i4.0": "for", "i5.0": "since", "i6.0": "since" }).correct, 4, "since January, for six months");
  assert.equal(markTask(howLong, { i1: "How long have you lived in this city", i2: "How long does she have her bike?", i3: "How long have you known your best friend?", i4: "How long have they worked at the hotel?", i5: "How long has he been a vegetarian?", i6: "How long you have had your reusable bottle?" }).correct, 4, "present perfect and question order");
  assert.equal(markTask(fix, { i1: "I have lived here since 2020.", i2: "We've had this fridge since five years.", i3: "How long have you known Mona?", i4: "I haven't bought a plastic bag since May.", i5: "Don't waste water.", i6: "Really? I didn't know that!" }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-07 marks customs, must / mustn't / don't have to and So / Neither", () => {
  const t = getHomeworkTemplate("general-a2-2-07");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 07");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [customs, rules, same, preps, fix, writing] = t.tasks;
  assert.equal(markTask(customs, { i1: "f", i2: "d", i3: "b", i4: "c", i5: "e", i6: "a" }).correct, 6);
  assert.equal(markTask(rules, { "i1.0": "mustn't", "i2.0": "do not have to", "i3.0": "must", "i4.0": "mustn't", "i5.0": "must not", "i6.0": "must" }).correct, 5, "a free museum: you don't have to buy a ticket");
  assert.equal(markTask(same, { "i1.0": "So do", "i2.0": "Neither am", "i3.0": "So do", "i4.0": "Neither can", "i5.0": "So have", "i6.0": "Neither do" }).correct, 5, "went needs did");
  assert.equal(markTask(preps, { "i1.0": "at", "i2.0": "for", "i3.0": "in", "i4.0": "of", "i5.0": "from", "i6.0": "to" }).correct, 6);
  assert.equal(markTask(fix, { i1: "You must take off your shoes.", i2: "You don't must be late.", i3: "I don't like tea. Neither do I.", i4: "She's very good at languages.", i5: "Make sure you try ful.", i6: "Don't leave without visiting the old town." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-08 marks making words, can / could / be able to and word families", () => {
  const t = getHomeworkTemplate("general-a2-2-08");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 08");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [making, ability, words, strong, fix, writing] = t.tasks;
  assert.equal(markTask(making, { i1: "d", i2: "b", i3: "e", i4: "f", i5: "c", i6: "a" }).correct, 6);
  assert.equal(markTask(ability, { "i1.0": "isn't able to", "i2.0": "could", "i3.0": "be able to", "i4.0": "was able to", "i5.0": "couldn't", "i6.0": "be able to" }).correct, 5, "one success in the past needs was able to");
  assert.equal(markTask(words, { "i1.0": "imagination", "i2.0": "talent", "i3.0": "artist", "i4.0": "creative", "i5.0": "skillful", "i6.0": "creativity" }).correct, 5, "a talented singer");
  assert.equal(markTask(strong, { "i1.0": "tiny", "i2.0": "impossible", "i3.0": "fantastic", "i4.0": "terrible", "i5.0": "fascinating", "i6.0": "huge" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I can fix my bike.", i2: "Yesterday I could finish the painting.", i3: "I'll be able to sew next month.", i4: "Are you able to fix the shelf?", i5: "The concert was fantastic.", i6: "What makes you say that?" }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-09 marks volunteering words and some- / any- / no- / every-", () => {
  const t = getHomeworkTemplate("general-a2-2-09");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 09");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [helping, pronouns, anyWay, cause, fix, writing] = t.tasks;
  assert.equal(markTask(helping, { i1: "d", i2: "a", i3: "e", i4: "f", i5: "c", i6: "b" }).correct, 6);
  assert.equal(markTask(pronouns, { "i1.0": "anything", "i2.0": "Somebody", "i3.0": "anywhere", "i4.0": "Everybody", "i5.0": "Nowhere", "i6.0": "anything" }).correct, 5, "There's nothing to do");
  assert.equal(markTask(anyWay, { i1: "I didn't buy anything.", i2: "There isn't anybody at the door.", i3: "We didn't go nowhere last weekend.", i4: "She did not say anything.", i5: "There isn't anywhere to park here.", i6: "He doesn't know anyone in this city." }).correct, 5, "a negative verb takes any-");
  assert.equal(markTask(cause, { "i1.0": "raise", "i2.0": "donate", "i3.0": "help", "i4.0": "take part", "i5.0": "good cause", "i6.0": "make a difference" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I did nothing at the weekend.", i2: "Everyone are welcome at the fundraiser.", i3: "Is there anybody here who speaks French?", i4: "I need something cold to drink.", i5: "Nobody knows the answer.", i6: "She's very interested in volunteering." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-10 marks decision words and the second conditional", () => {
  const t = getHomeworkTemplate("general-a2-2-10");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 10");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, ifPast, anyWay, mind, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "b", i3: "d", i4: "c", i5: "a", i6: "e" }).correct, 6);
  assert.equal(markTask(ifPast, { "i1.0": "had", "i2.0": "would pass", "i3.0": "would not live", "i4.0": "could", "i5.0": "wouldn't work", "i6.0": "would" }).correct, 5, "the if part takes the past, not would");
  assert.equal(markTask(anyWay, { i1: "I'd cook if I had time.", i2: "If she lived near here, she would visit often.", i3: "If we had a garden, we'd grow vegetables.", i4: "If they would speak English, they'd understand the film.", i5: "If I knew her number, I'd call her.", i6: "If the flat weren't expensive, we'd rent it." }).correct, 5, "no would after if");
  assert.equal(markTask(mind, { "i1.0": "goal", "i2.0": "make up my mind", "i3.0": "consider", "i4.0": "advantages", "i5.0": "makes sense", "i6.0": "trade-off" }).correct, 6);
  assert.equal(markTask(fix, { i1: "If I had more money, I would buy a flat.", i2: "If she had time, she will help you.", i3: "What would you do if you won a prize?", i4: "I'd travel more if I could.", i5: "If I were you, I'd take the job.", i6: "I can't make up my mind." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-11 marks plans-gone-wrong words, the past perfect and apologies", () => {
  const t = getHomeworkTemplate("general-a2-2-11");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 11");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, pastPerfect, joined, sorry, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "b", i3: "f", i4: "a", i5: "d", i6: "c" }).correct, 6);
  assert.equal(markTask(pastPerfect, { "i1.0": "had gone", "i2.0": "had eaten", "i3.0": "had already left", "i4.0": "had never flown", "i5.0": "had not booked", "i6.0": "lost" }).correct, 5, "the earlier action needs had");
  assert.equal(markTask(joined, { i1: "I didn't have any money because I'd left my wallet at home.", i2: "The film had already started when we arrived at the cinema.", i3: "She felt sick because she ate too much cake.", i4: "By the time I got to the station, my train had already left.", i5: "He couldn't get in because he had forgotten his keys.", i6: "When they got home, someone had cleaned the kitchen." }).correct, 5, "ate is not the past perfect");
  assert.equal(markTask(sorry, { "i1.0": "keep", "i2.0": "held", "i3.0": "fault", "i4.0": "as soon as", "i5.0": "mind", "i6.0": "wrong" }).correct, 6);
  assert.equal(markTask(fix, { i1: "When I arrived, the film had already started.", i2: "I couldn't pay because I had forget my wallet.", i3: "Sorry to keep you waiting.", i4: "I got lost because I'd never been there before.", i5: "My phone had run out of battery, so I couldn't call you.", i6: "The bus got held up in traffic." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-a2-2-12 marks campaign words, reported speech and say or tell", () => {
  const t = getHomeworkTemplate("general-a2-2-12");
  assert.equal(t.topic, "Speexify General · A2.2 · Unit 12");
  assert.equal(t.level, "A2");
  assert.equal(t.tasks.length, 7);
  const [words, gaps, report, sayTell, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "d", i2: "f", i3: "a", i4: "b", i5: "c", i6: "e" }).correct, 6);
  assert.equal(markTask(gaps, { "i1.0": "was", "i2.0": "lived", "i3.0": "could not", "i4.0": "would", "i5.0": "had finished", "i6.0": "my" }).correct, 5, "my does not change to his");
  assert.equal(markTask(report, { i1: "Laila said she was a volunteer.", i2: "They said that they needed a new bus stop.", i3: "Ahmed told me that he'd sign the petition.", i4: "She said that the park is dirty.", i5: "They told us that they could help on Friday.", i6: "My mum said that she'd written to the council." }).correct, 5, "is must change to was");
  assert.equal(markTask(sayTell, { "i1.0": "told", "i2.0": "said", "i3.0": "told", "i4.0": "say", "i5.0": "tell", "i6.0": "told" }).correct, 5, "told needs a person");
  assert.equal(markTask(fix, { i1: "She said that she was busy.", i2: "He said that the park was closed.", i3: "They said that they will help.", i4: "Over 300 people signed the petition last week.", i5: "The video raised awareness of the problem.", i6: "She said that she had already called the council." }).correct, 5, "will must change to would");
  assert.deepEqual([writing.minWords, writing.maxWords], [60, 100]);
});

test("general-b1-1-01 marks life words, narrative tenses and the past perfect continuous", () => {
  const t = getHomeworkTemplate("general-b1-1-01");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 01");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, tenses, joined, people, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "a", i3: "d", i4: "c", i5: "f", i6: "b" }).correct, 6);
  assert.equal(markTask(tenses, { "i1.0": "was sleeping", "i2.0": "had worked", "i3.0": "had already left", "i4.0": "met", "i5.0": "had been learning", "i6.0": "rained" }).correct, 5, "the rain came before the wet streets");
  assert.equal(markTask(joined, { i1: "When I opened a bakery, I'd been working in a bank for ten years.", i2: "We had been waiting for an hour when the doctor came.", i3: "She was tired because she studied all night.", i4: "Before they moved to Cairo, they had been living in Aswan for five years.", i5: "He felt hot because he'd been running in the sun.", i6: "I had been playing the guitar for years when I joined a band." }).correct, 5, "studied is not had been + -ing");
  assert.equal(markTask(people, { "i1.0": "brought", "i2.0": "after", "i3.0": "up to", "i4.0": "in touch", "i5.0": "down", "i6.0": "turning" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I had known him for years.", i2: "When I arrived, the film had already started.", i3: "She was brought up by her grandparents.", i4: "I take after to my father.", i5: "We'd been waiting for an hour.", i6: "I was living in Tanta when I met my wife." }).correct, 5, "the fourth one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-02 marks feelings words, whose and leaving out who / that", () => {
  const t = getHomeworkTemplate("general-b1-1-02");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 02");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, whose, joined, feelings, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "b", i3: "c", i4: "f", i5: "a", i6: "d" }).correct, 6);
  assert.equal(markTask(whose, { "i1.0": "whose", "i2.0": "who", "i3.0": "whose", "i4.0": "who", "i5.0": "who", "i6.0": "who" }).correct, 5, "the car belongs to someone: whose");
  assert.equal(markTask(joined, { i1: "I have a neighbour whose dog barks all night.", i2: "This is the friend I trust the most.", i3: "She is the colleague whose desk is next to mine.", i4: "The film that we saw last night was boring.", i5: "He's a singer whose songs make me cry.", i6: "The advice my mum gave to me was great." }).correct, 5, "the brackets say no that");
  assert.equal(markTask(feelings, { "i1.0": "favour", "i2.0": "mood", "i3.0": "guilty", "i4.0": "comment", "i5.0": "argument", "i6.0": "comfortable" }).correct, 6);
  assert.equal(markTask(fix, { i1: "The man whose car broke down called a taxi.", i2: "It really annoys me when people are late.", i3: "This is the book I told you about it.", i4: "I feel like going out tonight.", i5: "She did me a favour.", i6: "I cannot stand it when people jump the queue." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-03 marks habit words and the present perfect continuous", () => {
  const t = getHomeworkTemplate("general-b1-1-03");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 03");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, form, since, changes, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "a", i3: "e", i4: "b", i5: "f", i6: "d" }).correct, 6);
  assert.equal(markTask(form, { "i1.0": "'ve been learning", "i2.0": "has been working", "i3.0": "been waiting", "i4.0": "have not been sleeping", "i5.0": "have tried", "i6.0": "'s been raining" }).correct, 5, "have tried is not continuous");
  assert.equal(markTask(since, { i1: "I have been learning the guitar since March.", i2: "We've been waiting for an hour.", i3: "She's been going to the gym since January.", i4: "He has been working here since two years.", i5: "They've been saving money since 2024.", i6: "I've been trying to get up earlier for three weeks." }).correct, 5, "since two years is wrong");
  assert.equal(markTask(changes, { "i1.0": "off", "i2.0": "effort", "i3.0": "resist", "i4.0": "to", "i5.0": "goal", "i6.0": "habit" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I have been learning English since 2020.", i2: "I've known my best friend for ten years.", i3: "She has been read three books this month.", i4: "I always put off doing my homework.", i5: "He has been trying to stick to his plan.", i6: "How long have you worked here?" }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-04 marks doctor words and unless, in case, even if", () => {
  const t = getHomeworkTemplate("general-b1-1-04");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 04");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, choose, rewrite, clinic, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "d", i3: "a", i4: "f", i5: "b", i6: "e" }).correct, 6);
  assert.equal(markTask(choose, { "i1.0": "in case", "i2.0": "even if", "i3.0": "unless", "i4.0": "in case", "i5.0": "unless", "i6.0": "in case" }).correct, 5, "the last one is even if");
  assert.equal(markTask(rewrite, { i1: "You will not get better unless you rest.", i2: "In case it rains take an umbrella.", i3: "I'll buy it even if it is expensive.", i4: "I won't go unless you don't come with me.", i5: "Keep my number in case you need help.", i6: "Even if you feel better, finish the tablets." }).correct, 5, "unless you don't is wrong");
  assert.equal(markTask(clinic, { "i1.0": "appointment", "i2.0": "allergic", "i3.0": "sprained", "i4.0": "prescription", "i5.0": "check-up", "i6.0": "infection" }).correct, 6);
  assert.equal(markTask(fix, { i1: "Take a jacket in case it is cold.", i2: "You cannot come in unless you have a ticket.", i3: "I'll go even it rains.", i4: "I'm allergic to nuts.", i5: "I have had a pain since Monday.", i6: "The doctor gave me a prescription for some tablets." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-05 marks home words and have something done", () => {
  const t = getHomeworkTemplate("general-b1-1-05");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 05");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, done, rewrite, flat, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "f", i3: "d", i4: "a", i5: "e", i6: "b" }).correct, 6);
  assert.equal(markTask(done, { "i1.0": "got the locks changed", "i2.0": "having my hair cut", "i3.0": "has her car washed", "i4.0": "had the tap fixed", "i5.0": "get the flat redecorated", "i6.0": "cleaned the windows" }).correct, 5, "cleaned the windows is not have something done");
  assert.equal(markTask(rewrite, { i1: "I got my car repaired.", i2: "We are having our kitchen painted.", i3: "I'm going to have the lights checked.", i4: "Rana has cleaned her flat every week.", i5: "Did you get the window fixed?", i6: "We have had our boiler repaired." }).correct, 5, "Rana has cleaned her flat is wrong");
  assert.equal(markTask(flat, { "i1.0": "lease", "i2.0": "boiler", "i3.0": "crack", "i4.0": "tenants", "i5.0": "damp", "i6.0": "deposit" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I had my hair cut yesterday.", i2: "We're having the flat painted.", i3: "I wonder if could you help me.", i4: "The tap keeps dripping.", i5: "Have you had the window fixed yet?", i6: "We got the locks changed." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-06 marks money words and comparative structures", () => {
  const t = getHomeworkTemplate("general-b1-1-06");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 06");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, compare, rewrite, spend, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "d", i2: "c", i3: "a", i4: "f", i5: "e", i6: "b" }).correct, 6);
  assert.equal(markTask(compare, { "i1.0": "far", "i2.0": "as", "i3.0": "up", "i4.0": "the", "i5.0": "never", "i6.0": "little" }).correct, 5, "never is wrong");
  assert.equal(markTask(rewrite, { i1: "The taxi is not as cheap as the bus.", i2: "Prices are getting higher and higher.", i3: "The more you spend, the less you have.", i4: "This is the best deal I have ever had.", i5: "My flat is a bit more smaller than yours.", i6: "Tea isn't as expensive as coffee." }).correct, 5, "more smaller is wrong");
  assert.equal(markTask(spend, { "i1.0": "fee", "i2.0": "withdraw", "i3.0": "fare", "i4.0": "budget", "i5.0": "offer", "i6.0": "overpriced" }).correct, 6);
  assert.equal(markTask(fix, { i1: "This phone is cheaper than that one.", i2: "Rent is much higher now.", i3: "The bus isn't as fast than the train.", i4: "The more you save, the more you have.", i5: "It's the best deal I've ever had.", i6: "I think it's overpriced." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-07 marks travel words, so and such, and purpose", () => {
  const t = getHomeworkTemplate("general-b1-1-07");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 07");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, soSuch, why, local, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "f", i3: "c", i4: "b", i5: "a", i6: "d" }).correct, 6);
  assert.equal(markTask(soSuch, { "i1.0": "so", "i2.0": "such", "i3.0": "so", "i4.0": "so", "i5.0": "so", "i6.0": "such" }).correct, 5, "so friendly people is wrong");
  assert.equal(markTask(why, { i1: "I went to the market to buy some spices.", i2: "We left early so as not to miss the bus.", i3: "Mona learned some Spanish so that she could chat with the locals.", i4: "I took a map so that I would not get lost.", i5: "They stayed with a family for to see local life.", i6: "Book early so that you will get a better price." }).correct, 5, "for to see is wrong");
  assert.equal(markTask(local, { "i1.0": "comfort", "i2.0": "community", "i3.0": "local", "i4.0": "nightlife", "i5.0": "tourist", "i6.0": "unfamiliar" }).correct, 6);
  assert.equal(markTask(fix, { i1: "It was so beautiful.", i2: "They are such friendly people.", i3: "I went there for to see the murals.", i4: "We left early so as not to miss the bus.", i5: "The old town is worth visiting.", i6: "It was such a hot day that we stayed inside." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-08 marks travel problems and past plans", () => {
  const t = getHomeworkTemplate("general-b1-1-08");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 08");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, plans, rewrite, wrong, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "c", i3: "a", i4: "f", i5: "d", i6: "e" }).correct, 6);
  assert.equal(markTask(plans, { "i1.0": "were going to go", "i2.0": "was supposed to arrive", "i3.0": "was going to call", "i4.0": "were supposed to check in", "i5.0": "was not going to stay", "i6.0": "supposed to meet" }).correct, 5, "the subject's verb is missing in the last one");
  assert.equal(markTask(rewrite, { i1: "I planned to fly direct but there were no seats.", i2: "We were going to visit the castle, but it was closed.", i3: "The bus supposed to leave at ten.", i4: "I intended to stay for a week.", i5: "I was not expecting the delay.", i6: "The guide was supposed to meet us at the hotel." }).correct, 5, "was is missing in the third one");
  assert.equal(markTask(wrong, { "i1.0": "connection", "i2.0": "stopover", "i3.0": "stolen", "i4.0": "report", "i5.0": "insurance", "i6.0": "compensation" }).correct, 6);
  assert.equal(markTask(fix, { i1: "The train was supposed to arrive at six.", i2: "I was going to calling you.", i3: "We were going to visit the museum.", i4: "Sorry, I didn't catch what you said.", i5: "I had my wallet stolen on the metro.", i6: "I am calling about my lost luggage." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-09 marks book and show words, negative and indirect questions", () => {
  const t = getHomeworkTemplate("general-b1-1-09");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 09");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, negative, polite, talk, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "d", i3: "a", i4: "e", i5: "c", i6: "f" }).correct, 6);
  assert.equal(markTask(negative, { "i1.0": "Did not", "i2.0": "Wasn't", "i3.0": "Don't", "i4.0": "Wasn't", "i5.0": "Wouldn't", "i6.0": "Don't" }).correct, 5, "Don't you finish… last week is wrong");
  assert.equal(markTask(polite, { i1: "Can I ask where you bought the book?", i2: "Do you know whether the series is on TV?", i3: "Could you tell me who wrote it?", i4: "Do you know how many episodes are there?", i5: "Can I ask what you thought of the ending?", i6: "Do you know if the film has subtitles?" }).correct, 5, "are there keeps question order");
  assert.equal(markTask(talk, { "i1.0": "binge-watched", "i2.0": "spoilers", "i3.0": "page-turner", "i4.0": "disappointing", "i5.0": "powerful", "i6.0": "thought-provoking" }).correct, 6);
  assert.equal(markTask(fix, { i1: "Could you tell me what it's about?", i2: "Do you know where can I watch it?", i3: "Can I ask when you read it?", i4: "Didn't you like the ending?", i5: "I found the film very boring.", i6: "The film is based on a true story." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-10 marks online words and the passive", () => {
  const t = getHomeworkTemplate("general-b1-1-10");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 10");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, passive, rewrite, safe, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "c", i3: "e", i4: "a", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(passive, { "i1.0": "is spoken", "i2.0": "are being uploaded", "i3.0": "has been hacked", "i4.0": "was posted", "i5.0": "should be changed", "i6.0": "will send" }).correct, 5, "will send is active");
  assert.equal(markTask(rewrite, { i1: "I have been tagged in a photo.", i2: "Our data is collected every day.", i3: "My phone got stolen yesterday.", i4: "The privacy rules are changing.", i5: "Old posts can be seen by employers.", i6: "Your account will be deleted." }).correct, 5, "are changing is active");
  assert.equal(markTask(safe, { "i1.0": "footprint", "i2.0": "settings", "i3.0": "overshare", "i4.0": "hacked", "i5.0": "screenshot", "i6.0": "password" }).correct, 6);
  assert.equal(markTask(fix, { i1: "My photo has been shared online.", i2: "Our data is collect every day.", i3: "The app is being updated right now.", i4: "I was hacked last year.", i5: "The video was posted by my brother.", i6: "Old posts can be seen by anyone." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-11 marks visit words, supposed to and conversation savers", () => {
  const t = getHomeworkTemplate("general-b1-1-11");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 11");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, rules, rewrite, savers, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "a", i3: "b", i4: "d", i5: "e", i6: "c" }).correct, 6);
  assert.equal(markTask(rules, { "i1.0": "are supposed to", "i2.0": "are allowed to", "i3.0": "needn't", "i4.0": "am supposed to", "i5.0": "are not allowed to", "i6.0": "need" }).correct, 5, "need alone is wrong");
  assert.equal(markTask(rewrite, { i1: "You needn't bring a gift.", i2: "Guests are supposed to reply by Friday.", i3: "We are allowed to bring friends.", i4: "You're not allowed to smoke inside.", i5: "The food was extremely good.", i6: "A few minutes late is fine." }).correct, 5, "totally is missing");
  assert.equal(markTask(savers, { "i1.0": "interesting", "i2.0": "like", "i3.0": "come", "i4.0": "mean", "i5.0": "instance", "i6.0": "feel" }).correct, 6);
  assert.equal(markTask(fix, { i1: "You needn't bring anything.", i2: "Are we suppose to arrive at seven?", i3: "Children aren't allowed to play here.", i4: "Thank you for inviting me.", i5: "The food was extremely good.", i6: "How did that make you feel?" }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-1-12 marks trip words, would rather and future forms", () => {
  const t = getHomeworkTemplate("general-b1-1-12");
  assert.equal(t.topic, "Speexify General · B1.1 · Unit 12");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, rather, rewrite, agree, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "d", i3: "e", i4: "c", i5: "a", i6: "b" }).correct, 6);
  assert.equal(markTask(rather, { "i1.0": "take", "i2.0": "cooking", "i3.0": "to stay", "i4.0": "go", "i5.0": "leave", "i6.0": "book" }).correct, 5, "want me book is wrong");
  assert.equal(markTask(rewrite, { i1: "I would rather stay in.", i2: "Shall I check the hotel prices?", i3: "We are going to visit Aswan.", i4: "I don't feel like hiking today.", i5: "My boss will let me leave early on Friday.", i6: "Shall we pay half?" }).correct, 5, "split the cost is missing");
  assert.equal(markTask(agree, { "i1.0": "advance", "i2.0": "drive", "i3.0": "either", "i4.0": "hope", "i5.0": "light", "i6.0": "works" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I'd rather stay at home.", i2: "I don't feel like to go out.", i3: "My parents didn't let me travel alone.", i4: "Shall I book the hotel for you?", i5: "I don't think so, either.", i6: "I don't mind driving." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-01 marks resilience words, the third conditional and should have", () => {
  const t = getHomeworkTemplate("general-b1-2-01");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 01");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, cond, rewrite, advice, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "f", i3: "e", i4: "b", i5: "a", i6: "d" }).correct, 6);
  assert.equal(markTask(cond, { "i1.0": "'d have come", "i2.0": "had left", "i3.0": "'d gone", "i4.0": "shouldn't have eaten", "i5.0": "should have brought", "i6.0": "would not get" }).correct, 5, "would not get is wrong");
  assert.equal(markTask(rewrite, { i1: "If I had known it was your birthday, I would have bought you a present.", i2: "I should have listened to you.", i3: "I should not have told him the secret.", i4: "If she hadn't got up late, she wouldn't have missed the train.", i5: "If we hadn't taken a taxi, we would have arrived on time.", i6: "It turned out for the best." }).correct, 5, "would have arrived is wrong");
  assert.equal(markTask(advice, { "i1.0": "afraid", "i2.0": "worrying", "i3.0": "most", "i4.0": "careful", "i5.0": "sorry", "i6.0": "hard" }).correct, 6);
  assert.equal(markTask(fix, { i1: "If I had known, I would have told you.", i2: "I should have went to bed earlier.", i3: "If she had studied, she would have passed.", i4: "You shouldn't have said that.", i5: "I'm sorry to hear that.", i6: "Don't be afraid to try again." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-02 marks words for too much, short answers and saying no", () => {
  const t = getHomeworkTemplate("general-b1-2-02");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 02");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, short, rewrite, kindly, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "f", i3: "a", i4: "d", i5: "b", i6: "e" }).correct, 6);
  assert.equal(markTask(short, { "i1.0": "so", "i2.0": "not", "i3.0": "to", "i4.0": "so", "i5.0": "to", "i6.0": "so" }).correct, 5, "afraid so for no coffee is wrong");
  assert.equal(markTask(rewrite, { i1: "I think so.", i2: "I'm afraid not.", i3: "I would love to, but I'm busy.", i4: "I'd rather not.", i5: "Yes, I called.", i6: "I am trying to be." }).correct, 5, "Yes, I called is not the short answer");
  assert.equal(markTask(kindly, { "i1.0": "appreciate", "i2.0": "back", "i3.0": "commit", "i4.0": "thin", "i5.0": "could", "i6.0": "instead" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I hope not.", i2: "I'd love, but I'm busy.", i3: "I'll get back to you tomorrow.", i4: "I'm afraid so.", i5: "I felt obliged to help him.", i6: "I can't commit to working every weekend." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-03 marks complaint words, clauses of contrast and complaint phrases", () => {
  const t = getHomeworkTemplate("general-b1-2-03");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 03");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, contrast, join, clearly, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "f", i3: "a", i4: "d", i5: "c", i6: "b" }).correct, 6);
  assert.equal(markTask(contrast, { "i1.0": "Even though", "i2.0": "in spite of", "i3.0": "though", "i4.0": "Although", "i5.0": "Even so", "i6.0": "though" }).correct, 5, "Although calling is wrong");
  assert.equal(markTask(join, { i1: "Although it was new, the screen broke.", i2: "Despite the fact that I had a warranty, they refused to help.", i3: "Even though the food was cold, we didn't complain.", i4: "In spite of it rained, we had a great time.", i5: "The hotel was cheap. However, it was very clean.", i6: "Although I was angry, I kept my cool." }).correct, 5, "In spite of it rained is wrong");
  assert.equal(markTask(clearly, { "i1.0": "like", "i2.0": "speak", "i3.0": "replaced", "i4.0": "number", "i5.0": "expect", "i6.0": "confirm" }).correct, 6);
  assert.equal(markTask(fix, { i1: "In spite of the delay, we arrived on time.", i2: "In spite of call twice, nobody answered.", i3: "Despite being new, it broke.", i4: "It was cheap. However, it was good.", i5: "When can I expect a reply?", i6: "I'd like to speak to the manager." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-04 marks AI words, future continuous and perfect, and likelihood phrases", () => {
  const t = getHomeworkTemplate("general-b1-2-04");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 04");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, future, another, likely, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "e", i3: "c", i4: "a", i5: "d", i6: "f" }).correct, 6);
  assert.equal(markTask(future, { "i1.0": "will be relaxing", "i2.0": "will have finished", "i3.0": "'ll be watching", "i4.0": "will be cooking", "i5.0": "will be working", "i6.0": "will have launched" }).correct, 5, "will be cooking is wrong after by the time");
  assert.equal(markTask(another, { i1: "By 5 p.m., I will have finished the report.", i2: "I use AI for everything except emails.", i3: "My grandfather even uses a chatbot.", i4: "At 8 tonight, I'll be taking my exam.", i5: "I'm pretty sure AI is everywhere.", i6: "Robots with feelings are a long way off." }).correct, 5, "the fifth one lost will");
  assert.equal(markTask(likely, { "i1.0": "definitely", "i2.0": "probably", "i3.0": "possibility", "i4.0": "far-fetched", "i5.0": "ever", "i6.0": "side" }).correct, 6);
  assert.equal(markTask(fix, { i1: "By 2030, AI will have replaced many jobs.", i2: "This time tomorrow, I'll be lying on the beach.", i3: "Apart from my phone, I don't need gadgets.", i4: "He doesn't have even a smartphone.", i5: "AI probably won't replace us.", i6: "I don't think AI will ever feel." }).correct, 5, "the fourth one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-05 marks paperwork words, future time clauses and phone phrases for the bank", () => {
  const t = getHomeworkTemplate("general-b1-2-05");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 05");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, forms, another, bank, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "f", i3: "a", i4: "d", i5: "c", i6: "e" }).correct, 6);
  assert.equal(markTask(forms, { "i1.0": "get", "i2.0": "will arrive", "i3.0": "send", "i4.0": "'ll open", "i5.0": "has been", "i6.0": "will email" }).correct, 5, "will arrive is wrong after when");
  assert.equal(markTask(another, { i1: "As soon as I get paid, I'll pay the rent.", i2: "Before you sign, read the small print.", i3: "Once you've signed, we'll open your account.", i4: "Don't pay until you will get our letter.", i5: "Where do I sign?", i6: "Do I need to fill in all of it?" }).correct, 5, "until you will get is wrong");
  assert.equal(markTask(bank, { "i1.0": "calling", "i2.0": "report", "i3.0": "block", "i4.0": "take", "i5.0": "fee", "i6.0": "understood" }).correct, 6);
  assert.equal(markTask(fix, { i1: "When I get paid, I'll pay the rent.", i2: "I'll call you as soon as the card arrives.", i3: "Don't sign until you read the small print.", i4: "Once you will have signed, we'll open the account.", i5: "How long will it take?", i6: "Where do I sign?" }).correct, 5, "the fourth one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-06 marks story words, would and used to, adverb position and story phrases", () => {
  const t = getHomeworkTemplate("general-b1-2-06");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 06");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, habits, another, react, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "a", i3: "c", i4: "b", i5: "e", i6: "d" }).correct, 6);
  assert.equal(markTask(habits, { "i1.0": "'d take", "i2.0": "would have", "i3.0": "used to read", "i4.0": "used to be", "i5.0": "would talk", "i6.0": "used to live" }).correct, 5, "would have is wrong for a state");
  assert.equal(markTask(another, { i1: "Every night, my dad would read me a story.", i2: "Luckily, I kept her letters.", i3: "We hardly ever watched TV.", i4: "She told quietly the story.", i5: "Apparently, he was a great storyteller.", i6: "I used to have a dog." }).correct, 5, "quietly goes after the object");
  assert.equal(markTask(react, { "i1.0": "forget", "i2.0": "impression", "i3.0": "imagine", "i4.0": "lovely", "i5.0": "reminds", "i6.0": "wonder" }).correct, 6);
  assert.equal(markTask(fix, { i1: "When I was a child, I used to live in Cairo.", i2: "My grandfather had a beard.", i3: "He speaks French fluently.", i4: "I go hardly ever to the cinema.", i5: "She was always kind to us.", i6: "It taught me never to give up." }).correct, 5, "the fourth one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-07 marks school words, reporting verbs and phrases for talking to a teacher", () => {
  const t = getHomeworkTemplate("general-b1-2-07");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 07");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, report, another, teacher, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "f", i3: "a", i4: "e", i5: "c", i6: "d" }).correct, 6);
  assert.equal(markTask(report, { "i1.0": "promised", "i2.0": "refused", "i3.0": "reminded", "i4.0": "refused", "i5.0": "suggested", "i6.0": "apologized" }).correct, 5, "refused taking is wrong");
  assert.equal(markTask(another, { i1: "The teacher advised us to read with him every day.", i2: "Sami admitted that he had broken the window.", i3: "My husband offered to call the school.", i4: "The teacher warned Adam to not be late again.", i5: "Lina accused her brother of losing her book.", i6: "The teacher asked me if I was free on Thursday." }).correct, 5, "to not be late is marked wrong");
  assert.equal(markTask(teacher, { "i1.0": "word", "i2.0": "worried", "i3.0": "getting", "i4.0": "home", "i5.0": "touch", "i6.0": "sum" }).correct, 6);
  assert.equal(markTask(fix, { i1: "She suggested that I read more.", i2: "He denied taking the money.", i3: "The teacher advised us be patient.", i4: "She refused to help us.", i5: "He apologised for being late.", i6: "They insisted on paying." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-08 marks new city words, used to / be used to / get used to and phrases for settling in", () => {
  const t = getHomeworkTemplate("general-b1-2-08");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 08");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, forms, another, going, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "d", i3: "c", i4: "a", i5: "e", i6: "b" }).correct, 6);
  assert.equal(markTask(forms, { "i1.0": "get", "i2.0": "get", "i3.0": "is", "i4.0": "used to", "i5.0": "getting", "i6.0": "use" }).correct, 5, "use to is wrong");
  assert.equal(markTask(another, { i1: "I am used to driving on the left.", i2: "I got used to living alone.", i3: "I'm not used to eat dinner so late.", i4: "I used to go cycling every weekend.", i5: "You'll soon get used to the noise.", i6: "Have you got used to the weather yet?" }).correct, 5, "used to eat is marked wrong");
  assert.equal(markTask(going, { "i1.0": "hardest", "i2.0": "miss", "i3.0": "while", "i4.0": "feet", "i5.0": "bother", "i6.0": "tips" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I'm used to getting up early.", i2: "I can't get use to the cold.", i3: "I used to live in a village.", i4: "She's used to working at night.", i5: "Did you get used to the food?", i6: "It took me months to get used to the traffic." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-09 marks fitness words, -ing or to with a change in meaning and phrases for staying active", () => {
  const t = getHomeworkTemplate("general-b1-2-09");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 09");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, form, another, keepUp, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "b", i3: "f", i4: "a", i5: "c", i6: "d" }).correct, 6);
  assert.equal(markTask(form, { "i1.0": "to bring", "i2.0": "running", "i3.0": "having", "i4.0": "to lift", "i5.0": "to smoke", "i6.0": "to take" }).correct, 5, "stopped to smoke is wrong");
  assert.equal(markTask(another, { i1: "I forgot to lock my locker.", i2: "I have stopped eating sugar.", i3: "I remember to score that goal.", i4: "I regret not starting earlier.", i5: "Try doing yoga.", i6: "We stopped to buy water." }).correct, 5, "remember to score is marked wrong");
  assert.equal(markTask(keepUp, { "i1.0": "aiming", "i2.0": "week", "i3.0": "hard", "i4.0": "give", "i5.0": "recommend", "i6.0": "up" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I will never forget winning my first medal.", i2: "Remember warming up before you run.", i3: "I stopped eating fast food last year, and I feel great.", i4: "Should I avoid running?", i5: "I regret not starting sooner.", i6: "I'm aiming to run a marathon." }).correct, 5, "the second one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-10 marks neighbour words, past modals of deduction and phrases for raising a problem", () => {
  const t = getHomeworkTemplate("general-b1-2-10");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 10");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, modals, another, minute, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "e", i3: "c", i4: "a", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(modals, { "i1.0": "must", "i2.0": "may", "i3.0": "couldn't", "i4.0": "must", "i5.0": "could", "i6.0": "must" }).correct, 5, "she must have seen us is wrong");
  assert.equal(markTask(another, { i1: "They must have moved out last month.", i2: "She might not have received my message.", i3: "He can't have broken the window.", i4: "It could be the wind.", i5: "You should have told me.", i6: "She must have been surprised." }).correct, 5, "could be is marked wrong");
  assert.equal(markTask(minute, { "i1.0": "minute", "i2.0": "noticed", "i3.0": "mind", "i4.0": "sorry", "i5.0": "realize", "i6.0": "happen" }).correct, 6);
  assert.equal(markTask(fix, { i1: "He must have gone out.", i2: "She couldn't have seen us.", i3: "They might of forgotten.", i4: "It must have been the wind last night.", i5: "You should have told me.", i6: "Would you mind turning it down?" }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-11 marks hosting words, it is said that / is said to and phrases for welcoming a guest", () => {
  const t = getHomeworkTemplate("general-b1-2-11");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 11");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, gaps, another, welcome, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "d", i3: "b", i4: "a", i5: "f", i6: "e" }).correct, 6);
  assert.equal(markTask(gaps, { "i1.0": "it", "i2.0": "that", "i3.0": "be", "i4.0": "to", "i5.0": "have", "i6.0": "are" }).correct, 5, "the café are known is wrong");
  assert.equal(markTask(another, { i1: "The castle is said to be haunted.", i2: "It's believed that the soup is 300 years old.", i3: "The Romans are thought to have built the bridge.", i4: "The market is known being very busy on Saturdays.", i5: "It is said that the café has the best cakes in town.", i6: "The old tower is thought to have been a prison." }).correct, 5, "known being is marked wrong");
  assert.equal(markTask(welcome, { "i1.0": "journey", "i2.0": "exhausted", "i3.0": "need", "i4.0": "help", "i5.0": "leave", "i6.0": "show" }).correct, 6);
  assert.equal(markTask(fix, { i1: "It is said that the castle is haunted.", i2: "It is believed that the bridge is very old.", i3: "The pirates are thought to have hide gold in the caves.", i4: "Help yourself to anything in the fridge.", i5: "You can't leave without trying the soup.", i6: "I'll pick you up from the airport." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b1-2-12 marks event words, get / have someone do, reflexives and planning-meeting phrases", () => {
  const t = getHomeworkTemplate("general-b1-2-12");
  assert.equal(t.topic, "Speexify General · B1.2 · Unit 12");
  assert.equal(t.level, "B1");
  assert.equal(t.tasks.length, 7);
  const [words, gaps, another, start, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "e", i3: "a", i4: "d", i5: "b", i6: "f" }).correct, 6);
  assert.equal(markTask(gaps, { "i1.0": "get", "i2.0": "have", "i3.0": "to", "i4.0": "ourself", "i5.0": "myself", "i6.0": "each other" }).correct, 5, "ourself is wrong");
  assert.equal(markTask(another, { i1: "I'll get Leo to take the photos.", i2: "I'll have the café to bring the cake.", i3: "We're having a cake made.", i4: "We did the decorations ourselves.", i5: "She organised the party by herself.", i6: "I'll have the hotel send us the bill." }).correct, 5, "have the café to bring is marked wrong");
  assert.equal(markTask(start, { "i1.0": "start", "i2.0": "care", "i3.0": "leave", "i4.0": "moving", "i5.0": "point", "i6.0": "recap" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I'll get Karim to sort out the music.", i2: "We'll get the café to bring the food.", i3: "We're having a cake make.", i4: "We decorated the room ourselves.", i5: "Can you take care of the invitations?", i6: "Let's all chip in for a present." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [80, 120]);
});

test("general-b2-1-01 marks personality words, reply questions, emphasis with do and did, and fillers", () => {
  const t = getHomeworkTemplate("general-b2-1-01");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 01");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, gaps, emphasis, fillers, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "f", i3: "d", i4: "a", i5: "e", i6: "c" }).correct, 6);
  assert.equal(markTask(gaps, { "i1.0": "haven't", "i2.0": "can", "i3.0": "am", "i4.0": "did", "i5.0": "Are", "i6.0": "isn't" }).correct, 5, "So am I is wrong after I love jazz");
  assert.equal(markTask(emphasis, { i1: "I do like your new haircut.", i2: "I did called you yesterday!", i3: "She does work hard.", i4: "I don't eat meat, but I do eat fish.", i5: "We did enjoy the party.", i6: "Do come in and sit down." }).correct, 5, "did called is marked wrong");
  assert.equal(markTask(fillers, { "i1.0": "Well", "i2.0": "mean", "i3.0": "mind", "i4.0": "anyway", "i5.0": "point", "i6.0": "remember" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I did call you three times.", i2: "She's very stubborn, isn't she?", i3: "I'm not hungry. Neither I am.", i4: "He comes across as very shy.", i5: "My brother is very curious about other cultures.", i6: "I don't like coffee, but I do like tea." }).correct, 5, "the third one is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-02 marks persuasion words, cleft sentences and persuading phrases", () => {
  const t = getHomeworkTemplate("general-b2-1-02");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 02");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, gaps, stronger, trust, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "d", i3: "a", i4: "b", i5: "e", i6: "f" }).correct, 6);
  assert.equal(markTask(gaps, { "i1.0": "what", "i2.0": "It", "i3.0": "is", "i4.0": "were", "i5.0": "that", "i6.0": "which" }).correct, 5, "were is wrong after What surprised me");
  assert.equal(markTask(stronger, { i1: "What I want is a quiet weekend.", i2: "What surprised me was the ending.", i3: "It was my dad that taught me to cook.", i4: "It's the early start that puts me off.", i5: "What I like most is the people.", i6: "It's the price that worries me not the quality." }).correct, 6);
  assert.equal(markTask(trust, { "i1.0": "thought", "i2.0": "Trust", "i3.0": "lose", "i4.0": "convinced", "i5.0": "into", "i6.0": "sleep" }).correct, 6);
  assert.equal(markTask(fix, { i1: "What I need is more time.", i2: "It was my sister which talked me into it.", i3: "What surprised me was the price.", i4: "I fell for the slogan completely.", i5: "She talked me out of buying it.", i6: "What have you got to lose?" }).correct, 5, "which for a person is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-03 marks making-up words, wish and if only, and apology phrases", () => {
  const t = getHomeworkTemplate("general-b2-1-03");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 03");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, gaps, wish, sorry, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "a", i3: "e", i4: "b", i5: "c", i6: "d" }).correct, 6);
  assert.equal(markTask(gaps, { "i1.0": "hadn't said", "i2.0": "'d listened", "i3.0": "wouldn't interrupt", "i4.0": "could", "i5.0": "know", "i6.0": "'d call" }).correct, 5, "know is wrong after I wish");
  assert.equal(markTask(wish, { i1: "I wish I had apologised.", i2: "I wish you'd tell me when something's wrong.", i3: "If only I hadn't lost my temper.", i4: "I wish I could forget what you said.", i5: "I wish I weren't so stubborn.", i6: "I wish I'd studied abroad." }).correct, 6);
  assert.equal(markTask(sorry, { "i1.0": "order", "i2.0": "make", "i3.0": "saying", "i4.0": "behind", "i5.0": "overreacted", "i6.0": "time" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I wish I hadn't said that yesterday.", i2: "If only I listened to you last week.", i3: "I wish I was more patient.", i4: "Sam is still holding a grudge against me.", i5: "Let's put it behind us.", i6: "I took it the wrong way." }).correct, 5, "past simple for a past regret is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-04 marks choice words, prepositions, mixed conditionals and preference phrases", () => {
  const t = getHomeworkTemplate("general-b2-1-04");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 04");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, preps, mixed, prefer, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "f", i3: "b", i4: "a", i5: "c", i6: "d" }).correct, 6);
  assert.equal(markTask(preps, { "i1.0": "of", "i2.0": "about", "i3.0": "on", "i4.0": "of", "i5.0": "about", "i6.0": "of" }).correct, 5, "thrilled of is wrong");
  assert.equal(markTask(mixed, { i1: "If I had saved money, I'd be able to travel now.", i2: "If I wasn't shy, I would have spoken at the meeting.", i3: "If I hadn't taken the job in Cairo, I wouldn't be living here now.", i4: "If we hadn't missed the train, we'd be at the party.", i5: "If I were good at maths, I'd have studied engineering.", i6: "If I'd gone to bed early, I wouldn't feel tired now." }).correct, 6);
  assert.equal(markTask(prefer, { "i1.0": "fan", "i2.0": "much", "i3.0": "happy", "i4.0": "thing", "i5.0": "prefer", "i6.0": "really" }).correct, 6);
  assert.equal(markTask(fix, { i1: "If I would have taken the job, I'd be rich now.", i2: "If I were braver, I'd have gone to the party last night.", i3: "I'm torn between the two flats.", i4: "I'm not a big fan of shopping.", i5: "Shall we each make a list?", i6: "Don't settle for a job you hate." }).correct, 5, "would have in the if-clause is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-05 marks insurance words, need + -ing, formal rules and insurer questions", () => {
  const t = getHomeworkTemplate("general-b2-1-05");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 05");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, needs, rules, insurer, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "a", i2: "f", i3: "b", i4: "c", i5: "d", i6: "e" }).correct, 6);
  assert.equal(markTask(needs, { "i1.0": "signing", "i2.0": "be renewed", "i3.0": "to be updated", "i4.0": "to call", "i5.0": "sending", "i6.0": "translate" }).correct, 5, "bare translate is wrong");
  assert.equal(markTask(rules, { i1: "You're forbidden to smoke in the hospital.", i2: "The card allows you to see any GP.", i3: "You are required to bring your passport.", i4: "Visitors are permitted to park here for two hours.", i5: "You aren't allowed to eat for six hours before the operation.", i6: "The plan permits members to change their GP once a year." }).correct, 6);
  assert.equal(markTask(insurer, { "i1.0": "covered", "i2.0": "need", "i3.0": "excess", "i4.0": "make", "i5.0": "back", "i6.0": "waiting" }).correct, 6);
  assert.equal(markTask(fix, { i1: "The form needs signing by Friday.", i2: "The plan allows to see a specialist.", i3: "You're required to show your card.", i4: "Am I covered for physiotherapy?", i5: "Visitors aren't permitted to stay after 8 p.m.", i6: "I paid for it out of pocket." }).correct, 5, "allows to see is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-06 marks call words, past plans, problems and solutions and call openers", () => {
  const t = getHomeworkTemplate("general-b2-1-06");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 06");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, plans, solve, openers, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "a", i3: "f", i4: "c", i5: "b", i6: "d" }).correct, 6);
  assert.equal(markTask(plans, { "i1.0": "calling", "i2.0": "leaving", "i3.0": "to send", "i4.0": "to speak", "i5.0": "on cancelling", "i6.0": "hang" }).correct, 5, "bare hang is wrong");
  assert.equal(markTask(solve, { i1: "I can't get my camera to work.", i2: "There seems to be a problem with my connection.", i3: "It might be worth restarting it.", i4: "Why don't you try turning the volume down?", i5: "It sometimes helps if you log off and on again.", i6: "Maybe you could send a link." }).correct, 6);
  assert.equal(markTask(openers, { "i1.0": "hoping", "i2.0": "wondering", "i3.0": "meant", "i4.0": "about", "i5.0": "through", "i6.0": "up" }).correct, 6);
  assert.equal(markTask(fix, { i1: "I was thinking of calling the bank.", i2: "It might be worth to restart it.", i3: "I was wondering if you could help me.", i4: "I was on hold for 40 minutes.", i5: "We got cut off halfway through.", i6: "I have been dreading making this call." }).correct, 5, "worth to restart is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-07 marks story words, participle clauses and storytelling phrases", () => {
  const t = getHomeworkTemplate("general-b2-1-07");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 07");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, forms, join, phrases, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "f", i3: "b", i4: "c", i5: "d", i6: "a" }).correct, 6);
  assert.equal(markTask(forms, { "i1.0": "walking", "i2.0": "Having finished", "i3.0": "Not knowing", "i4.0": "Written", "i5.0": "Hearing", "i6.0": "Felt" }).correct, 5, "felt is wrong");
  assert.equal(markTask(join, { i1: "Waiting for the bus, I met an old friend.", i2: "Having read the reviews, I booked the hotel.", i3: "Not having a map, I got lost.", i4: "Taken in 1985, the photo shows my parents.", i5: "Having missed the last train we walked home.", i6: "Opening the box, I found a letter." }).correct, 6);
  assert.equal(markTask(phrases, { "i1.0": "guess", "i2.0": "there", "i3.0": "blue", "i4.0": "worse", "i5.0": "kidding", "i6.0": "long" }).correct, 6);
  assert.equal(markTask(fix, { i1: "Having finished my work, I went home.", i2: "Not knowing the answer, I said nothing.", i3: "So there I was, stand in the rain.", i4: "To make matters worse, it started raining.", i5: "I couldn't stop laughing.", i6: "Believe it or not, we won the game." }).correct, 5, "stand is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-08 marks rumour words, seem and appear, and checking phrases", () => {
  const t = getHomeworkTemplate("general-b2-1-08");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 08");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, forms, sure, vague, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "b", i2: "a", i3: "e", i4: "c", i5: "f", i6: "d" }).correct, 6);
  assert.equal(markTask(forms, { "i1.0": "to know", "i2.0": "to have forgotten", "i3.0": "to be", "i4.0": "to have left", "i5.0": "to lose", "i6.0": "to be" }).correct, 5, "to lose is wrong");
  assert.equal(markTask(sure, { i1: "I would imagine it's difficult.", i2: "She's bound to be late.", i3: "There is no way he said that.", i4: "Clearly, he loves his job.", i5: "It appears that the shop has closed.", i6: "You sound as though you're stressed." }).correct, 6);
  assert.equal(markTask(vague, { "i1.0": "name", "i2.0": "ish", "i3.0": "about", "i4.0": "stuff", "i5.0": "mean", "i6.0": "roughly" }).correct, 6);
  assert.equal(markTask(fix, { i1: "He seems to know the answer.", i2: "She is bound to be late.", i3: "It sounds as if you're tired.", i4: "What do you mean by soon?", i5: "I took his story with a pinch of salt.", i6: "He appears to forget his keys yesterday." }).correct, 5, "forget is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-09 marks green words, quantifiers and project phrases", () => {
  const t = getHomeworkTemplate("general-b2-1-09");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 09");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, quant, rewrite, project, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "a", i2: "d", i3: "c", i4: "f", i5: "e", i6: "b" }).correct, 6);
  assert.equal(markTask(quant, { "i1.0": "few", "i2.0": "a few", "i3.0": "a little", "i4.0": "little", "i5.0": "every", "i6.0": "a few" }).correct, 5, "a few is wrong in item 6");
  assert.equal(markTask(rewrite, { i1: "The majority of people in my town recycle.", i2: "There is a lack of green space in the city.", i3: "We waste a good deal of time in traffic.", i4: "I grow a handful of herbs on my balcony.", i5: "Every bottle is recycled.", i6: "There are plenty of second-hand shops near me." }).correct, 6);
  assert.equal(markTask(project, { "i1.0": "biggest", "i2.0": "according", "i3.0": "numbers", "i4.0": "purpose", "i5.0": "run", "i6.0": "impact" }).correct, 6);
  assert.equal(markTask(fix, { i1: "Every bottle is recycled.", i2: "There's a lack of green spaces in my city.", i3: "I've got few ideas. Do you want to hear them?", i4: "Don't let the food go to waste.", i5: "We are trying to cut down on plastic bags.", i6: "Very few people know about the project." }).correct, 5, "few ideas is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-10 marks city words, uncountable nouns and word building", () => {
  const t = getHomeworkTemplate("general-b2-1-10");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 10");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, isAre, prefix, place, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "f", i2: "d", i3: "a", i4: "e", i5: "b", i6: "c" }).correct, 6);
  assert.equal(markTask(isAre, { "i1.0": "is", "i2.0": "are", "i3.0": "is", "i4.0": "is", "i5.0": "are", "i6.0": "is" }).correct, 5, "the police is is wrong");
  assert.equal(markTask(prefix, { "i1.0": "overcrowded", "i2.0": "bilingual", "i3.0": "multicultural", "i4.0": "anti-social", "i5.0": "unemployment", "i6.0": "underdeveloped" }).correct, 6);
  assert.equal(markTask(place, { "i1.0": "love", "i2.0": "downside", "i3.0": "do", "i4.0": "lack", "i5.0": "up", "i6.0": "liking" }).correct, 6);
  assert.equal(markTask(fix, { i1: "Can you give me a piece of advice?", i2: "The police are coming.", i3: "We need some new furniture.", i4: "The outskirts of the city is quiet.", i5: "There is a lot of pollution in the centre.", i6: "The news is really good today." }).correct, 5, "is quiet is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-11 marks culture words, adjectives as nouns and while / whereas", () => {
  const t = getHomeworkTemplate("general-b2-1-11");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 11");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, adjNouns, linkers, thenNow, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "d", i3: "f", i4: "c", i5: "a", i6: "b" }).correct, 6);
  assert.equal(markTask(adjNouns, { "i1.0": "The elderly", "i2.0": "the poor", "i3.0": "the British", "i4.0": "the homeless people", "i5.0": "the young", "i6.0": "the unemployed" }).correct, 5, "the homeless people is wrong");
  assert.equal(markTask(linkers, { "i1.0": "while", "i2.0": "whilst", "i3.0": "however", "i4.0": "Whereas", "i5.0": "whereas", "i6.0": "However" }).correct, 5, "whereas cannot show time");
  assert.equal(markTask(thenNow, { "i1.0": "Nowadays", "i2.0": "used", "i3.0": "would", "i4.0": "still", "i5.0": "appears", "i6.0": "than" }).correct, 6);
  assert.equal(markTask(fix, { i1: "The old need more support.", i2: "The elderly in my village meet every morning.", i3: "Whilst I was at university, I lived with my aunt.", i4: "Nowadays, it seems like nobody has time to cook.", i5: "We still have the market, but it is smaller.", i6: "My grandmother keeps alive the tradition." }).correct, 5, "the word order is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-1-12 marks world issues, conditional conjunctions and argument language", () => {
  const t = getHomeworkTemplate("general-b2-1-12");
  assert.equal(t.topic, "Speexify General · B2.1 · Unit 12");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, conj, context, argue, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "c", i2: "f", i3: "b", i4: "a", i5: "d", i6: "e" }).correct, 6);
  assert.equal(markTask(conj, { "i1.0": "Unless", "i2.0": "provided", "i3.0": "Otherwise", "i4.0": "Supposing", "i5.0": "on condition that", "i6.0": "as long as" }).correct, 5, "as long as does not fit item 6");
  assert.equal(markTask(context, { "i1.0": "literacy", "i2.0": "global warming", "i3.0": "tackle", "i4.0": "standard", "i5.0": "endangered", "i6.0": "housing" }).correct, 6);
  assert.equal(markTask(argue, { "i1.0": "start", "i2.0": "reasons", "i3.0": "example", "i4.0": "evidence", "i5.0": "result", "i6.0": "impact" }).correct, 6);
  assert.equal(markTask(fix, { i1: "As long as we act now, the language will survive.", i2: "Unless we act, many languages will die.", i3: "Supposing everyone earns the same, would people still work?", i4: "This is true for three main reasons.", i5: "The evidence suggests that most people want to work.", i6: "Literacy is a serious problem in many countries." }).correct, 5, "earns is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("general-b2-2-01 marks values phrases, no matter and -ever words, and feelings idioms", () => {
  const t = getHomeworkTemplate("general-b2-2-01");
  assert.equal(t.topic, "Speexify General · B2.2 · Unit 01");
  assert.equal(t.level, "B2");
  assert.equal(t.tasks.length, 7);
  const [words, nomatter, ever, feel, fix, writing] = t.tasks;
  assert.equal(markTask(words, { i1: "e", i2: "b", i3: "c", i4: "a", i5: "f", i6: "d" }).correct, 6);
  assert.equal(markTask(nomatter, { "i1.0": "what", "i2.0": "how", "i3.0": "where", "i4.0": "who", "i5.0": "when", "i6.0": "what" }).correct, 5, "what is wrong in item 6");
  assert.equal(markTask(ever, { "i1.0": "whatever", "i2.0": "However", "i3.0": "Wherever", "i4.0": "Whoever", "i5.0": "wherever", "i6.0": "whatever" }).correct, 6, "capitals do not matter");
  assert.equal(markTask(feel, { "i1.0": "wall", "i2.0": "pain", "i3.0": "butterflies", "i4.0": "edge", "i5.0": "hair", "i6.0": "kicked" }).correct, 6);
  assert.equal(markTask(fix, { i1: "No matter what will happen, I'll tell the truth.", i2: "He always wants to win at all costs.", i3: "I kicked myself for missing the train.", i4: "She got away with cheating in the exam.", i5: "It's not the done thing to take credit for other people's work.", i6: "My little brother drives me up the wall." }).correct, 5, "will happen is unchanged");
  assert.deepEqual([writing.minWords, writing.maxWords], [100, 150]);
});

test("templatePlace reads the course band and unit from the template id", () => {
  assert.deepEqual(templatePlace({ id: "general-a0-05" }), { course: "general", band: "A0", unit: 5 });
  assert.deepEqual(templatePlace({ id: "general-b1-2-12" }), { course: "general", band: "B1.2", unit: 12 });
  assert.deepEqual(templatePlace({ id: "first-impressions-b1", level: "B1" }), { course: "extra", band: "B1", unit: null });
});

test("nextTemplateFor follows the course and skips units already given", () => {
  const at = (d) => new Date(`2026-12-0${d}T10:00:00Z`);
  assert.equal(nextTemplateFor({}), null);
  assert.equal(nextTemplateFor({ band: "A2.1" }), "general-a2-1-01");
  assert.equal(nextTemplateFor({ band: "A2.1", history: [{ templateId: "first-impressions-a2", createdAt: at(1) }] }), "general-a2-1-01");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-a0-12", createdAt: at(1) }] }), "general-a1-1-01");
  assert.equal(
    nextTemplateFor({
      history: [
        { templateId: "general-b1-1-04", createdAt: at(3) },
        { templateId: "general-b1-1-05", createdAt: at(1) },
      ],
    }),
    "general-b1-1-06"
  );
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b1-2-12", createdAt: at(1) }] }), "general-b2-1-01");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-01", createdAt: at(1) }] }), "general-b2-1-02");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-02", createdAt: at(1) }] }), "general-b2-1-03");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-03", createdAt: at(1) }] }), "general-b2-1-04");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-04", createdAt: at(1) }] }), "general-b2-1-05");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-05", createdAt: at(1) }] }), "general-b2-1-06");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-06", createdAt: at(1) }] }), "general-b2-1-07");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-07", createdAt: at(1) }] }), "general-b2-1-08");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-08", createdAt: at(1) }] }), "general-b2-1-09");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-09", createdAt: at(1) }] }), "general-b2-1-10");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-10", createdAt: at(1) }] }), "general-b2-1-11");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-11", createdAt: at(1) }] }), "general-b2-1-12");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-1-12", createdAt: at(1) }] }), "general-b2-2-01");
  assert.equal(nextTemplateFor({ history: [{ templateId: "general-b2-2-01", createdAt: at(1) }] }), null);
});
