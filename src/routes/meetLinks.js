// Admin: lessons on Google Meet. Connect the one Google account that owns the
// links, choose which coaches use Google Meet, and see each lesson's link.
// Turning it off sends every lesson that hasn't started back to the Speexify
// classroom at once, with no new release.

import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import { audit } from "./admin/shared.js";
import {
  MEET_MODES,
  applyMeetMode,
  belongsOnMeet,
  googleCalendarFor,
  loadMeetSettings,
  makeTestLink,
  sealRefreshToken,
  syncMeetLinks,
} from "../services/meetLinks.js";
import {
  connectUrl,
  finishConnection,
  googleMeetConfiguration,
  newConnection,
  revokeConnection,
} from "../services/googleCalendarMeet.js";
import { coachGoogleAddress } from "../lib/lessonCall.js";
import { openSecret } from "../lib/secretBox.js";

const router = Router();
const admin = [requireAuth, requireAdmin];
const CONNECT_WITHIN_MS = 15 * 60_000;
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

const COACH = { id: true, name: true, email: true, role: true, googleMeetEmail: true, callsOnMeet: true };
const coachView = (coach) => ({
  id: coach.id, name: coach.name, email: coach.email, googleEmail: coachGoogleAddress(coach), onMeet: coach.callsOnMeet,
});

/** Run a round now, so the page shows the result; the usual one follows anyway. */
async function checkNow() {
  try {
    await syncMeetLinks();
  } catch (err) {
    logger.error({ err }, "[meet-links] check after a change failed");
  }
}

function lessonState(session, mode) {
  const link = session.meeting;
  if (link?.active) return "meet";
  if (link?.movedBackAt) return "moved_back";
  if (!belongsOnMeet(session, mode)) return "classroom";
  if (link?.status === "failed") return "failed";
  return link?.url ? "classroom" : "waiting";
}

