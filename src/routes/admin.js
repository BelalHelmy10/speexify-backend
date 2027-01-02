import { Router } from "express";
import usersRoutes from "./admin/usersRoutes.js";
import impersonationRoutes from "./admin/impersonationRoutes.js";
import teacherWorkloadRoutes from "./admin/teacherWorkloadRoutes.js";
import userPackagesRoutes from "./admin/userPackagesRoutes.js";
import userAttendanceRoutes from "./admin/userAttendanceRoutes.js";
import paymentsRoutes from "./admin/paymentsRoutes.js";
import registrationsRoutes from "./admin/registrationsRoutes.js";
import recordingsRoutes from "./admin/recordingsRoutes.js";
import classroomMonitorRoutes from "./admin/classroomMonitorRoutes.js";
import coursePaymentsRoutes from "./admin/coursePaymentsRoutes.js";
import followUpsRoutes from "./admin/followUpsRoutes.js";
import learnerProfilesRoutes from "./admin/learnerProfilesRoutes.js";

const router = Router();

router.use(usersRoutes);
router.use(impersonationRoutes);
router.use(teacherWorkloadRoutes);
router.use(userPackagesRoutes);
router.use(userAttendanceRoutes);
router.use(paymentsRoutes);
router.use(registrationsRoutes);
router.use(recordingsRoutes);
router.use(classroomMonitorRoutes);
router.use(coursePaymentsRoutes);
router.use(followUpsRoutes);
router.use(learnerProfilesRoutes);

export default router;
