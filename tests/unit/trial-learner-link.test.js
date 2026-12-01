import test from "node:test";
import assert from "node:assert/strict";
import { learnerMatches, updateAdminBooking } from "../../src/services/trialBookings.js";
import { AssessmentReviewBodySchema } from "../../src/services/assessmentReviewService.js";
import { suggestBand, changedFields, BANDS } from "../../src/services/placementReportService.js";

function db({ user = { id: 12, role: "learner", isDisabled: false, deletedAt: null }, booking = {}, people = [], failAudit = false } = {}) {
  const row = { id: "b1", status: "COMPLETED", trainerId: 20, learnerId: null, phone: "+201020646952", slotId: 1, slot: { startAt: new Date(Date.now() - 7200000), endAt: new Date(Date.now() - 5400000), bufferMin: 0 }, ...booking };
  const fake = {
    audits: [], updates: [],
    $transaction: (work) => work(fake), $executeRaw: async () => 0,
    trialBooking: {
      findUnique: async () => row, findMany: async () => [],
      update: async ({ data }) => { fake.updates.push(data); return { ...row, ...data }; },
    },
    user: {
      findUnique: async () => user,
      findMany: async ({ where }) => people.filter((p) => (where.phone ? p.phone.endsWith(where.phone.endsWith) : where.OR.some((o) => Object.entries(o).some(([k, v]) => p[k]?.toLowerCase().includes(v.contains.toLowerCase()))))),
    },
    audit: { create: async ({ data }) => { if (failAudit) throw new Error("no audit"); fake.audits.push(data); } },
  };
  return fake;
}

test("an admin can link a finished trial to an account, and the link is recorded", async () => {
  const fake = db();
  const saved = await updateAdminBooking("b1", { learnerId: 12 }, fake, { actorId: 30 });
  assert.equal(saved.learnerId, 12);
  assert.equal(saved.status, "COMPLETED");
  assert.deepEqual(fake.audits.map((a) => [a.actorId, a.action, a.meta.learnerId, a.meta.trainerId]), [[30, "trial_learner_link", 12, 20]]);
});

test("removing a link is recorded too; saving other details leaves the link alone", async () => {
  const linked = db({ booking: { learnerId: 12 } });
  await updateAdminBooking("b1", { notes: "Great session" }, linked, { actorId: 30 });
  assert.equal("learnerId" in linked.updates[0], false);
  assert.equal(linked.audits.length, 0);
  await updateAdminBooking("b1", { learnerId: 12 }, linked, { actorId: 30 });
  assert.equal(linked.audits.length, 0, "linking the same account again isn't a change");
  await updateAdminBooking("b1", { learnerId: null }, linked, { actorId: 30 });
  assert.deepEqual(linked.audits.map((a) => [a.action, a.meta.previousLearnerId]), [["trial_learner_unlink", 12]]);
});

test("only an active learner account can be linked, and a link is never saved without its record", async () => {
  for (const user of [null, { role: "teacher" }, { role: "admin" }, { role: "learner", isDisabled: true }, { role: "learner", deletedAt: new Date() }]) {
    const fake = db({ user });
    await assert.rejects(updateAdminBooking("b1", { learnerId: 12 }, fake, { actorId: 30 }), { code: "INVALID_LEARNER" });
    assert.equal(fake.updates.length, 0);
  }
  const failing = db({ failAudit: true });
  await assert.rejects(updateAdminBooking("b1", { learnerId: 12 }, failing, { actorId: 30 }), /no audit/);
  assert.equal(failing.updates.length, 0);
});

test("accounts with the same phone come first, as a suggestion only", async () => {
  const people = [
    { id: 1, name: "Sara A", email: "a@example.test", phone: "+201111111111" },
    { id: 2, name: "Sara B", email: "b@example.test", phone: "+201020646952" },
  ];
  const fake = db({ people });
  const found = await learnerMatches("b1", "sara", fake);
  assert.deepEqual(found.map((u) => [u.id, u.samePhone]), [[2, true], [1, false]]);
  assert.equal(found.some((u) => "phone" in u), false);
  assert.deepEqual((await learnerMatches("b1", "", fake)).map((u) => u.id), [2]);
  assert.equal(fake.updates.length, 0, "looking never links anything");
});

test("a test can be reviewed as A0, like reports and courses", () => {
  for (const band of BANDS) assert.equal(AssessmentReviewBodySchema.safeParse({ cefr: band }).success, true, band);
  assert.equal(AssessmentReviewBodySchema.safeParse({ cefr: "A3" }).success, false);
});

test("suggested levels: exact bands are used, whole levels give a choice, the rest suggest nothing", () => {
  const reviewed = (cefr) => suggestBand({ status: "reviewed", cefr });
  for (const band of BANDS) assert.equal(reviewed(band).band, band);
  for (const level of ["A1", "A2", "B1", "B2", "C1", "C2"]) {
    assert.deepEqual(reviewed(level), { level, band: null, options: [`${level}.1`, `${level}.2`] });
  }
  for (const none of [null, undefined, { status: "reviewed", cefr: null }, { status: "awaiting_review", cefr: "A2.1" }]) {
    assert.deepEqual(suggestBand(none), { level: null, band: null, options: [] });
  }
});

test("changed fields are named without their text", () => {
  const before = { band: "A1.1", skills: { speaking: null }, en: { note: "", canDo: ["a"] }, ar: {} };
  const after = { band: "A1.2", skills: { speaking: "A1.1" }, en: { note: "private", canDo: ["a"] }, ar: {} };
  assert.deepEqual(changedFields(before, after), ["band", "skills.speaking", "en.note"]);
  assert.deepEqual(changedFields(after, after), []);
});