async function overview() {
  const now = new Date();
  const settings = await loadMeetSettings();
  const mode = settings?.mode || "off";
  const [coaches, sessions] = await Promise.all([
    prisma.user.findMany({
      where: {
        isDisabled: false, deletedAt: null,
        OR: [{ role: "teacher" }, { googleMeetEmail: { not: null } }],
      },
      select: COACH, orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    prisma.session.findMany({
      where: { status: "scheduled", type: "ONE_ON_ONE", startAt: { gt: now } },
      select: {
        id: true, title: true, type: true, startAt: true, joinUrl: true,
        teacher: { select: { name: true, email: true, googleMeetEmail: true, callsOnMeet: true, isDisabled: true } },
        user: { select: { id: true, name: true } },
        meeting: { select: { url: true, active: true, status: true, movedBackAt: true, lastError: true, attempts: true } },
      },
      orderBy: { startAt: "asc" }, take: 500,
    }),
  ]);
  const lessons = sessions.map((session) => ({
    id: session.id, title: session.title, startAt: session.startAt,
    coachName: session.teacher?.name || null, learnerName: session.user?.name || null, learnerId: session.user?.id || null,
    state: lessonState(session, mode),
    url: session.meeting?.active ? session.meeting.url : null,
    error: session.meeting?.status === "failed" ? session.meeting.lastError : null,
  }));
  const config = googleMeetConfiguration();
  return {
    configured: config.enabled,
    redirectUrl: config.redirectUrl,
    connected: Boolean(settings?.refreshToken),
    googleEmail: settings?.googleEmail || null,
    connectedAt: settings?.connectedAt || null,
    problem: settings?.problem || null,
    mode,
    coaches: coaches.map(coachView),
    lessons,
  };
}

const answer = async (res) => {
  res.set("Cache-Control", "no-store");
  return res.json(await overview());
};

function route(message, work) {
  return async (req, res) => {
    try {
      return await work(req, res);
    } catch (err) {
      logger.error({ err }, `[meet-links] ${req.method} ${req.path} failed`);
      return res.status(500).json({ error: message });
    }
  };
}

router.get("/admin/meet-links", ...admin, route("Could not load Google Meet settings.", (_req, res) => answer(res)));

/** Only whether it's on, for the form that creates a class. */
router.get("/admin/meet-links/mode", ...admin, route("Could not load the Google Meet setting.", async (_req, res) => {
  const settings = await loadMeetSettings();
  res.set("Cache-Control", "no-store");
  return res.json({ mode: googleMeetConfiguration().enabled && settings?.refreshToken ? settings.mode : "off" });
}));

router.put("/admin/meet-links/mode", ...admin, route("Could not save the setting.", async (req, res) => {
  const mode = String(req.body?.mode || "");
  if (!MEET_MODES.includes(mode)) return res.status(400).json({ error: "Choose off, chosen coaches or everyone." });
  const settings = await loadMeetSettings();
  if (mode !== "off" && !settings?.refreshToken) return res.status(409).json({ error: "Connect a Google account first." });
  await prisma.meetLinkSettings.upsert({ where: { id: 1 }, create: { id: 1, mode }, update: { mode } });
  await audit(req.user.id, "meet_links_mode_changed", "MeetLinkSettings", 1, { from: settings?.mode || "off", to: mode });
  // Turning it off doesn't wait for Google, which may be what is down.
  await applyMeetMode({ mode });
  if (mode !== "off") await checkNow();
  return answer(res);
}));

router.patch("/admin/meet-links/coaches/:userId", ...admin, route("Could not save this coach.", async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ error: "Invalid user id" });
  const coach = await prisma.user.findUnique({ where: { id: userId }, select: COACH });
  if (!coach || !["teacher", "admin"].includes(coach.role)) return res.status(404).json({ error: "Coach not found" });
  const data = {};
  if (req.body?.googleEmail !== undefined) {
    const email = String(req.body.googleEmail || "").trim().toLowerCase();
    if (email && (email.length > 200 || !EMAIL.test(email))) return res.status(400).json({ error: "Write the Google address in full, like name@gmail.com." });
    data.googleMeetEmail = email || null;
  }
  if (req.body?.onMeet !== undefined) data.callsOnMeet = Boolean(req.body.onMeet);
  await prisma.user.update({ where: { id: userId }, data });
  await audit(req.user.id, "meet_links_coach_changed", "User", userId, {
    onMeet: data.callsOnMeet ?? coach.callsOnMeet, addressChanged: data.googleMeetEmail !== undefined && data.googleMeetEmail !== coach.googleMeetEmail,
  });
  await checkNow();
  return answer(res);
}));

// ── The Google account ─────────────────────────────────────────────────────

router.post("/admin/meet-links/connect", ...admin, route("Could not start connecting.", async (req, res) => {
  if (!googleMeetConfiguration().enabled) return res.status(409).json({ error: "The Google project isn't set up on the server yet." });
  const connection = newConnection();
  req.session.meetConnect = { state: connection.state, verifier: connection.verifier, at: Date.now() };
  return res.json({ url: connectUrl(connection) });
}));

const CONNECT_ERRORS = {
  scope: "Google was connected without every permission. Connect again and tick every box Google shows.",
  reconnect: "Google did not accept the connection. Try connecting again.",
};

