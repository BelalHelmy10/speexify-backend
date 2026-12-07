// src/routes/adminOverview.js
//   GET /admin/overview   admin: counts for the "Needs attention" cards
import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAdmin, requireAuth } from "../middleware/auth-helpers.js";
import { adminOverview } from "../services/adminOverview.js";

const router = Router();

router.get("/admin/overview", requireAuth, requireAdmin, async (_req, res) => {
  try {
    res.json(await adminOverview(prisma));
  } catch (e) {
    logger.error({ err: e }, "GET /admin/overview failed");
    res.status(500).json({ error: "Failed to load the overview" });
  }
});

export default router;
