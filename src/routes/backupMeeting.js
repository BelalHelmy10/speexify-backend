// Plan B routes: a teacher's permanent Google Meet link, the admin check of
// it, and moving a live lesson to it when the Speexify classroom fails.

import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import { audit } from "./admin/shared.js";
import {
  BACKUP_MEETING_REASONS,
  activeLearnerIds,
  backupMeetingMessage,
  backupWhatsAppConfiguration,
  isBackupWindowOpen,
  normalizeMeetUrl,
  notifyLearnersOfBackup,
} from "../services/backupMeetingService.js";

const router = Router();
const STAFF_ROLES = new Set(["teacher", "admin"]);
const INVALID_LINK = "Paste a Google Meet link like meet.google.com/abc-defg-hij.";

function parseId(raw) {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function teacherLink(user) {
  return {
    url: user?.backupMeetingUrl || null,
    checkedAt: user?.backupMeetingCheckedAt || null,
  };
}

// ── The teacher's own link ──────────────────────────────────────────────────

router.get("/me/backup-meeting", requireAuth, async (req, res) => {
  if (!STAFF_ROLES.has(req.user?.role)) return res.status(403).json({ error: "Only teachers have a backup meeting link" });
  const user = await prisma.user.findUnique({
    where: { id: Number(req.user.id) },
    select: { backupMeetingUrl: true, backupMeetingCheckedAt: true },
  });
  return res.json(teacherLink(user));
});

router.put("/me/backup-meeting", requireAuth, async (req, res) => {
  try {
    if (!STAFF_ROLES.has(req.user?.role)) return res.status(403).json({ error: "Only teachers have a backup meeting link" });
    const raw = String(req.body?.url ?? "").trim();
    const url = raw ? normalizeMeetUrl(raw) : null;
    if (raw && !url) return res.status(400).json({ error: INVALID_LINK });
    const current = await prisma.user.findUnique({ where: { id: Number(req.user.id) }, select: { backupMeetingUrl: true, backupMeetingCheckedAt: true } });
    // A new link needs a new check; saving the same link keeps the old one.
    const changed = (current?.backupMeetingUrl || null) !== url;
    const user = await prisma.user.update({
      where: { id: Number(req.user.id) },
      data: changed ? { backupMeetingUrl: url, backupMeetingCheckedAt: null, backupMeetingCheckedById: null } : {},
      select: { backupMeetingUrl: true, backupMeetingCheckedAt: true },
    });
    return res.json(teacherLink(user));
  } catch (err) {
    logger.error({ err }, "PUT /me/backup-meeting failed");
    return res.status(500).json({ error: "Could not save your backup link" });
  }
});

// ── Admin: see every teacher's link and mark it checked ────────────────────

router.get("/admin/backup-meetings", requireAuth, requireAdmin, async (_req, res) => {
  const teachers = await prisma.user.findMany({
    where: { role: { in: ["teacher", "admin"] }, isDisabled: false, deletedAt: null },
    select: { id: true, name: true, email: true, role: true, backupMeetingUrl: true, backupMeetingCheckedAt: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  // The last 30 days of switches, so the team can see which problem
  // happens most and fix it at the source.
  const recent = await prisma.session.findMany({
    where: { backupMeetingAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60_000) } },
    select: { id: true, title: true, startAt: true, backupMeetingAt: true, backupMeetingReason: true, backupMeetingNote: true, teacher: { select: { name: true } } },
    orderBy: { backupMeetingAt: "desc" },
    take: 100,
  });
  return res.json({
    recent: recent.map((s) => ({ id: s.id, title: s.title, startAt: s.startAt, at: s.backupMeetingAt, reason: s.backupMeetingReason, note: s.backupMeetingNote, teacherName: s.teacher?.name || null })),
    teachers: teachers
      .filter((t) => t.role === "teacher" || t.backupMeetingUrl)
      .map((t) => ({ id: t.id, name: t.name, email: t.email, role: t.role, ...teacherLink(t) })),
  });
});

router.patch("/admin/backup-meetings/:userId", requireAuth, requireAdmin, async (req, res) => {
  try {
    const userId = parseId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "Invalid user id" });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, backupMeetingUrl: true } });
    if (!user || !STAFF_ROLES.has(user.role)) return res.status(404).json({ error: "Teacher not found" });

    const data = {};
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "url")) {
      const raw = String(req.body.url ?? "").trim();
      const url = raw ? normalizeMeetUrl(raw) : null;
      if (raw && !url) return res.status(400).json({ error: INVALID_LINK });
      if (url !== user.backupMeetingUrl) Object.assign(data, { backupMeetingUrl: url, backupMeetingCheckedAt: null, backupMeetingCheckedById: null });
    }
    if (req.body?.checked !== undefined) {
      const link = data.backupMeetingUrl !== undefined ? data.backupMeetingUrl : user.backupMeetingUrl;
      if (req.body.checked && !link) return res.status(400).json({ error: "This teacher has no backup link to check yet." });
      Object.assign(data, req.body.checked
        ? { backupMeetingCheckedAt: new Date(), backupMeetingCheckedById: Number(req.user.id) }
        : { backupMeetingCheckedAt: null, backupMeetingCheckedById: null });
    }
    const updated = await prisma.user.update({
      where: { id: userId }, data,
      select: { id: true, name: true, email: true, role: true, backupMeetingUrl: true, backupMeetingCheckedAt: true },
    });
    await audit(req.user.id, "backup_meeting_link_updated", "User", userId, { checked: req.body?.checked, urlChanged: data.backupMeetingUrl !== undefined });
    return res.json({ id: updated.id, name: updated.name, email: updated.email, role: updated.role, ...teacherLink(updated) });
  } catch (err) {
    logger.error({ err }, "PATCH /admin/backup-meetings/:userId failed");
    return res.status(500).json({ error: "Could not update the backup link" });
  }
});

