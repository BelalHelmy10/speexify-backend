// Course payments: the packs the team activates for learners (not ones bought
// online), and the money side the team enters for each. See
// src/services/packageBillingService.js.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireAdmin } from "../../middleware/auth-helpers.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { logger } from "../../lib/logger.js";
import { audit } from "./shared.js";
import {
  BillingError,
  PAYMENT_METHODS,
  getCourseDetail,
  saveListOrder,
  listCourses,
  recordPayment,
  saveSchedule,
  summarizeBook,
  updateBilling,
  voidPayment,
} from "../../services/packageBillingService.js";

const router = Router();
const MAX_CENTS = 100_000_000; // EGP 1,000,000

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const PaymentParams = IdParams.extend({ paymentId: z.coerce.number().int().positive() });

const ListQuery = z.object({
  state: z.enum(["current", "not_started", "used_up", "expired", "all", "hidden"]).optional().default("current"),
  pay: z.enum(["all", "unset", "unpaid", "partial", "paid", "overdue", "dueSoon", "owing"]).optional().default("all"),
  q: z.string().trim().max(120).optional().default(""),
  userId: z.coerce.number().int().positive().optional(),
  sort: z.enum(["manual", "attention", "newest", "oldest", "outstanding", "nextDue", "learner"]).optional().default("manual"),
});

const BillingBody = z
  .object({
    priceCents: z.coerce.number().int().min(0).max(MAX_CENTS).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    hidden: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");

const OrderBody = z.object({ ids: z.array(z.coerce.number().int().positive()).min(1).max(3000) });

const ScheduleBody = z.object({
  items: z
    .array(
      z.object({
        id: z.coerce.number().int().positive().optional(),
        dueDate: z.coerce.date().nullable().optional(),
        amountCents: z.coerce.number().int().positive().max(MAX_CENTS),
        note: z.string().trim().max(200).nullable().optional(),
        waived: z.boolean().optional().default(false),
        waivedReason: z.string().trim().max(300).nullable().optional(),
      })
    )
    .max(60),
});

const PaymentBody = z.object({
  amountCents: z.coerce.number().int().positive().max(MAX_CENTS),
  method: z.enum(PAYMENT_METHODS),
  paidAt: z.coerce.date().optional(),
  reference: z.string().trim().max(120).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  allowOverpay: z.boolean().optional().default(false),
});

const VoidBody = z.object({ reason: z.string().trim().min(3).max(300) });

function sendError(res, err, adminId, what) {
  if (err instanceof BillingError) return res.status(err.status).json({ error: err.message, code: err.code });
  logger.error({ err, adminId }, `admin.coursePayments.${what} error`);
  return res.status(500).json({ error: "Something went wrong with course payments" });
}

const STATE_FILTERS = {
  // Learners can still use it: started or not yet.
  current: (c) => c.state === "active" || c.state === "not_started",
  not_started: (c) => c.state === "not_started",
  used_up: (c) => c.state === "used_up",
  expired: (c) => c.state === "expired",
  all: () => true,
};

const PAY_FILTERS = {
  all: () => true,
  unset: (c) => c.payState === "unset",
  unpaid: (c) => c.payState === "unpaid",
  partial: (c) => c.payState === "partial",
  paid: (c) => c.payState === "paid",
  overdue: (c) => c.overdue,
  dueSoon: (c) => c.dueSoon,
  owing: (c) => (c.money.outstandingCents || 0) > 0,
};

const t = (value) => (value ? new Date(value).getTime() : Infinity);
const PAY_ORDER = { unpaid: 0, partial: 1, unset: 2, paid: 3 };
const SORTS = {
  // The order the team dragged the list into. Packs never placed come first,
  // newest on top, so a newly activated pack is seen and can be placed.
  manual: (a, b) =>
    (a.position === null ? -1 : 0) - (b.position === null ? -1 : 0) ||
    (a.position === null ? t(b.assignedAt) - t(a.assignedAt) : a.position - b.position),
  // Overdue first, then due this week, then what's owed, then newest.
  attention: (a, b) =>
    Number(b.overdue) - Number(a.overdue) ||
    Number(b.dueSoon) - Number(a.dueSoon) ||
    t(a.nextDue?.dueDate) - t(b.nextDue?.dueDate) ||
    PAY_ORDER[a.payState] - PAY_ORDER[b.payState] ||
    t(b.assignedAt) - t(a.assignedAt),
  newest: (a, b) => t(b.assignedAt) - t(a.assignedAt),
  oldest: (a, b) => t(a.assignedAt) - t(b.assignedAt),
  outstanding: (a, b) => (b.money.outstandingCents || 0) - (a.money.outstandingCents || 0),
  nextDue: (a, b) => t(a.nextDue?.dueDate) - t(b.nextDue?.dueDate),
  learner: (a, b) => String(a.learner.name || a.learner.email || "").localeCompare(String(b.learner.name || b.learner.email || "")),
};

function matchesSearch(course, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [course.title, course.packageTitle, course.learner.name, course.learner.email, course.learner.phone, course.notes]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
}

router.get("/admin/course-payments", requireAuth, requireAdmin, validateRequest({ query: ListQuery }), async (req, res) => {
  try {
    // Express 5 re-reads req.query on every access: parse the validated values again.
    const { state, pay, q, userId, sort } = ListQuery.parse(req.query);
    const all = await listCourses(prisma, { where: userId ? { userId } : {} });
    // Hidden packs show only under "Hidden"; everywhere else they're left out.
    const inState = state === "hidden" ? all.filter((c) => c.hidden) : all.filter((c) => !c.hidden && STATE_FILTERS[state](c));
    const items = inState.filter((c) => PAY_FILTERS[pay](c) && matchesSearch(c, q)).sort(SORTS[sort]);
    return res.json({ items, total: items.length, summary: summarizeBook(all), generatedAt: new Date() });
  } catch (err) {
    return sendError(res, err, req.user?.id, "list");
  }
});

router.get("/admin/course-payments/:id", requireAuth, requireAdmin, validateRequest({ params: IdParams }), async (req, res) => {
  try {
    const course = await getCourseDetail(prisma, req.params.id);
    if (!course) return res.status(404).json({ error: "This package was not found", code: "PACKAGE_NOT_FOUND" });
    return res.json({ course });
  } catch (err) {
    return sendError(res, err, req.user?.id, "detail");
  }
});

router.patch(
  "/admin/course-payments/:id",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams, body: BillingBody }),
  async (req, res) => {
    try {
      const { before, after } = await updateBilling(prisma, req.params.id, req.body);
      if (req.body.priceCents !== undefined) {
        await audit(req.user.id, "course_price_set", "UserPackage", req.params.id, { priceCents: [before.priceCents, after.priceCents] });
      }
      if (req.body.notes !== undefined) {
        await audit(req.user.id, "course_notes_saved", "UserPackage", req.params.id, {});
      }
      if (req.body.hidden !== undefined) {
        await audit(req.user.id, req.body.hidden ? "course_hidden" : "course_shown", "UserPackage", req.params.id, {});
      }
      return res.json({ course: await getCourseDetail(prisma, req.params.id) });
    } catch (err) {
      return sendError(res, err, req.user?.id, "billing");
    }
  }
);

