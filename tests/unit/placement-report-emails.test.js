import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../src/lib/prisma.js";
import { sendPlacementReportNotification } from "../../src/services/notificationsService.js";
import { placementReportEmail } from "../../src/services/emailTemplates.js";

async function publish(learner, { failOn = null } = {}) {
  const original = {
    notification: { ...prisma.notification }, delivery: { ...prisma.notificationDelivery },
    suppression: { ...prisma.emailSuppression }, user: { ...prisma.user },
  };
  const inApp = [];
  const emails = [];
  prisma.user.findUnique = async () => ({ id: 10, notificationPreferences: null });
  prisma.notification.create = async ({ data }) => { inApp.push(data); return { id: 1, ...data }; };
  prisma.emailSuppression.findMany = async () => [];
  prisma.notificationDelivery.create = async ({ data }) => {
    if (failOn && data.bodyHtml.includes(`lang="${failOn}"`)) throw new Error("made-up queue failure");
    emails.push(data);
    return { id: emails.length };
  };
  try {
    await sendPlacementReportNotification({ report: { id: 7, band: "A2.1" }, learner });
  } finally {
    Object.assign(prisma.notification, original.notification);
    Object.assign(prisma.notificationDelivery, original.delivery);
    Object.assign(prisma.emailSuppression, original.suppression);
    Object.assign(prisma.user, original.user);
  }
  return { inApp, emails };
}
const learner = (over = {}) => ({ id: 10, name: "Mariam", email: "mariam@example.test", language: "en", ...over });

test("a published report sends an English email, then an Arabic one, whatever the account language", async () => {
  for (const language of ["en", "ar", null]) {
    const { inApp, emails } = await publish(learner({ language }));
    assert.equal(inApp.length, 1, "still one in-app notification");
    assert.deepEqual(emails.map((e) => e.bodyHtml.match(/lang="(\w+)" dir="(\w+)"/).slice(1)), [["en", "ltr"], ["ar", "rtl"]], `account: ${language}`);
    assert.ok(emails.every((e) => e.recipient === "mariam@example.test" && e.userId === 10 && e.eventType === "placement_report_published"));
    assert.match(emails[0].bodyHtml, /href="[^"]*[^r]\/dashboard\/level"/);
    assert.match(emails[1].bodyHtml, /href="[^"]*\/ar\/dashboard\/level"/);
    assert.ok(emails.every((e) => e.bodyHtml.includes("A2.1")));
  }
});

test("if one email can't be queued, the other still is", async () => {
  for (const [failOn, sent] of [["en", "ar"], ["ar", "en"]]) {
    const { inApp, emails } = await publish(learner(), { failOn });
    assert.equal(inApp.length, 1);
    assert.deepEqual(emails.map((e) => e.bodyHtml.match(/lang="(\w+)"/)[1]), [sent]);
  }
});

test("a learner with no email address still gets the in-app notification", async () => {
  const { inApp, emails } = await publish(learner({ email: null }));
  assert.equal(inApp.length, 1);
  assert.equal(emails.length, 0);
});

test("apart from the learner's name and the shared sign-off, no Arabic line mixes in English; names can't add HTML", () => {
  const { subject, html } = placementReportEmail({ name: "<b>x</b>", band: "A2.1", locale: "ar" });
  assert.doesNotMatch(subject, /[A-Za-z0-9]/);
  assert.ok(!html.includes("<b>x</b>"));
  const lines = [...html.matchAll(/<(p|h2)[^>]*>([\s\S]*?)<\/\1>/g)]
    .map((m) => m[2].replace(/<bdi>[\s\S]*?<\/bdi>/g, "").replace(/<[^>]+>/g, "").trim())
    .filter((text) => text && !text.includes("فريق"));
  assert.ok(lines.includes("A2.1"), "the level has its own line");
  for (const line of lines) assert.ok(!(/[A-Za-z]/.test(line) && /[؀-ۿ]/.test(line)), line);
});