// ── A lesson: read, switch, undo ───────────────────────────────────────────

const SESSION_SELECT = {
  id: true, title: true, status: true, startAt: true, endAt: true, userId: true, teacherId: true,
  backupMeetingUrl: true, backupMeetingAt: true, backupMeetingById: true, backupMeetingReason: true,
  teacher: { select: { id: true, name: true, backupMeetingUrl: true } },
  participants: { select: { userId: true, status: true } },
};

function sessionAccess(req, session) {
  const viewerId = Number(req.user?.id);
  const isAdmin = req.user?.role === "admin";
  const isTeacher = session.teacherId === viewerId;
  const isLearner = activeLearnerIds(session).includes(viewerId);
  return { isAdmin, isTeacher, isLearner, canSwitch: isAdmin || isTeacher };
}

function sessionState(session, { canSwitch }) {
  const active = Boolean(session.backupMeetingUrl);
  return {
    active,
    url: session.backupMeetingUrl || null,
    switchedAt: session.backupMeetingAt || null,
    teacherName: session.teacher?.name || null,
    ...(canSwitch ? {
      reason: session.backupMeetingReason || null,
      teacherLink: session.teacher?.backupMeetingUrl || null,
      message: active ? backupMeetingMessage({ url: session.backupMeetingUrl, teacherName: session.teacher?.name }) : null,
    } : {}),
  };
}

