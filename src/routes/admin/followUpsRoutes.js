// Follow-ups: people who want the course but haven't started yet.
// See src/services/followUps.js.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireAdmin } from "../../middleware/auth-helpers.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { logger } from "../../lib/logger.js";
import { audit } from "./shared.js";
import {
  FollowUpError,
  REASONS,
  UPDATE_KINDS,
  createFollowUp,
  deleteFollowUp,
  editFollowUp,
  findSuggestions,
  listFollowUps,
  publicSuggestion,
  recordUpdate,
  reopenFollowUp,
  skipSuggestion,
} from "../../services/followUps.js";

const router = Router();

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const Day = z
  .string()
  .regex(/^20\d{2}-\d{2}-\d{2}$/)
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "Not a real date")
  .nullable();
const Short = z.string().trim().max(200).nullable().transform((v) => v || null);
const SuggestionKey = z.string().max(80).regex(/^(trial|session):[\w-]+$/);

const Details = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).nullable(),
    reason: z.enum(REASONS),
    note: z.string().trim().max(2000),
    interest: z.number().int().min(1).max(3),
    nextContactOn: Day,
    wants: Short,
    goal: Short,
    country: Short,
    language: z.enum(["ar", "en"]),
    source: Short,
    planDiscussed: Short,
  })
  .partial()
  .strict();
const CreateBody = Details.required({ name: true }).extend({ suggestionKey: SuggestionKey.optional() }).strict();
const EditBody = Details.refine((body) => Object.keys(body).length > 0, "Nothing to change");
const UpdateBody = z
  .object({ kind: z.enum(UPDATE_KINDS), note: z.string().trim().max(2000).default(""), nextContactOn: Day.default(null) })
  .strict();

const handle = (what, work) => async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    return await work(req, res);
  } catch (err) {
    if (err instanceof FollowUpError) return res.status(err.status).json({ error: err.message, code: err.code });
    logger.error({ err, adminId: req.user?.id }, `admin.followUps.${what} error`);
    return res.status(500).json({ error: "Something went wrong with follow-ups" });
  }
};
const logChange = (req, action, id) => audit(req.user.id, action, "FollowUp", id, {});

router.use("/admin/follow-ups", requireAuth, requireAdmin);

router.get(
  "/admin/follow-ups",
  handle("list", async (_req, res) => {
    const [items, suggestions] = await Promise.all([listFollowUps(prisma), findSuggestions(prisma)]);
    return res.json({ items, suggestions: suggestions.map(publicSuggestion) });
  })
);

router.post(
  "/admin/follow-ups",
  validateRequest({ body: CreateBody }),
  handle("create", async (req, res) => {
    const item = await createFollowUp(prisma, req.body, req.user.id);
    await logChange(req, "follow_up_added", item.id);
    return res.status(201).json({ item });
  })
);

router.post(
  "/admin/follow-ups/skip",
  validateRequest({ body: z.object({ suggestionKey: SuggestionKey }).strict() }),
  handle("skip", async (req, res) => {
    await skipSuggestion(prisma, req.body.suggestionKey);
    return res.json({ ok: true });
  })
);

router.patch(
  "/admin/follow-ups/:id",
  validateRequest({ params: IdParams, body: EditBody }),
  handle("edit", async (req, res) => {
    const item = await editFollowUp(prisma, req.params.id, req.body);
    await logChange(req, "follow_up_edited", item.id);
    return res.json({ item });
  })
);

router.post(
  "/admin/follow-ups/:id/updates",
  validateRequest({ params: IdParams, body: UpdateBody }),
  handle("update", async (req, res) => res.status(201).json({ item: await recordUpdate(prisma, req.params.id, req.body, req.user.id) }))
);

router.post(
  "/admin/follow-ups/:id/reopen",
  validateRequest({ params: IdParams }),
  handle("reopen", async (req, res) => res.json({ item: await reopenFollowUp(prisma, req.params.id, req.user.id) }))
);

router.delete(
  "/admin/follow-ups/:id",
  validateRequest({ params: IdParams }),
  handle("delete", async (req, res) => {
    await deleteFollowUp(prisma, req.params.id);
    await logChange(req, "follow_up_deleted", req.params.id);
    return res.json({ ok: true });
  })
);

export default router;
