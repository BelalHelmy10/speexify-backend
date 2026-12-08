// src/services/feedbackContent.js
// Publishing feedback sends it to the learner and, with homework, releases the
// trainer's pay for the session. So a publish has to say something.
//
// The feedback page sends a structured report inside commentsOnSession, between
// these markers, after a plain-text recap that is never empty on its own. For
// that shape only the report's own fields count.

const REPORT_START = "[[SPEEXIFY_FEEDBACK_REPORT_V1]]";
const REPORT_END = "[[/SPEEXIFY_FEEDBACK_REPORT_V1]]";

function filled(value) {
  return String(value ?? "").trim().length > 0;
}

function structuredReport(comments) {
  const raw = String(comments || "");
  const start = raw.indexOf(REPORT_START);
  const end = raw.indexOf(REPORT_END);
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start + REPORT_START.length, end).trim());
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Does this feedback say anything to the learner? */
export function feedbackHasContent({ messageToLearner, commentsOnSession, futureSteps } = {}) {
  if (filled(messageToLearner) || filled(futureSteps)) return true;
  const report = structuredReport(commentsOnSession);
  if (!report) return filled(commentsOnSession);
  const items = Array.isArray(report.items) ? report.items : [];
  return (
    filled(report.summary) ||
    filled(report.futureSteps) ||
    items.some((item) => filled(item?.prompt) || filled(item?.response))
  );
}
