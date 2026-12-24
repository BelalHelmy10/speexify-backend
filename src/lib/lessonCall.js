// Where a lesson's call is: in the Speexify classroom, on the lesson's own
// Google Meet link, or on the coach's backup link after a problem.

/** Add to a Session select or include, then answer with withLessonCall(). */
export const LESSON_MEETING = Object.freeze({ select: { url: true, active: true, coachEmail: true } });

/** Lessons that are not held on their own Google Meet link. */
export const NOT_ON_MEET = Object.freeze({ NOT: { meeting: { is: { active: true } } } });

/**
 * The Google address a coach joins with: the one saved for them, or the Gmail
 * address they already use on Speexify. Without one they can't be invited.
 */
export function coachGoogleAddress(coach) {
  if (coach?.googleMeetEmail) return coach.googleMeetEmail;
  const email = String(coach?.email || "").trim().toLowerCase();
  return email.endsWith("@gmail.com") ? email : null;
}

/** The lesson's own link while the lesson is held there, or null. */
export function lessonMeetUrl(session) {
  return session?.meeting?.active ? session.meeting.url || null : null;
}

/**
 * A lesson as the website and the app read it. backupMeetingUrl is "the Google
 * Meet to join", which every version of the app already understands; onMeet
 * says it was planned there, so nothing went wrong and nothing moved. The
 * coach also gets the Google address they are invited with: joining with
 * another account would leave them asking to be let in.
 */
export function withLessonCall(session, { forCoach = false } = {}) {
  if (!session) return session;
  const { meeting: _meeting, ...rest } = session;
  const own = lessonMeetUrl(session);
  return {
    ...rest,
    backupMeetingUrl: session.backupMeetingUrl || own,
    onMeet: Boolean(own) && !session.backupMeetingUrl,
    ...(forCoach && own && !session.backupMeetingUrl ? { meetAccount: session.meeting.coachEmail || null } : {}),
  };
}