router.post("/admin/meet-links/connect/finish", ...admin, route("Could not finish connecting.", async (req, res) => {
  const pending = req.session.meetConnect;
  delete req.session.meetConnect;
  const { code, state } = req.body || {};
  if (!pending || typeof code !== "string" || !code || state !== pending.state || Date.now() - pending.at > CONNECT_WITHIN_MS) {
    return res.status(400).json({ error: "This connection has expired. Start again." });
  }
  let connection;
  try {
    connection = await finishConnection({ code, verifier: pending.verifier });
  } catch (err) {
    if (!err.kind) throw err;
    logger.warn({ reason: err.message }, "[meet-links] connecting failed");
    return res.status(400).json({ error: CONNECT_ERRORS[err.kind] || "Google could not be reached. Try again." });
  }
  const before = await loadMeetSettings();
  // Links belong to the account that made them, so another account can't look
  // after them. Those lessons get new links from the new one.
  if (before?.googleEmail && before.googleEmail !== connection.email) await forgetLinks();
  const data = {
    googleEmail: connection.email, refreshToken: sealRefreshToken(connection.refreshToken),
    connectedAt: new Date(), connectedById: Number(req.user.id), pausedUntil: null, problem: null, problemAt: null,
  };
  await prisma.meetLinkSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  await audit(req.user.id, "meet_links_connected", "MeetLinkSettings", 1, { googleEmail: connection.email });
  await checkNow();
  return answer(res);
}));

/** Upcoming lessons only: a running lesson keeps its link to the end. */
const forgetLinks = () => prisma.sessionMeeting.deleteMany({
  where: { OR: [{ sessionId: null }, { session: { is: { OR: [{ status: "canceled" }, { status: "scheduled", startAt: { gt: new Date() } }] } } }] },
});

router.delete("/admin/meet-links/connection", ...admin, route("Could not disconnect the Google account.", async (req, res) => {
  const settings = await loadMeetSettings();
  if (settings?.refreshToken) {
    const refreshToken = openSecret(settings.refreshToken, { secret: googleMeetConfiguration().clientSecret, purpose: "google-meet-refresh-token" });
    if (refreshToken) {
      await revokeConnection({ refreshToken }).catch((err) => logger.warn({ reason: err.message }, "[meet-links] Google was not told about disconnecting"));
    }
    await prisma.meetLinkSettings.update({
      where: { id: 1 },
      data: { mode: "off", refreshToken: null, connectedAt: null, connectedById: null, pausedUntil: null, problem: null, problemAt: null },
    });
    await applyMeetMode({ mode: "off" });
    await audit(req.user.id, "meet_links_disconnected", "MeetLinkSettings", 1, { googleEmail: settings.googleEmail });
  }
  return answer(res);
}));

// ── Checks ─────────────────────────────────────────────────────────────────

const TEST_ERRORS = {
  reconnect: "Google says the account isn't connected any more. Connect it again.",
  setup: "Switch on the Google Calendar API and the Google Meet REST API in the Google project, wait a few minutes, then try again.",
  refused: "Google doesn't let this account make links that people can enter without asking.",
  busy: "Google is asking us to slow down. Try again in a few minutes.",
};

router.post("/admin/meet-links/test", ...admin, route("Could not make a test link.", async (req, res) => {
  const calendar = googleCalendarFor(await loadMeetSettings());
  if (!calendar) return res.status(409).json({ error: "Connect a Google account first." });
  const coachEmail = String(req.body?.googleEmail || "").trim().toLowerCase();
  if (coachEmail && !EMAIL.test(coachEmail)) return res.status(400).json({ error: "Write the Google address in full, like name@gmail.com." });
  try {
    const url = await makeTestLink({ coachEmail, calendar });
    if (!url) return res.status(502).json({ error: "Google made the event but no open Meet link. Try again in a minute." });
    return res.json({ url });
  } catch (err) {
    if (!err.kind) throw err;
    logger.warn({ reason: err.message }, "[meet-links] test link failed");
    return res.status(502).json({ error: TEST_ERRORS[err.kind] || "Google could not make a link. Try again in a minute." });
  }
}));

router.post("/admin/meet-links/sessions/:id/retry", ...admin, route("Could not try again.", async (req, res) => {
  const sessionId = Number(req.params.id);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return res.status(400).json({ error: "Invalid session id" });
  await prisma.sessionMeeting.updateMany({ where: { sessionId, url: null }, data: { nextTryAt: new Date() } });
  await prisma.meetLinkSettings.updateMany({ where: { id: 1 }, data: { pausedUntil: null } });
  await checkNow();
  return answer(res);
}));

export default router;
