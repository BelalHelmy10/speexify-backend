// Program payments: programs assigned to learners and paid in installments.
// See src/services/programEnrollmentService.js for the rules.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireAdmin } from "../../middleware/auth-helpers.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { logger } from "../../lib/logger.js";
import { audit } from "./shared.js";
import {
  ENROLLMENT_STATUSES,
  PAYMENT_METHODS,
  ProgramError,
  STATUS_ACTIONS,
  assignProgram,
  changeProgramStatus,
  getProgramDetail,
  listPrograms,
  recordProgramPayment,
  summarizeBook,
  updateProgramDetails,
  updateProgramInstallment,
  voidProgramPayment,
} from "../../services/programEnrollmentService.js";

const router = Router();
const MAX_CENTS = 100_000_000; // EGP 1,000,000

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const PaymentParams = IdParams.extend({ paymentId: z.coerce.number().int().positive() });
const InstallmentParams = IdParams.extend({ installmentId: z.coerce.number().int().positive() });

const ListQuery = z.object({
  status: z.enum(["all", "open", ...ENROLLMENT_STATUSES]).optional().default("open"),
  pay: z.enum(["all", "paid", "partial", "unpaid", "overdue", "dueSoon"]).optional().default("all"),
  q: z.string().trim().max(120).optional().default(""),
  userId: z.coerce.number().int().positive().optional(),
  sort: z.enum(["attention", "newest", "oldest", "outstanding", "nextDue", "learner"]).optional().default("attention"),
});

const Payment = z.object({
  amountCents: z.coerce.number().int().positive().max(MAX_CENTS),
  method: z.enum(PAYMENT_METHODS),
  paidAt: z.coerce.date().optional(),
  reference: z.string().trim().max(120).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  allowOverpay: z.boolean().optional().default(false),
});

const AssignBody = z.object({
  userId: z.coerce.number().int().positive(),
  kind: z.enum(["stage", "custom"]).default("stage"),
  stageId: z.string().trim().max(20).optional().nullable(),
  title: z.string().trim().min(1).max(120),
  format: z.enum(["1on1", "group"]),
  minutesPerSession: z.coerce.number().int().min(15).max(240),
  sessionsTotal: z.coerce.number().int().min(1).max(500),
  sessionsBefore: z.coerce.number().int().min(0).max(499).optional().default(0),
  perWeek: z.coerce.number().int().min(1).max(7).optional().default(2),
  listPriceCents: z.coerce.number().int().min(0).max(MAX_CENTS),
  priceCents: z.coerce.number().int().min(0).max(MAX_CENTS),
  paymentsCount: z.coerce.number().int().min(1).max(12),
  startDate: z.coerce.date(),
  notes: z.string().trim().max(2000).optional().nullable(),
  activate: z.boolean().optional().default(false),
  firstPayment: Payment.optional().nullable(),
});

