// Placement reports. Admins, and the coaches who have taught a learner, write
// the learner's level report (English and Arabic, every line editable), save
// drafts and publish it. Learners read their current report on the dashboard
// and download it as a PDF.
//
// Who may do what is decided in placementReportAccess.js. Every change is
// saved together with its audit entry, so one can't happen without the other.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import {
  BANDS,
  PHRASES,
  changedFields,
  defaultReportContent,
  learnerPlacementState,
  parseReportContent,
  publishProblems,
  suggestBand,
  toReportView,
} from "../services/placementReportService.js";
import {
  canAccessLearner,
  coachRelationships,
  isStaff,
  reportPermissions,
  unlinkedTrials,
} from "../services/placementReportAccess.js";
import { sendPlacementReportNotification } from "../services/notificationsService.js";

const router = Router();

// Swapped in tests.
export const placementReportNotifier = { published: sendPlacementReportNotification };

const ENTITY = "PlacementReport";
const LearnerParams = z.object({ learnerId: z.coerce.number().int().positive() });
const ReportParams = z.object({ id: z.coerce.number().int().positive() });
const DefaultsQuery = z.object({ band: z.enum(BANDS) });
const Version = z.string().datetime().optional();

const learnerSelect = { id: true, name: true, email: true, role: true, language: true, isDisabled: true };

// Newest first by the date a report was first published, so hiding an old
// report and showing it again never puts it ahead of a newer one.
const CURRENT_FIRST = [{ publishedAt: "desc" }, { id: "desc" }];

class HttpError extends Error {
  constructor(status, error, extra = {}) {
    super(error);
    this.status = status;
    this.body = { error, ...extra };
  }
}

const NO_ACCESS = "You can only open reports for learners you've taught";
const CHANGED = "Someone else changed this report. Reload it to see their changes, then make yours again.";

function handle(label, message, fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof HttpError) return res.status(e.status).json(e.body);
      logger.error({ err: e }, `${label} error`);
      res.status(500).json({ error: message });
    }
  };
}

function requireStaff(req, res, next) {
  if (!isStaff(req.user)) return res.status(403).json({ error: "Coaches and admins only" });
  next();
}

function parseId(schema, params, error) {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new HttpError(400, error);
  return parsed.data;
}

function parseContent(body) {
  const parsed = parseReportContent(body?.content);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new HttpError(400, "Validation failed", { details });
  }
  return parsed.data;
}

/** The version of the report this person was looking at, if their page sent it. */
function parseVersion(body) {
  const parsed = Version.safeParse(body?.expectedUpdatedAt);
  if (!parsed.success) throw new HttpError(400, "Invalid report version");
  return parsed.data ? new Date(parsed.data) : null;
}

function assertComplete(content) {
  const details = publishProblems(content);
  if (details.length) {
    throw new HttpError(400, "Finish the report before the learner sees it", { code: "REPORT_INCOMPLETE", details });
  }
}

/**
 * The learner, after checking access. Coaches get the same answer for a
 * learner they haven't taught as for one who doesn't exist.
 */
async function loadLearner(req) {
  const { learnerId } = parseId(LearnerParams, req.params, "Invalid learner id");
  if (!(await canAccessLearner(prisma, req.user, learnerId))) throw new HttpError(403, NO_ACCESS);
  const learner = await prisma.user.findUnique({ where: { id: learnerId }, select: learnerSelect });
  if (!learner || learner.role !== "learner") throw new HttpError(404, "Learner not found");
  return learner;
}

/** A report this person may use for the given action, read inside the transaction. */
async function loadReport(tx, req, id, action) {
  const report = await tx.placementReport.findUnique({ where: { id } });
  const allowed = report && (await canAccessLearner(tx, req.user, report.learnerId));
  const permissions = allowed ? reportPermissions(req.user, report) : null;
  if (!permissions?.view) {
    throw req.user.role === "admin" ? new HttpError(404, "Report not found") : new HttpError(403, NO_ACCESS);
  }
  return { report, can: permissions[action] };
}

/** Saves only if nobody changed the report since it was read. */
async function updateUnchanged(tx, report, data) {
  const { count } = await tx.placementReport.updateMany({
    where: { id: report.id, status: report.status, updatedAt: report.updatedAt },
    data,
  });
  if (count !== 1) throw new HttpError(409, CHANGED, { code: "REPORT_CHANGED" });
  return tx.placementReport.findUnique({
    where: { id: report.id },
    include: { learner: { select: learnerSelect }, author: { select: { id: true, name: true } } },
  });
}

