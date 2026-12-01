import { z } from "zod";

export const CEFR_LEVELS = [
  "A0",
  "A1",
  "A1.1",
  "A1.2",
  "A2",
  "A2.1",
  "A2.2",
  "B1",
  "B1.1",
  "B1.2",
  "B2",
  "B2.1",
  "B2.2",
  "C1",
  "C1.1",
  "C1.2",
  "C2",
  "C2.1",
  "C2.2",
];

// Saved with a new test until a coach reviews it. It says a review is still to
// come, so it must never be shown as the coach's feedback afterwards.
export const AWAITING_REVIEW_FEEDBACK = {
  live: "Your answers have been received. A coach will review your writing and complete a live speaking check before confirming your level.",
  recorded: "Your answers and recording have been received. A coach will review your speaking and writing before confirming your level.",
};

/** Feedback written by a person, or null if it's only the automatic message. */
export function coachFeedback(feedback) {
  const text = typeof feedback === "string" ? feedback.trim() : "";
  return text && !Object.values(AWAITING_REVIEW_FEEDBACK).includes(text) ? feedback : null;
}

const hasOwn = (value, key) =>
  Object.prototype.hasOwnProperty.call(value, key);

function normalizeStringOrNull(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeCefr(value) {
  const normalized = normalizeStringOrNull(value);
  return typeof normalized === "string" ? normalized.toUpperCase() : normalized;
}

function normalizeScore(value) {
  const normalized = normalizeStringOrNull(value);
  if (normalized === null || normalized === undefined) return normalized;
  if (typeof normalized === "number") return normalized;
  if (typeof normalized === "string") return Number(normalized);
  return normalized;
}

const ReviewMetaSchema = z.object({}).catchall(z.unknown());

export const AssessmentReviewBodySchema = z
  .object({
    score: z
      .preprocess(
        normalizeScore,
        z.number().int().min(0).max(100).nullable().optional()
      ),
    cefr: z
      .preprocess(normalizeCefr, z.enum(CEFR_LEVELS).nullable().optional()),
    feedback: z
      .preprocess(
        normalizeStringOrNull,
        z.string().max(5000).nullable().optional()
      ),
    meta: ReviewMetaSchema.nullable().optional(),
  })
  .strict();

export function parseAssessmentReviewBody(body) {
  return AssessmentReviewBodySchema.safeParse(body || {});
}

export function buildAssessmentReviewUpdateData({
  review,
  reviewerId,
  reviewedAt = new Date(),
}) {
  const reviewerIdNumber = Number(reviewerId);
  const data = {
    status: "reviewed",
    reviewedAt,
    reviewedById:
      Number.isInteger(reviewerIdNumber) && reviewerIdNumber > 0
        ? reviewerIdNumber
        : null,
  };

  if (hasOwn(review, "score")) {
    data.score = review.score;
  }

  if (hasOwn(review, "cefr")) {
    data.cefr = review.cefr;
  }

  if (hasOwn(review, "feedback")) {
    // The review form starts with the saved message, so drop the automatic one.
    data.feedback = coachFeedback(review.feedback);
  }

  if (hasOwn(review, "meta")) {
    data.reviewMeta = review.meta;
  }

  return data;
}
