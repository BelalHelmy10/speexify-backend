// src/config/session.js
import { isProd, COOKIE_DOMAIN } from "./env.js";

export const SESSION_COOKIE_NAME = "speexify.sid";
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// The learner app stays signed in like other phone apps: its sign-in lasts a
// year and, like the website's, restarts with every use.
export const APP_SESSION_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
// The app names itself with this header on every request.
export const APP_CLIENT_HEADER = "x-speexify-client";

/** Gives a signed-in request from the learner app its year-long sign-in. */
export function applyClientSessionLength(req) {
  if (!req.session?.cookie) return;
  if (String(req.get?.(APP_CLIENT_HEADER) || "").toLowerCase() !== "app") return;
  if (req.session.cookie.originalMaxAge !== APP_SESSION_MAX_AGE_MS) {
    req.session.cookie.maxAge = APP_SESSION_MAX_AGE_MS;
  }
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: isProd, // only secure in production
  sameSite: "strict",
  domain: COOKIE_DOMAIN || undefined,
  path: "/",
  maxAge: SESSION_MAX_AGE_MS,
};