function assertVersion(report, expected) {
  if (expected && expected.getTime() !== new Date(report.updatedAt).getTime()) {
    throw new HttpError(409, CHANGED, { code: "REPORT_CHANGED" });
  }
}

// Records who did what, never the report's wording.
function record(tx, req, action, report, meta = {}) {
  return tx.audit.create({
    data: {
      actorId: req.user.id,
      action: `placement_report_${action}`,
      entity: ENTITY,
      entityId: report.id,
      meta: { learnerId: report.learnerId, actorRole: req.user.role, band: report.band, ...meta },
    },
  });
}

function toStaffView(req, report, learner, extra = {}) {
  return {
    ...toReportView(report, learner),
    author: report.author ? { id: report.author.id, name: report.author.name || "" } : null,
    permissions: reportPermissions(req.user, report),
    ...extra,
  };
}

const currentReport = (db, learnerId) =>
  db.placementReport.findFirst({ where: { learnerId, status: "published" }, orderBy: CURRENT_FIRST });

// Scores and level only. Answers, writing and recordings stay with admins.
function assessmentSummary(assessment) {
  if (!assessment) return null;
  const sections = assessment.reviewMeta?.placementResult?.sectionScores || {};
  const score = (value) => (Number.isFinite(value) ? value : null);
  return {
    status: assessment.status,
    cefr: assessment.status === "reviewed" ? assessment.cefr : null,
    score: assessment.score,
    sectionScores: {
      grammar: score(sections.language),
      reading: score(sections.reading),
      listening: score(sections.listening),
    },
    createdAt: assessment.createdAt,
  };
}

const latestAssessment = (learnerId) =>
  prisma.assessmentSubmission.findFirst({
    where: { userId: learnerId },
    orderBy: { createdAt: "desc" },
    select: { id: true, cefr: true, score: true, status: true, reviewMeta: true, createdAt: true },
  });

async function reportHistory(reportIds) {
  if (!reportIds.length) return new Map();
  const rows = await prisma.audit.findMany({
    where: { entity: ENTITY, entityId: { in: reportIds } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { entityId: true, action: true, meta: true, createdAt: true, actor: { select: { name: true } } },
  });
  const byReport = new Map(reportIds.map((id) => [id, []]));
  for (const row of rows) {
    byReport.get(row.entityId)?.push({
      action: row.action.replace(/^placement_report_/, ""),
      by: row.actor?.name || "",
      at: row.createdAt,
      changed: Array.isArray(row.meta?.changed) ? row.meta.changed : [],
    });
  }
  return byReport;
}

// Pages loaded before coaches had access still use the /admin addresses.
// They share the handlers below but stay admin-only.
router.use(["/admin/placement-reports", "/admin/learners/:learnerId/placement-reports"], requireAuth, requireAdmin);
const both = (path) => [path, `/admin${path}`];
const staff = [requireAuth, requireStaff];

// GET /api/placement-reports/learners  (a coach's learners and their reports)
router.get(
  "/placement-reports/learners",
  ...staff,
  handle("GET coach learners", "Failed to load your learners", async (req, res) => {
    // An admin viewing as a coach sees that coach's list.
    const coach =
      req.viewUserId === req.user.id
        ? req.user
        : await prisma.user.findUnique({ where: { id: req.viewUserId }, select: { id: true, role: true } });
    if (coach?.role !== "teacher") throw new HttpError(403, "Coaches only");

    const [relationships, trials] = await Promise.all([
      coachRelationships(prisma, coach.id),
      unlinkedTrials(prisma, coach.id),
    ]);
    const ids = [...relationships.keys()];
    const [learners, reports] = ids.length
      ? await Promise.all([
          prisma.user.findMany({
            where: { id: { in: ids }, role: "learner", isDisabled: false },
            select: { id: true, name: true, email: true },
          }),
          prisma.placementReport.findMany({
            where: { learnerId: { in: ids }, OR: [{ status: "published" }, { authorId: coach.id }] },
            orderBy: CURRENT_FIRST,
            select: { id: true, learnerId: true, authorId: true, status: true, band: true, publishedAt: true },
          }),
        ])
      : [[], []];

    const items = learners
      .map((learner) => {
        const mine = reports.filter((r) => r.learnerId === learner.id);
        const current = mine.find((r) => r.status === "published");
        return {
          id: learner.id,
          name: learner.name || learner.email || "",
          via: relationships.get(learner.id).kind,
          lastAt: relationships.get(learner.id).lastAt,
          current: current ? { band: current.band, publishedAt: current.publishedAt } : null,
          hasDraft: mine.some((r) => r.status === "draft" && r.authorId === coach.id),
        };
      })
      .sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt));

    res.json({
      learners: items,
      unlinkedTrials: trials.map((t) => ({ id: t.id, name: t.name, startAt: t.slot.startAt })),
    });
  })
);

