// Placement reports. Admins write a learner's level report (English and
// Arabic, every line editable), save drafts and publish it. Learners read
// their latest published report on the dashboard and download it as a PDF.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import {
  BANDS,
  PHRASES,
  defaultReportContent,
  parseReportContent,
  toReportView,
} from "../services/placementReportService.js";
import { sendPlacementReportNotification } from "../services/notificationsService.js";

const router = Router();

// Swapped in tests.
export const placementReportNotifier = { published: sendPlacementReportNotification };

const LearnerParams = z.object({ learnerId: z.coerce.number().int().positive() });
const ReportParams = z.object({ id: z.coerce.number().int().positive() });
const DefaultsQuery = z.object({ band: z.enum(BANDS) });

const learnerSelect = { id: true, name: true, email: true, role: true, language: true };

function zodDetails(error) {
  return error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

function parseContentOr400(body, res) {
  const parsed = parseReportContent(body?.content);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: zodDetails(parsed.error) });
    return null;
  }
  return parsed.data;
}

async function loadReport(req, res) {
  const params = ReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid report id" });
    return null;
  }
  const report = await prisma.placementReport.findUnique({ where: { id: params.data.id } });
  if (!report) {
    res.status(404).json({ error: "Report not found" });
    return null;
  }
  return report;
}

// GET /api/admin/placement-reports/defaults?band=B1.1
router.get("/admin/placement-reports/defaults", requireAuth, requireAdmin, (req, res) => {
  const query = DefaultsQuery.safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: "Unknown band" });
  res.json({
    bands: BANDS,
    phrases: PHRASES,
    content: defaultReportContent(query.data.band, { coachName: req.user?.name || "" }),
  });
});

// GET /api/admin/learners/:learnerId/placement-reports
router.get("/admin/learners/:learnerId/placement-reports", requireAuth, requireAdmin, async (req, res) => {
  try {
    const params = LearnerParams.safeParse(req.params);
    if (!params.success) return res.status(400).json({ error: "Invalid learner id" });
    const learner = await prisma.user.findUnique({ where: { id: params.data.learnerId }, select: learnerSelect });
    if (!learner) return res.status(404).json({ error: "Learner not found" });

    const [reports, assessment] = await Promise.all([
      prisma.placementReport.findMany({
        where: { learnerId: learner.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.assessmentSubmission.findFirst({
        where: { userId: learner.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, cefr: true, score: true, status: true, createdAt: true },
      }),
    ]);

    res.json({
      learner: { id: learner.id, name: learner.name || "", email: learner.email },
      latestAssessment: assessment || null,
      bands: BANDS,
      phrases: PHRASES,
      reports: reports.map((r) => toReportView(r, learner)),
    });
  } catch (e) {
    logger.error({ err: e }, "GET admin placement reports error");
    res.status(500).json({ error: "Failed to load placement reports" });
  }
});

// POST /api/admin/learners/:learnerId/placement-reports  { content }
router.post("/admin/learners/:learnerId/placement-reports", requireAuth, requireAdmin, async (req, res) => {
  try {
    const params = LearnerParams.safeParse(req.params);
    if (!params.success) return res.status(400).json({ error: "Invalid learner id" });
    const content = parseContentOr400(req.body, res);
    if (!content) return;
    const learner = await prisma.user.findUnique({ where: { id: params.data.learnerId }, select: learnerSelect });
    if (!learner) return res.status(404).json({ error: "Learner not found" });

    const report = await prisma.placementReport.create({
      data: { learnerId: learner.id, authorId: req.user.id, status: "draft", band: content.band, content },
    });
    res.status(201).json({ report: toReportView(report, learner) });
  } catch (e) {
    logger.error({ err: e }, "POST admin placement report error");
    res.status(500).json({ error: "Failed to save the report" });
  }
});

// PUT /api/admin/placement-reports/:id  { content }
// A published report can be corrected too; the learner sees the change at once.
router.put("/admin/placement-reports/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const report = await loadReport(req, res);
    if (!report) return;
    const content = parseContentOr400(req.body, res);
    if (!content) return;
    const updated = await prisma.placementReport.update({
      where: { id: report.id },
      data: { band: content.band, content },
      include: { learner: { select: learnerSelect } },
    });
    res.json({ report: toReportView(updated, updated.learner) });
  } catch (e) {
    logger.error({ err: e }, "PUT admin placement report error");
    res.status(500).json({ error: "Failed to save the report" });
  }
});

// POST /api/admin/placement-reports/:id/publish
router.post("/admin/placement-reports/:id/publish", requireAuth, requireAdmin, async (req, res) => {
  try {
    const report = await loadReport(req, res);
    if (!report) return;
    const firstPublish = report.status !== "published";
    const updated = await prisma.placementReport.update({
      where: { id: report.id },
      data: { status: "published", publishedAt: firstPublish ? new Date() : report.publishedAt },
      include: { learner: { select: learnerSelect } },
    });
    if (firstPublish) {
      try {
        await placementReportNotifier.published({ report: updated, learner: updated.learner });
      } catch (e) {
        logger.error({ err: e, reportId: updated.id }, "placement report notification failed");
      }
    }
    res.json({ report: toReportView(updated, updated.learner) });
  } catch (e) {
    logger.error({ err: e }, "POST publish placement report error");
    res.status(500).json({ error: "Failed to publish the report" });
  }
});

// POST /api/admin/placement-reports/:id/unpublish  (hides it from the learner)
router.post("/admin/placement-reports/:id/unpublish", requireAuth, requireAdmin, async (req, res) => {
  try {
    const report = await loadReport(req, res);
    if (!report) return;
    const updated = await prisma.placementReport.update({
      where: { id: report.id },
      data: { status: "draft" },
      include: { learner: { select: learnerSelect } },
    });
    res.json({ report: toReportView(updated, updated.learner) });
  } catch (e) {
    logger.error({ err: e }, "POST unpublish placement report error");
    res.status(500).json({ error: "Failed to unpublish the report" });
  }
});

// DELETE /api/admin/placement-reports/:id  (drafts only)
router.delete("/admin/placement-reports/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const report = await loadReport(req, res);
    if (!report) return;
    if (report.status === "published") {
      return res.status(409).json({ error: "Unpublish the report before deleting it" });
    }
    await prisma.placementReport.delete({ where: { id: report.id } });
    res.json({ ok: true });
  } catch (e) {
    logger.error({ err: e }, "DELETE placement report error");
    res.status(500).json({ error: "Failed to delete the report" });
  }
});

// GET /api/me/placement-report  (the learner's latest published report)
router.get("/me/placement-report", requireAuth, async (req, res) => {
  try {
    const learnerId = req.viewUserId || req.user.id;
    const [report, learner] = await Promise.all([
      prisma.placementReport.findFirst({
        where: { learnerId, status: "published" },
        orderBy: { publishedAt: "desc" },
      }),
      prisma.user.findUnique({ where: { id: learnerId }, select: { id: true, name: true } }),
    ]);
    res.json({ report: report ? toReportView(report, learner) : null });
  } catch (e) {
    logger.error({ err: e }, "GET /me/placement-report error");
    res.status(500).json({ error: "Failed to load your report" });
  }
});

export default router;
