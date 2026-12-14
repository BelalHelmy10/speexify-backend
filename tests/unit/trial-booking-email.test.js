import test from "node:test";
import assert from "node:assert/strict";
import { adminTrialBookingEmail, formatTrialPhone } from "../../src/services/emailTemplates.js";

const booking = { id: "44a24e3b-0000-4000-8000-000000000000", name: "بلال", phone: "+201094232714", locale: "ar", timezone: "Africa/Cairo", status: "RESERVED", slot: { startAt: "2026-11-29T10:00:00Z", endAt: "2026-11-29T10:30:00Z" } };

test("the team's trial email reads left to right with a readable number and noon as 12:00 pm", () => {
  assert.equal(formatTrialPhone("+201094232714"), "+20 109 423 2714");
  const { subject, html } = adminTrialBookingEmail({ booking, action: "booked", trainerName: "Ahmed Yasser" });
  assert.equal(subject, "Trial booked: بلال · Sun, 29 Nov, 12:00 pm (Cairo)");
  assert.match(html, /^<div lang="en" dir="ltr"/);
  assert.ok(!html.includes('dir="rtl"'));
  assert.ok(html.includes("+20 109 423 2714") && html.includes("12:00 pm – 12:30 pm") && html.includes("Ahmed Yasser") && html.includes("44A24E3B"));
  assert.ok(html.includes("https://wa.me/201094232714?text="), "WhatsApp button goes to the learner");
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html + subject), "no emojis");
});

test("cancellations and moves get their own wording, and names cannot inject HTML", () => {
  const cancelled = adminTrialBookingEmail({ booking: { ...booking, name: "<b>x</b>" }, action: "cancelled" });
  assert.match(cancelled.subject, /^Trial cancelled:/);
  assert.ok(cancelled.html.includes("Not assigned yet") && !cancelled.html.includes("<b>x</b>"));
  assert.match(adminTrialBookingEmail({ booking, action: "rescheduled" }).subject, /^Trial moved:/);
});

test("a booked trial says it's already scheduled; one that waits says why", () => {
  const booked = adminTrialBookingEmail({ booking, action: "booked", trainerName: "Ahmed Yasser" });
  assert.ok(booked.html.includes("already on the trainer’s timetable"));
  const waiting = adminTrialBookingEmail({ booking, action: "waiting", reason: "NO_TRAINER" });
  assert.match(waiting.subject, /^Trial needs you:/);
  assert.ok(waiting.html.includes("This time has no trainer on it.") && waiting.html.includes("Set it to Confirmed"));
  // "reserved" is still understood, as a booking that waits.
  assert.match(adminTrialBookingEmail({ booking, action: "reserved" }).subject, /^Trial needs you:/);
  const moved = adminTrialBookingEmail({ booking, action: "rescheduled", scheduled: true });
  assert.ok(moved.html.includes("The classroom session moved with it") && !moved.html.includes("mark the booking Confirmed"));
});