// GET /api/placement-reports/defaults?band=B1.1
router.get(both("/placement-reports/defaults"), ...staff, (req, res) => {
  const query = DefaultsQuery.safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: "Unknown band" });
  res.json({
    bands: BANDS,
    phrases: PHRASES,
    content: defaultReportContent(query.data.band, { coachName: req.user?.name || "" }),
  });
});

// GET /api/learners/:learnerId/placement-reports
router.get(
  both("/learners/:learnerId/placement-reports"),
  ...staff,
  handle("GET placement reports", "Failed to load placement reports", async (req, res) => {
    const learner = await loadLearner(req);
    const [rows, assessment, current] = await Promise.all([
      prisma.placementReport.findMany({
        where: {
          learnerId: learner.id,
          ...(req.user.role === "admin" ? {} : { OR: [{ status: "published" }, { authorId: req.user.id }] }),
        },
        orderBy: { createdAt: "desc" },
        take: 20,
        include: { author: { select: { id: true, name: true } } },
      }),
      latestAssessment(learner.id),
      currentReport(prisma, learner.id),
    ]);
    const visible = rows.filter((r) => reportPermissions(req.user, r).view);
    const manageable = visible.filter((r) => reportPermissions(req.user, r).edit).map((r) => r.id);
    const history = await reportHistory(manageable);

    res.json({
      learner: { id: learner.id, name: learner.name || "", email: learner.email },
      latestAssessment: assessmentSummary(assessment),
      suggestion: suggestBand(assessment),
      viewerRole: req.user.role,
      bands: BANDS,
      phrases: PHRASES,
      reports: visible.map((r) =>
        toStaffView(req, r, learner, { isCurrent: r.id === current?.id, history: history.get(r.id) || [] })
      ),
    });
  })
);

// POST /api/learners/:learnerId/placement-reports  { content }
router.post(
  both("/learners/:learnerId/placement-reports"),
  ...staff,
  handle("POST placement report", "Failed to save the report", async (req, res) => {
    const learner = await loadLearner(req);
    if (learner.isDisabled) throw new HttpError(409, "This learner's account is disabled");
    const content = parseContent(req.body);
    // A coach signs as themselves. Admins can write on a coach's behalf.
    if (req.user.role !== "admin") content.coachName = String(req.user.name || "").slice(0, 80);

    const report = await prisma.$transaction(async (tx) => {
      const created = await tx.placementReport.create({
        data: { learnerId: learner.id, authorId: req.user.id, status: "draft", band: content.band, content },
      });
      await record(tx, req, "create", created);
      return created;
    });
    const author = { id: req.user.id, name: req.user.name };
    res.status(201).json({ report: toStaffView(req, { ...report, author }, learner) });
  })
);

// PUT /api/placement-reports/:id  { content, expectedUpdatedAt }
// A published report can be corrected too; the learner sees the change at once.
router.put(
  both("/placement-reports/:id"),
  ...staff,
  handle("PUT placement report", "Failed to save the report", async (req, res) => {
    const { id } = parseId(ReportParams, req.params, "Invalid report id");
    const updated = await prisma.$transaction(async (tx) => {
      const { report, can } = await loadReport(tx, req, id, "edit");
      if (!can) throw new HttpError(403, "Only the coach who wrote this report, or an admin, can change it");
      const content = parseContent(req.body);
      assertVersion(report, parseVersion(req.body));
      if (req.user.role !== "admin") content.coachName = report.content?.coachName || "";
      if (report.status === "published") assertComplete(content);

      const changed = changedFields(report.content, content);
      const saved = await updateUnchanged(tx, report, { band: content.band, content });
      if (changed.length) {
        await record(tx, req, "update", saved, {
          changed,
          status: report.status,
          ...(report.band !== saved.band ? { previousBand: report.band } : {}),
        });
      }
      return saved;
    });
    res.json({ report: toStaffView(req, updated, updated.learner) });
  })
);