router.put("/admin/course-payments/order", requireAuth, requireAdmin, validateRequest({ body: OrderBody }), async (req, res) => {
  try {
    return res.json(await saveListOrder(prisma, req.body.ids));
  } catch (err) {
    return sendError(res, err, req.user?.id, "order");
  }
});

router.put(
  "/admin/course-payments/:id/schedule",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams, body: ScheduleBody }),
  async (req, res) => {
    try {
      const saved = await saveSchedule(prisma, req.params.id, req.body.items);
      await audit(req.user.id, "course_schedule_saved", "UserPackage", req.params.id, saved);
      return res.json({ course: await getCourseDetail(prisma, req.params.id) });
    } catch (err) {
      return sendError(res, err, req.user?.id, "schedule");
    }
  }
);

router.post(
  "/admin/course-payments/:id/payments",
  requireAuth,
  requireAdmin,
  validateRequest({ params: IdParams, body: PaymentBody }),
  async (req, res) => {
    try {
      const payment = await recordPayment(prisma, req.params.id, req.body, req.user.id);
      await audit(req.user.id, "course_payment_recorded", "UserPackage", req.params.id, {
        paymentId: payment.id,
        amountCents: payment.amountCents,
        method: payment.method,
      });
      return res.status(201).json({ course: await getCourseDetail(prisma, req.params.id), paymentId: payment.id });
    } catch (err) {
      return sendError(res, err, req.user?.id, "payment");
    }
  }
);

router.post(
  "/admin/course-payments/:id/payments/:paymentId/void",
  requireAuth,
  requireAdmin,
  validateRequest({ params: PaymentParams, body: VoidBody }),
  async (req, res) => {
    try {
      const payment = await voidPayment(prisma, req.params.id, req.params.paymentId, req.body.reason, req.user.id);
      await audit(req.user.id, "course_payment_voided", "UserPackage", req.params.id, {
        paymentId: payment.id,
        amountCents: payment.amountCents,
        reason: req.body.reason,
      });
      return res.json({ course: await getCourseDetail(prisma, req.params.id) });
    } catch (err) {
      return sendError(res, err, req.user?.id, "void");
    }
  }
);

export default router;
