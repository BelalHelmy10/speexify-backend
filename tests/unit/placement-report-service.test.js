import test from "node:test";
import assert from "node:assert/strict";
import {
  BANDS,
  PHRASES,
  SKILLS,
  bandNumber,
  defaultReportContent,
  nextBand,
  parseReportContent,
  toReportView,
} from "../../src/services/placementReportService.js";

test("every band has complete default wording in English and Arabic", () => {
  assert.equal(BANDS.length, 13);
  for (const band of BANDS) {
    const content = defaultReportContent(band, { coachName: "Nour" });
    assert.equal(content.band, band);
    assert.deepEqual(Object.keys(content.skills), SKILLS);
    for (const lang of ["en", "ar"]) {
      const c = content[lang];
      assert.ok(c.levelName && c.description && c.start && c.practise && c.goal, `${band} ${lang}`);
      assert.equal(c.canDo.length, 3, `${band} ${lang} can-do`);
    }
    assert.ok(parseReportContent(content).success, `${band} defaults pass validation`);
  }
});

test("Arabic defaults never use English words in Arabic letters or gendered you-verbs", () => {
  const banned = [/تستطيعين/, /تستطيع /, /تعرفين/, /سيشن/, /ميتنج/];
  for (const band of BANDS) {
    const text = JSON.stringify(defaultReportContent(band).ar);
    for (const pattern of banned) assert.doesNotMatch(text, pattern, `${band}: ${pattern}`);
  }
  for (const phrase of [...PHRASES.strengths, ...PHRASES.focus]) assert.ok(phrase.en && phrase.ar, phrase.id);
});

test("band order: numbers, next band and the report number", () => {
  assert.equal(bandNumber("A0"), 1);
  assert.equal(bandNumber("B1.1"), 6);
  assert.equal(nextBand("B1.1"), "B1.2");
  assert.equal(nextBand("C2.2"), null);
  assert.equal(defaultReportContent("C2.2").en.goal, "Keep your English at its best");
  const view = toReportView({ id: 148, status: "published", band: "B1.1", content: {}, publishedAt: new Date("2026-11-30T10:00:00Z") }, { id: 10, name: "Mariam" });
  assert.equal(view.number, "SPX-2026-0148");
  assert.equal(view.bandNumber, 6);
  assert.equal(view.bandCount, 13);
  assert.equal(view.learner.name, "Mariam");
});

test("validation keeps edits, drops empty list lines and rejects bad bands", () => {
  const content = defaultReportContent("A2.2");
  content.en.strengths = ["Good everyday vocabulary", "  ", "My own wording"];
  content.ar.note = "ملاحظة من المدرّب";
  const ok = parseReportContent(content);
  assert.ok(ok.success);
  assert.deepEqual(ok.data.en.strengths, ["Good everyday vocabulary", "My own wording"]);

  assert.equal(parseReportContent({ ...content, band: "B3" }).success, false);
  assert.equal(parseReportContent({ ...content, skills: { ...content.skills, speaking: "A1+" } }).success, false);
  assert.equal(parseReportContent({ ...content, en: { ...content.en, extra: "x" } }).success, false);
  assert.equal(parseReportContent({ ...content, en: { ...content.en, description: "x".repeat(501) } }).success, false);
});
