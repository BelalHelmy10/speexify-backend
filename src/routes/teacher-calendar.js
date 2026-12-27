import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { readTeacherWeek, writeHours } from "../services/teacherCalendar.js";

const router = Router();
const date = z
  .string()
  .regex(/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/)
  .refine((value) => {
    const day = new Date(value);
    return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value;
  });
const id = z.number().int().positive().max(2147483647);
const time = z.string().regex(/^([01][0-9]|2[0-3]):(00|30)$/);
const range = { startTime: time, endTime: z.union([time, z.literal("24:00")]) };
const version = { id, teacherId: id, updatedAt: z.string().datetime() };
const weekdays = z
  .array(z.number().int().min(0).max(6))
  .min(1)
  .max(7)
  .refine((days) => new Set(days).size === days.length);
export const hoursSchema = z
  .union([
    z.object({ teacherId: id, date, ...range }).strict(),
    z.object({ teacherId: id, weekdays, ...range }).strict(),
    z.object({ ...version, ...range }).strict(),
    z.object({ ...version, remove: z.literal(true) }).strict(),
  ])
  .refine((v) => v.remove || v.endTime > v.startTime);

router.use(
  (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  },
  requireAuth,
  requireAdmin,
);
router.get("/", validateRequest({ query: z.object({ date }) }), async (req, res) => {
  res.json(await readTeacherWeek(req.query.date));
});
router.post("/hours", validateRequest({ body: hoursSchema }), async (req, res) => {
  try {
    await writeHours(req.body);
    res.status(204).end();
  } catch (error) {
    if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ error: error.code });
    throw error;
  }
});
export default router;