async function loadSession(req, res) {
  const sessionId = parseId(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid session id" }); return null; }
  const session = await prisma.session.findUnique({ where: { id: sessionId }, select: SESSION_SELECT });
  if (!session) { res.status(404).json({ error: "Session not found" }); return null; }
  const access = sessionAccess(req, session);
  if (!access.isAdmin && !access.isTeacher && !access.isLearner) { res.status(403).json({ error: "Not allowed" }); return null; }
  return { session, access };
}

// Learners poll this from the classroom, so it stays small and cheap.
router.get("/sessions/:id/backup-meeting", requireAuth, async (req, res) => {
  try {
    const loaded = await loadSession(req, res);
    if (!loaded) return;
    return res.json(sessionState(loaded.session, loaded.access));
  } catch (err) {
    logger.error({ err }, "GET /sessions/:id/backup-meeting failed");
    return res.status(500).json({ error: "Could not load the backup meeting" });
  }
});

router.post("/sessions/:id/backup-meeting", requireAuth, async (req, res) => {
  try {
    const loaded = await loadSession(req, res);
    if (!loaded) return;
    const { session, access } = loaded;
    if (!access.canSwitch) return res.status(403).json({ error: "Only the lesson's teacher can move it to the backup link" });
    if (session.status === "canceled" || session.status === "completed") {
      return res.status(409).json({ error: "This lesson has already ended." });
    }
    if (!isBackupWindowOpen(session)) {
      return res.status(409).json({ error: "You can move a lesson to the backup link from 30 minutes before it starts until it ends." });
    }

    const reason = String(req.body?.reason || "");
    if (!BACKUP_MEETING_REASONS.includes(reason)) return res.status(400).json({ error: "Choose what went wrong." });
    const note = String(req.body?.note || "").trim().slice(0, 500) || null;

    // The teacher's saved link, unless they paste one now (for example a
    // teacher who hasn't saved one yet). A pasted link is saved for next time.
    const pasted = String(req.body?.url || "").trim();
    const url = pasted ? normalizeMeetUrl(pasted) : session.teacher?.backupMeetingUrl || null;
    if (pasted && !url) return res.status(400).json({ error: INVALID_LINK });
    if (!url) return res.status(400).json({ error: "Add your Google Meet link first.", code: "NO_BACKUP_LINK" });
    if (pasted && access.isTeacher && !session.teacher?.backupMeetingUrl) {
      await prisma.user.update({ where: { id: session.teacherId }, data: { backupMeetingUrl: url } });
    }

    // Switching again with the same link (a double click, a second learner
    // reporting) changes nothing and does not message learners twice.
    if (session.backupMeetingUrl === url) {
      return res.json({ ...sessionState(session, access), notified: null, alreadyActive: true });
    }

    const now = new Date();
    const updated = await prisma.session.update({
      where: { id: session.id },
      data: { backupMeetingUrl: url, backupMeetingAt: now, backupMeetingById: Number(req.user.id), backupMeetingReason: reason, backupMeetingNote: note },
      select: SESSION_SELECT,
    });
    await audit(req.user.id, "session_backup_meeting_started", "Session", session.id, { reason, note });

    const notified = await notifyLearnersOfBackup({ session: updated, url, teacherName: updated.teacher?.name, now });
    logger.info({ sessionId: session.id, reason, ...notified }, "[backup-meeting] lesson moved to Google Meet");
    return res.json({
      ...sessionState(updated, access),
      notified: { ...notified, whatsappConfigured: backupWhatsAppConfiguration().enabled },
    });
  } catch (err) {
    logger.error({ err }, "POST /sessions/:id/backup-meeting failed");
    return res.status(500).json({ error: "Could not move the lesson to the backup link" });
  }
});

// The classroom works again: learners go back to the Speexify classroom. The
// record of the switch (time, reason) stays for admin.
router.delete("/sessions/:id/backup-meeting", requireAuth, async (req, res) => {
  try {
    const loaded = await loadSession(req, res);
    if (!loaded) return;
    const { session, access } = loaded;
    if (!access.canSwitch) return res.status(403).json({ error: "Only the lesson's teacher can do this" });
    const updated = await prisma.session.update({ where: { id: session.id }, data: { backupMeetingUrl: null }, select: SESSION_SELECT });
    await audit(req.user.id, "session_backup_meeting_ended", "Session", session.id, {});
    return res.json(sessionState(updated, access));
  } catch (err) {
    logger.error({ err }, "DELETE /sessions/:id/backup-meeting failed");
    return res.status(500).json({ error: "Could not return to the classroom" });
  }
});

export default router;
