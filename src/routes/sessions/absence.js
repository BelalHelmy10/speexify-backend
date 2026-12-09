// src/routes/sessions/absence.js
// A learner didn't come to class.
//
//   POST   /sessions/:id/absence              trainer/admin: mark learners absent, with an optional note
//   DELETE /sessions/:id/absence/:learnerId   trainer/admin: undo, the learner was there after all
//
// An absent learner needs no homework. When every learner was absent the
// session needs no feedback either: it leaves the trainer's after-class cards
// and the trainer is paid for it (see services/payHold.js); for a trial the
// learner didn't come to, the trainer is paid half. Each absence goes to the
// admin's /admin/absences list to review.

import { z } from "zod";
import { Router, prisma, requireAuth, logger, audit } from "./_shared.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { ADMIN_ALERT_TYPES, notifyAdmins } from "../../services/adminAlertsService.js";
import { everyoneAbsent } from "../../services/payHold.js";
import { syncTrialNoShowPay } from "../../services/teacherEarningsService.js";

const router = Router();

const SessionParams = z.object({ id: z.coerce.number().int().positive() });
const UndoParams = SessionParams.extend({ learnerId: z.coerce.number().int().positive() });
const MarkBody = z
  .object({
    learnerIds: z.array(z.coerce.number().int().positive()).min(1).max(50),
    note: z.preprocess((v) => (v == null ? "" : v), z.string().trim().max(500)).default(""),
  })
  .strict();

const ABSENT = new Set(["no_show", "excused"]);

/** A trial's pay follows attendance: half when the learner didn't come. */
async function syncTrialPay(sessionId) {
  try {
    return await syncTrialNoShowPay(sessionId, prisma);
  } catch (e) {
    logger.error({ err: e, sessionId }, "trial no-show pay update failed");
    return null;
  }
}

async function loadSession(id) {
  return prisma.session.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      type: true,
      status: true,
      startAt: true,
      teacherId: true,
      userId: true,
      participants: { select: { userId: true, status: true } },
    },
  });
}

/** Load the session and check the caller may mark attendance on it. */
async function sessionForAbsence(req, res) {
  const session = await loadSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return null;
  }
  if (!(req.user.role === "admin" || session.teacherId === req.user.id)) {
    res.status(403).json({ error: "Only the session's trainer can do this" });
    return null;
  }
  if (session.status === "canceled" || session.type === "TRAINING") {
    res.status(400).json({ error: "This session can't take attendance" });
    return null;
  }
  if (new Date(session.startAt) > new Date()) {
    res.status(400).json({ error: "The session hasn't started yet" });
    return null;
  }
  return session;
}

/** Learners booked on the session (cancelled bookings aside). */
function bookedLearnerIds(session) {
  const ids = new Set(
    (session.participants || []).filter((p) => p.status !== "canceled").map((p) => p.userId)
  );
  const ownerRow = (session.participants || []).find((p) => p.userId === session.userId);
  if (session.userId && ownerRow?.status !== "canceled") ids.add(session.userId);
  return ids;
}

router.post(
  "/sessions/:id/absence",
  requireAuth,
  validateRequest({ params: SessionParams, body: MarkBody }),
  async (req, res) => {
    try {
      const session = await sessionForAbsence(req, res);
      if (!session) return;

      const booked = bookedLearnerIds(session);
      const learnerIds = [...new Set(req.body.learnerIds)];
      if (learnerIds.some((id) => !booked.has(id))) {
        return res.status(400).json({ error: "That learner isn't booked on this session" });
      }

      const now = new Date();
      const note = req.body.note || null;
      const absence = {
        status: "no_show",
        attendedAt: null,
        absenceMarkedAt: now,
        absenceMarkedById: req.user.id,
        absenceNote: note,
        absenceReviewedAt: null,
        absenceReviewedById: null,
      };
      await prisma.$transaction(
        learnerIds.map((userId) =>
          // The old one-to-one shape has no participant row for the learner yet.
          prisma.sessionParticipant.upsert({
            where: { sessionId_userId: { sessionId: session.id, userId } },
            update: absence,
            create: { sessionId: session.id, userId, ...absence },
          })
        )
      );

      const after = await loadSession(session.id);
      const allAbsent = everyoneAbsent(after);
      const trialPay = await syncTrialPay(session.id);
      // Already paid in full: the half can't be taken off by itself.
      const paidNote = trialPay?.noShow && trialPay.paid
        ? " · Trial no-show, but the trainer was already paid in full: adjust their pay by hand"
        : "";

      await audit(req.user.id, "session_learner_marked_absent", "Session", session.id, {
        learnerIds,
        note,
        everyoneAbsent: allAbsent,
      });

      try {
        const learners = await prisma.user.findMany({
          where: { id: { in: learnerIds } },
          select: { name: true, email: true },
        });
        await notifyAdmins({
          type: ADMIN_ALERT_TYPES.SESSION_ATTENTION,
          title: `${learnerIds.length === 1 ? "Learner" : `${learnerIds.length} learners`} marked absent`,
          body: `${learners.map((l) => l.name || l.email).join(", ")} · “${session.title}”${note ? ` · ${note}` : ""}${paidNote}`,
          severity: "warning",
          adminPath: "/admin/absences",
          data: { sessionId: session.id, learnerIds },
          dedupeKey: `session-absence:${session.id}:${learnerIds.sort((a, b) => a - b).join("-")}:${now.getTime()}`,
          dedupeWindowMs: null,
        });
      } catch (e) {
        logger.error({ err: e, sessionId: session.id }, "absence admin alert failed");
      }

      return res.json({ ok: true, learnerIds, everyoneAbsent: allAbsent });
    } catch (e) {
      logger.error({ err: e }, "POST /sessions/:id/absence error");
      return res.status(500).json({ error: "Couldn't save the absence" });
    }
  }
);

router.delete(
  "/sessions/:id/absence/:learnerId",
  requireAuth,
  validateRequest({ params: UndoParams }),
  async (req, res) => {
    try {
      const session = await sessionForAbsence(req, res);
      if (!session) return;
      const learnerId = Number(req.params.learnerId);
      const row = session.participants.find((p) => p.userId === learnerId);
      if (!row || !ABSENT.has(row.status)) {
        return res.status(409).json({ error: "That learner isn't marked absent" });
      }

      await prisma.sessionParticipant.update({
        where: { sessionId_userId: { sessionId: session.id, userId: learnerId } },
        data: {
          status: "attended",
          attendedAt: new Date(),
          absenceMarkedAt: null,
          absenceMarkedById: null,
          absenceNote: null,
          absenceReviewedAt: null,
          absenceReviewedById: null,
        },
      });
      await syncTrialPay(session.id);
      await audit(req.user.id, "session_learner_absence_undone", "Session", session.id, {
        learnerId,
        previousStatus: row.status,
      });
      return res.json({ ok: true });
    } catch (e) {
      logger.error({ err: e }, "DELETE /sessions/:id/absence/:learnerId error");
      return res.status(500).json({ error: "Couldn't undo the absence" });
    }
  }
);

export default router;
