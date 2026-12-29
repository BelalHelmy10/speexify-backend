// The notices about lessons: ready, waiting for an admin, and decided.
import { ADMIN_ALERT_TYPES, notifyAdmins } from "../adminAlertsService.js";
import { createNotification } from "../notificationsService.js";

const toOwner = (row, type, title, body) => row.createdById
  && createNotification({ userId: row.createdById, type, title, body, data: { lessonId: row.id } });

export const lessonNews = {
  finished: (row) => toOwner(row, "lesson_ready", "Your lesson is ready", `${row.title}, ${row.slides.length} slides`),
  waiting: (row) => notifyAdmins({
    type: ADMIN_ALERT_TYPES.LESSON_WAITING,
    title: "A lesson is waiting for you",
    body: `${row.createdBy?.name || "A teacher"} wants to share “${row.title}” with all teachers.`,
    adminPath: `/admin/lesson-maker?lesson=${row.id}`,
    data: { lessonId: row.id },
  }),
  decided: (row, shared) => (shared
    ? toOwner(row, "lesson_shared", "All teachers can use your lesson now", row.title)
    : toOwner(row, "lesson_not_shared", "Your lesson stays private", `An admin kept “${row.title}” for you only. You can still use it.`)),
};
