// The notices about lessons: ready, waiting for an admin, and decided.
import { ADMIN_ALERT_TYPES, notifyAdmins } from "../adminAlertsService.js";
import { createNotification } from "../notificationsService.js";

const toOwner = (row, type, title, body) => row.createdById
  && createNotification({ userId: row.createdById, type, title, body, data: { lessonId: row.id } });

export const lessonNews = {
  finished: (row) => {
    const look = row.check?.open?.length || 0;
    return toOwner(row, "lesson_ready", "Your lesson is ready", `${row.title}, ${row.slides.length} slides${look ? `. ${look} ${look === 1 ? "thing" : "things"} to look at first` : ""}`);
  },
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