const PaymentBody = Payment.extend({ activate: z.boolean().optional().default(true) });
const VoidBody = z.object({ reason: z.string().trim().min(3).max(300) });
const StatusBody = z.object({ action: z.enum(Object.keys(STATUS_ACTIONS)) });
const DetailsBody = z.object({
  notes: z.string().trim().max(2000).optional().nullable(),
  title: z.string().trim().min(1).max(120).optional(),
});
const InstallmentBody = z
  .object({
    amountCents: z.coerce.number().int().positive().max(MAX_CENTS).optional(),
    dueDate: z.coerce.date().optional(),
    waived: z.boolean().optional(),
    waivedReason: z.string().trim().max(300).optional().nullable(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");

function sendError(res, err, adminId, what) {
  if (err instanceof ProgramError) return res.status(err.status).json({ error: err.message, code: err.code });
  logger.error({ err, adminId }, `admin.programs.${what} error`);
  return res.status(500).json({ error: "Something went wrong with program payments" });
}

const PAY_FILTERS = {
  all: () => true,
  paid: (p) => p.payState === "paid",
  partial: (p) => p.payState === "partial",
  unpaid: (p) => p.payState === "unpaid",
  overdue: (p) => p.overdue,
  dueSoon: (p) => p.dueSoon,
};

const time = (value) => (value ? new Date(value).getTime() : Infinity);
const SORTS = {
  // Overdue first (oldest due first), then due soon, then everything else by next due date.
  attention: (a, b) =>
    Number(b.overdue) - Number(a.overdue) ||
    Number(b.dueSoon) - Number(a.dueSoon) ||
    time(a.nextDue?.dueAt) - time(b.nextDue?.dueAt) ||
    time(b.createdAt) - time(a.createdAt),
  newest: (a, b) => time(b.createdAt) - time(a.createdAt),
  oldest: (a, b) => time(a.createdAt) - time(b.createdAt),
  outstanding: (a, b) => b.money.outstandingCents - a.money.outstandingCents,
  nextDue: (a, b) => time(a.nextDue?.dueAt) - time(b.nextDue?.dueAt),
  learner: (a, b) => String(a.learner.name || a.learner.email || "").localeCompare(String(b.learner.name || b.learner.email || "")),
};

function matchesSearch(program, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [program.title, program.stageId, program.learner.name, program.learner.email, program.learner.phone, program.notes]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
}

router.get(
  "/admin/program-enrollments",
  requireAuth,
  requireAdmin,
  validateRequest({ query: ListQuery }),
  async (req, res) => {
    try {
      // Express 5 re-reads req.query from the URL on every access, so the
      // validated values (with their defaults) are parsed again here.
      const { status, pay, q, userId, sort } = ListQuery.parse(req.query);
      const all = await listPrograms(prisma, { where: userId ? { userId } : {} });
      const byStatus = all.filter((p) =>
        status === "all" ? true : status === "open" ? p.status !== "canceled" && p.status !== "completed" : p.status === status
      );
      const items = byStatus.filter((p) => PAY_FILTERS[pay](p) && matchesSearch(p, q)).sort(SORTS[sort]);
      return res.json({ items, total: items.length, summary: summarizeBook(all), generatedAt: new Date() });
    } catch (err) {
      return sendError(res, err, req.user?.id, "list");
    }
  }
);

router.get(
  "/admin/program-enrollments/:id",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams }),
  async (req, res) => {
    try {
      const program = await getProgramDetail(prisma, req.params.id);
      if (!program) return res.status(404).json({ error: "Program not found", code: "PROGRAM_NOT_FOUND" });
      return res.json({ program });
    } catch (err) {
      return sendError(res, err, req.user?.id, "detail");
    }
  }
);

router.post(
  "/admin/program-enrollments",
  requireAuth,
  requireAdmin,
  validateRequest({ body: AssignBody }),
  async (req, res) => {
    try {
      const enrollment = await assignProgram(prisma, req.body, req.user.id);
      await audit(req.user.id, "program_assigned", "ProgramEnrollment", enrollment.id, {
        learnerId: enrollment.userId,
        title: enrollment.title,
        priceCents: enrollment.priceCents,
        payments: enrollment.paymentsCount,
        firstPaymentCents: req.body.firstPayment?.amountCents || 0,
        activated: enrollment.status === "active",
      });
      const program = await getProgramDetail(prisma, enrollment.id);
      return res.status(201).json({ program });
    } catch (err) {
      return sendError(res, err, req.user?.id, "assign");
    }
  }
);

router.post(
  "/admin/program-enrollments/:id/payments",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams, body: PaymentBody }),
  async (req, res) => {
    try {
      const { payment, activated } = await recordProgramPayment(prisma, req.params.id, req.body, req.user.id);
      await audit(req.user.id, "program_payment_recorded", "ProgramEnrollment", req.params.id, {
        paymentId: payment.id,
        amountCents: payment.amountCents,
        method: payment.method,
        activated,
      });
      const program = await getProgramDetail(prisma, req.params.id);
      return res.status(201).json({ program, paymentId: payment.id, activated });
    } catch (err) {
      return sendError(res, err, req.user?.id, "payment");
    }
  }
);

router.post(
  "/admin/program-enrollments/:id/payments/:paymentId/void",
  requireAuth,
  requireAdmin,
  validateRequest({ params: PaymentParams, body: VoidBody }),
  async (req, res) => {
    try {
      const payment = await voidProgramPayment(prisma, req.params.id, req.params.paymentId, req.body.reason, req.user.id);
      await audit(req.user.id, "program_payment_voided", "ProgramEnrollment", req.params.id, {
        paymentId: payment.id,
        amountCents: payment.amountCents,
        reason: req.body.reason,
      });
      const program = await getProgramDetail(prisma, req.params.id);
      return res.json({ program });
    } catch (err) {
      return sendError(res, err, req.user?.id, "void");
    }
  }
);

router.post(
  "/admin/program-enrollments/:id/status",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams, body: StatusBody }),
  async (req, res) => {
    try {
      const updated = await changeProgramStatus(prisma, req.params.id, req.body.action);
      await audit(req.user.id, "program_status_changed", "ProgramEnrollment", req.params.id, {
        action: req.body.action,
        status: updated.status,
      });
      const program = await getProgramDetail(prisma, req.params.id);
      return res.json({ program });
    } catch (err) {
      return sendError(res, err, req.user?.id, "status");
    }
  }
);

router.patch(
  "/admin/program-enrollments/:id",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams, body: DetailsBody }),
  async (req, res) => {
    try {
      await updateProgramDetails(prisma, req.params.id, req.body);
      await audit(req.user.id, "program_details_updated", "ProgramEnrollment", req.params.id, {
        fields: Object.keys(req.body),
      });
      const program = await getProgramDetail(prisma, req.params.id);
      return res.json({ program });
    } catch (err) {
      return sendError(res, err, req.user?.id, "details");
    }
  }
);

router.patch(
  "/admin/program-enrollments/:id/installments/:installmentId",
  requireAuth,
  requireAdmin,
  validateRequest({ params: InstallmentParams, body: InstallmentBody }),
  async (req, res) => {
    try {
      const { before, after } = await updateProgramInstallment(prisma, req.params.id, req.params.installmentId, req.body);
      await audit(req.user.id, "program_installment_updated", "ProgramEnrollment", req.params.id, {
        installment: after.number,
        ...(req.body.amountCents !== undefined ? { amountCents: [before.amountCents, after.amountCents] } : {}),
        ...(req.body.dueDate !== undefined ? { dueDate: [before.dueDate, after.dueDate] } : {}),
        ...(req.body.waived !== undefined ? { waived: req.body.waived, reason: req.body.waivedReason || null } : {}),
      });
      const program = await getProgramDetail(prisma, req.params.id);
      return res.json({ program });
    } catch (err) {
      return sendError(res, err, req.user?.id, "installment");
    }
  }
);

export default router;
