import crypto from "node:crypto";
import { enqueueEmail } from "./emailService.js";
import { confirmEmailLinkEmail, normalizeEmailLocale, siteUrl } from "./emailTemplates.js";
import { logger } from "../lib/logger.js";

// Sign-up no longer waits for the email: the account is created at once and
// this link confirms the address afterwards. Only the hash is stored, so a
// database read never reveals a working link.
export const hashConfirmToken = (raw) =>
  crypto.createHash("sha256").update(String(raw)).digest("hex");

export function newConfirmToken() {
  const raw = crypto.randomBytes(32).toString("hex");
  return { raw, hash: hashConfirmToken(raw) };
}

// The token rides in the fragment so it never reaches server logs or a
// Referer header.
export function confirmEmailUrl(raw, locale) {
  const prefix = normalizeEmailLocale(locale) === "ar" ? "/ar" : "";
  return `${siteUrl()}${prefix}/confirm-email#token=${raw}`;
}

// Queues the email. A failure is logged, never thrown: the account already
// exists and the learner can ask for the link again from the dashboard.
export async function queueConfirmEmail({ user, rawToken, locale }) {
  const lang = normalizeEmailLocale(locale || user?.language);
  try {
    const content = confirmEmailLinkEmail({
      url: confirmEmailUrl(rawToken, lang),
      name: user?.name,
      locale: lang,
    });
    return await enqueueEmail(user.email, content.subject, content.html, {
      locale: lang,
      userId: user.id,
      eventType: "email_confirmation",
    });
  } catch (err) {
    logger.error({ err, userId: user?.id }, "confirmation email could not be queued");
    return { queued: false };
  }
}