// POST /api/placement-reports/:id/publish  { expectedUpdatedAt }
router.post(
  both("/placement-reports/:id/publish"),
  ...staff,
  handle("POST publish placement report", "Failed to publish the report", async (req, res) => {
    const { id } = parseId(ReportParams, req.params, "Invalid report id");
    const { updated, firstPublish } = await prisma.$transaction(async (tx) => {
      const { report, can } = await loadReport(tx, req, id, "publish");
      if (report.status === "published") {
        // Publishing twice (a double click, say) changes nothing.
        const row = await tx.placementReport.findUnique({
          where: { id },
          include: { learner: { select: learnerSelect }, author: { select: { id: true, name: true } } },
        });
        return { updated: row, firstPublish: false };
      }
      if (!can) throw new HttpError(403, "Only the coach who wrote this report, or an admin, can publish it");
      assertVersion(report, parseVersion(req.body));
      assertComplete(report.content);

      // Showing a hidden report again keeps its first date, so it doesn't
      // replace a newer report, and the learner isn't told twice.
      const first = !report.publishedAt;
      const saved = await updateUnchanged(tx, report, {
        status: "published",
        publishedAt: first ? new Date() : report.publishedAt,
      });
      await record(tx, req, first ? "publish" : "republish", saved);
      return { updated: saved, firstPublish: first };
    });

    if (firstPublish) {
      try {
        await placementReportNotifier.published({ report: updated, learner: updated.learner });
      } catch (e) {
        logger.error({ err: e, reportId: updated.id }, "placement report notification failed");
      }
    }
    const current = await currentReport(prisma, updated.learnerId);
    res.json({
      report: toStaffView(req, updated, updated.learner, { isCurrent: current?.id === updated.id }),
      notified: firstPublish,
    });
  })
);

// POST /api/placement-reports/:id/unpublish  (hides it from the learner)
router.post(
  both("/placement-reports/:id/unpublish"),
  ...staff,
  handle("POST unpublish placement report", "Failed to unpublish the report", async (req, res) => {
    const { id } = parseId(ReportParams, req.params, "Invalid report id");
    const updated = await prisma.$transaction(async (tx) => {
      const { report, can } = await loadReport(tx, req, id, "hide");
      if (report.status !== "published" && reportPermissions(req.user, report).edit) {
        return tx.placementReport.findUnique({
          where: { id },
          include: { learner: { select: learnerSelect }, author: { select: { id: true, name: true } } },
        });
      }
      if (!can) throw new HttpError(403, "Only the coach who wrote this report, or an admin, can hide it");
      assertVersion(report, parseVersion(req.body));
      const saved = await updateUnchanged(tx, report, { status: "draft" });
      await record(tx, req, "hide", saved);
      return saved;
    });
    res.json({ report: toStaffView(req, updated, updated.learner) });
  })
);

// DELETE /api/placement-reports/:id
// Drafts only. Once a learner has seen a report, only an admin can delete it.
router.delete(
  both("/placement-reports/:id"),
  ...staff,
  handle("DELETE placement report", "Failed to delete the report", async (req, res) => {
    const { id } = parseId(ReportParams, req.params, "Invalid report id");
    await prisma.$transaction(async (tx) => {
      const { report, can } = await loadReport(tx, req, id, "delete");
      if (report.status === "published") throw new HttpError(409, "Hide the report before deleting it");
      if (!can) throw new HttpError(403, "Only an admin can delete this report");
      const { count } = await tx.placementReport.deleteMany({
        where: { id: report.id, status: report.status, updatedAt: report.updatedAt },
      });
      if (count !== 1) throw new HttpError(409, CHANGED, { code: "REPORT_CHANGED" });
      await record(tx, req, "delete", report);
    });
    res.json({ ok: true });
  })
);

// GET /api/me/placement-report
// The learner's current report and where they are, in one answer, so a page
// never has to guess from two requests.
router.get(
  "/me/placement-report",
  requireAuth,
  handle("GET /me/placement-report", "Failed to load your report", async (req, res) => {
    const learnerId = req.viewUserId || req.user.id;
    const [report, learner, assessment] = await Promise.all([
      currentReport(prisma, learnerId),
      prisma.user.findUnique({ where: { id: learnerId }, select: { id: true, name: true } }),
      prisma.assessmentSubmission.findFirst({
        where: { userId: learnerId },
        orderBy: { createdAt: "desc" },
        select: { status: true, createdAt: true },
      }),
    ]);
    res.json({
      report: report ? toReportView(report, learner) : null,
      state: learnerPlacementState(report, assessment),
    });
  })
);

export default router;
