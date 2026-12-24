// src/routes/auth.js
import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { OAuth2Client } from "google-auth-library";
import crypto from "node:crypto";
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  applyClientSessionLength,
} from "../config/session.js";
import { GOOGLE_CLIENT_ID, GOOGLE_IOS_CLIENT_ID } from "../config/env.js";
import { AppleTokenError, exchangeAppleAuthorizationCode, verifyAppleIdentityToken } from "../services/appleSignIn.js";
import { createSignInKey, removeSignInKey, useSignInKey } from "../services/appSignInKeys.js";
import { findTrialJoin } from "../services/trialJoinLinks.js";
import { saveLinkClick } from "../services/sessionActivity.js";
import { enqueueEmail } from "../services/emailService.js";
import { passwordResetEmail } from "../services/emailTemplates.js";
import { hashConfirmToken, newConfirmToken, queueConfirmEmail } from "../services/emailConfirmation.js";
import { loginLimiter, authLimiter, emailCodeLimiter, joinLinkLimiter } from "../middleware/rateLimit.js";
import { logger } from "../lib/logger.js";
import {
  isSessionInvalidatedByPasswordChange,
  requireAuth,
} from "../middleware/auth-helpers.js";
import {
  createWsAuthToken,
  getWsAuthTokenTtlMs,
} from "../webrtcSignaling/token.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { isValidPhone, normalizePhone } from "../lib/phone.js";
import { MARKETING_PHONE_CONSENT_VERSION } from "../lib/marketingConsent.js";
import { notifyNewRegistration } from "../services/registrationNotifications.js";
import { TrialDetailsSchema, notifyFreeSessionRequest } from "../services/freeSessionRequests.js";

const router = Router();

const LoginBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});
const GoogleLoginBodySchema = z.object({
  credential: z.string().trim().min(1).max(10_000),
});
const AppleLoginBodySchema = z.object({
  identityToken: z.string().trim().min(1).max(10_000),
  // Apple gives the name to the app only the first time, never in the token.
  name: z.string().trim().max(120).optional(),
  // One-time code for Apple's token API, so the account's Apple tokens can be
  // revoked when it is deleted. Older app versions don't send it.
  authorizationCode: z.string().trim().min(1).max(2_000).optional(),
});
const EmailOnlyBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  locale: z.enum(["en", "ar"]).optional().default("en"),
});
const PasswordResetCompleteBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z.string().trim().regex(/^\d{6}$/),
  newPassword: z.string().min(1).max(200),
});
const RegisterCompleteBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  // Sign-up used to need an emailed code; a page still open from before may
  // send one, and it is ignored.
  code: z.string().optional(),
  locale: z.enum(["en", "ar"]).optional(),
  password: z.string().min(1).max(200),
  name: z.string().trim().max(120).optional().default(""),
  phone: z.string().trim().min(8).max(40).refine(isValidPhone, {
    message: "Enter a valid phone number with 8 to 15 digits",
  }),
  marketingPhoneConsent: z.boolean().optional().default(false),
  // A parent or guardian making the account for their child confirms consent.
  guardianConsent: z.boolean().optional().default(false),
});

// Signing up from a personal trial booking link: the team already has the
// person's number, so it comes from the link instead of being typed again.
const PlainRegisterCompleteBodySchema = RegisterCompleteBodySchema.extend({
  phone: RegisterCompleteBodySchema.shape.phone.optional(),
  trialInviteToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).refine((body) => body.phone || body.trialInviteToken, { message: "Phone is required", path: ["phone"] });

const ConfirmEmailBodySchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
});

const CompleteTrialRegistrationBodySchema = RegisterCompleteBodySchema.extend({
  name: z.string().trim().min(2).max(120),
  trial: TrialDetailsSchema,
});

// ---------------------------------------------------------------------------
// Password strength helper
// ---------------------------------------------------------------------------
function validatePasswordStrength(password, label = "Password") {
  if (!password || typeof password !== "string") {
    return `${label} is required`;
  }

  if (password.length < 8) {
    return `${label} must be at least 8 characters`;
  }

  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return `${label} must contain at least one letter and one number`;
  }

  return null; // ok
}

/* ========================================================================== */
/*                      SHARED HELPERS (copied from app.js)                  */
/* ========================================================================== */

// ---- Google OAuth config ----
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

// ---- Public user fields (for /me) ----
const publicUserSelect = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  role: true,
  timezone: true,
  language: true,
  phone: true,
  marketingPhoneConsentAt: true,
  marketingPhoneConsentSource: true,
  marketingPhoneConsentVersion: true,
  marketingPhoneOptOutAt: true,
  isDisabled: true,
  passwordChangedAt: true,
  emailVerifiedAt: true,
  rateHourlyCents: true,
  ratePerSessionCents: true,
  rateHourlyEgpPiastres: true,
  ratePerSessionEgpPiastres: true,
};

const googleUserSelect = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  role: true,
  timezone: true,
  language: true,
  phone: true,
  marketingPhoneConsentAt: true,
  marketingPhoneOptOutAt: true,
  marketingPhoneConsentSource: true,
  marketingPhoneConsentVersion: true,
  isDisabled: true,
  emailVerifiedAt: true,
  createdAt: true,
};

// ---- Codes + hashing ----
const genCode = () => String(crypto.randomInt(100_000, 1_000_000));
const hashCode = (raw) =>
  crypto.createHash("sha256").update(String(raw)).digest("hex");

async function randomHashedPassword() {
  const rand = crypto.randomBytes(32).toString("hex");
  return await bcrypt.hash(rand, 10);
}

function getErrorMessage(err) {
  return (err && (err.message || err.toString())) || "unknown_error";
}

function isUniqueConstraintError(err) {
  return err?.code === "P2002";
}

function isGoogleCertificateFetchError(message) {
  const msg = String(message || "").toLowerCase();
  return [
    "failed to retrieve verification certificates",
    "getaddrinfo",
    "eai_again",
    "enotfound",
    "etimedout",
    "timeout",
    "network",
  ].some((marker) => msg.includes(marker));
}

function isGoogleTokenVerificationError(message) {
  const msg = String(message || "").toLowerCase();
  return [
    "wrong number of segments",
    "invalid_token",
    "invalid token",
    "token used too late",
    "token used too early",
    "audience",
    "audience mismatch",
    "wrong recipient",
    "issuer",
    "invalid token signature",
    "invalid signature",
    "jwt",
    "malformed",
    "expired",
    "no pem found",
    "can't parse token envelope",
    "can't parse token payload",
    "invalid value",
  ].some((marker) => msg.includes(marker));
}

function googleTokenVerificationMessage(message) {
  const msg = String(message || "").toLowerCase();
  if (
    msg.includes("audience") ||
    msg.includes("wrong recipient") ||
    msg.includes("client id")
  ) {
    return "Google sign-in is using a different OAuth client ID than the server. Please check the Google login configuration.";
  }

  return "Google sign-in could not be verified. Please try again.";
}

function googleErrorBody(error, message, details) {
  return {
    ok: false,
    error,
    message,
    ...(process.env.NODE_ENV !== "production" ? { details } : {}),
  };
}

function establishLoginSession(req, user, { loginAtMs = Date.now() } = {}) {
  applyClientSessionLength(req);
  req.session.asUserId = null;
  req.session.loginAt = loginAtMs;
  req.session.user = {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl ?? null,
    role: user.role,
    timezone: user.timezone ?? null,
    language: user.language ?? "en",
    phone: user.phone ?? null,
    marketingPhoneConsentAt: user.marketingPhoneConsentAt ?? null,
    marketingPhoneOptOutAt: user.marketingPhoneOptOutAt ?? null,
  };
}

async function findOrCreateGoogleUser({ email, name }) {
  const existing = await prisma.user.findUnique({
    where: { email },
    select: googleUserSelect,
  });
  if (existing) {
    // Google has checked this address, so an unconfirmed email account that
    // signs in with Google is confirmed too.
    if (!existing.emailVerifiedAt) {
      const emailVerifiedAt = new Date();
      await prisma.user.updateMany({
        where: { id: existing.id, emailVerifiedAt: null },
        data: { emailVerifiedAt, emailConfirmTokenHash: null },
      });
      return { user: { ...existing, emailVerifiedAt }, isNew: false };
    }
    return { user: existing, isNew: false };
  }

  const hashedPassword = await randomHashedPassword();

  try {
    const user = await prisma.user.create({
      data: { email, name, hashedPassword, role: "learner", emailVerifiedAt: new Date() },
      select: googleUserSelect,
    });
    return { user, isNew: true };
  } catch (err) {
    // Two Google callbacks for the same new account can arrive together.
    // If one request wins the insert, the other should continue as a login.
    if (isUniqueConstraintError(err)) {
      logger.warn({ email }, "[google] user create raced with existing account");
      const user = await prisma.user.findUnique({
        where: { email },
        select: googleUserSelect,
      });
      return { user, isNew: false };
    }

    throw err;
  }
}

/**
 * Keeps Apple's refresh token for this account, from the authorization code
 * of its latest Apple sign-in, so deleting the account can revoke it. Returns
 * false when there's nothing to keep (no code, or the key isn't set up).
 */
export async function rememberAppleRefreshToken(userId, authorizationCode, { db = prisma, exchange = exchangeAppleAuthorizationCode } = {}) {
  const refreshToken = authorizationCode ? await exchange(authorizationCode) : null;
  if (!refreshToken) return false;
  await db.user.update({ where: { id: userId }, data: { appleRefreshToken: refreshToken } });
  return true;
}

/**
 * The account for a Sign in with Apple. Found by Apple's id first; otherwise
 * by the email Apple confirmed (linking an existing account, like Google
 * does); otherwise a new learner. Apple's "hide my email" relay addresses are
 * real, working addresses, so they become a new account's email.
 */
export async function findOrCreateAppleUser({ sub, email, emailVerified, name }, db = prisma) {
  const bySub = await db.user.findUnique({ where: { appleSub: sub }, select: googleUserSelect });
  if (bySub) return { user: bySub, isNew: false };

  if (!email || !emailVerified) return { user: null, isNew: false };

  const byEmail = await db.user.findUnique({ where: { email }, select: { ...googleUserSelect, appleSub: true } });
  if (byEmail) {
    // Only link an account that isn't already tied to another Apple id.
    if (byEmail.appleSub && byEmail.appleSub !== sub) return { user: null, isNew: false, conflict: true };
    const { appleSub: _ignored, ...user } = byEmail;
    await db.user.update({
      where: { id: user.id },
      data: {
        appleSub: sub,
        ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: new Date(), emailConfirmTokenHash: null }),
      },
    });
    return { user, isNew: false };
  }

  const hashedPassword = await randomHashedPassword();
  try {
    const user = await db.user.create({
      data: { email, name: name || null, appleSub: sub, hashedPassword, role: "learner", emailVerifiedAt: new Date() },
      select: googleUserSelect,
    });
    return { user, isNew: true };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const user = await db.user.findUnique({ where: { appleSub: sub }, select: googleUserSelect });
      return { user, isNew: false };
    }
    throw err;
  }
}

/* ========================================================================== */
/*                                   LOGIN                                   */
/* ========================================================================== */

router.post("/login", loginLimiter, validateRequest({ body: LoginBodySchema }), async (req, res) => {
  try {
    let { email, password } = req.body;
    email = email.toLowerCase().trim();
    if (!email || !password)
      return res.status(400).json({ error: "Email and password are required" });

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return res.status(401).json({ error: "Invalid credentials" });
    if (user.isDisabled)
      return res.status(403).json({ error: "Account disabled" });

    const ok = await bcrypt.compare(password, user.hashedPassword);
    if (!ok) return res.status(401).json({ error: "Invalid credentials" });

    const sessionUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl ?? null,
      role: user.role,
      timezone: user.timezone ?? null,
      language: user.language ?? "en",
      phone: user.phone ?? null,
      marketingPhoneConsentAt: user.marketingPhoneConsentAt ?? null,
      marketingPhoneOptOutAt: user.marketingPhoneOptOutAt ?? null,
    };
    establishLoginSession(req, sessionUser);
    res.json({ user: sessionUser, needsContactDetails: !user.phone });
  } catch (err) {
    logger.error({ err }, "Login error");
    res.status(500).json({ error: "Failed to login" });
  }
});

/* ========================================================================== */
/*                           GOOGLE OAUTH (ID TOKEN)                          */
/* ========================================================================== */

router.post("/google", authLimiter, validateRequest({ body: GoogleLoginBodySchema }), async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) {
      logger.error(
        {},
        "[google] Missing GOOGLE_CLIENT_ID env; cannot verify token."
      );
      return res.status(500).json(
        googleErrorBody(
          "config_error",
          "Google login is not configured on the server.",
          "GOOGLE_CLIENT_ID is missing"
        )
      );
    }

    const credential =
      typeof req.body?.credential === "string" ? req.body.credential : "";
    if (!credential) {
      return res.status(400).json(
        googleErrorBody(
          "missing_credential",
          "Google did not return a login credential. Please try again.",
          "credential is missing"
        )
      );
    }

    const origin = req.get("origin") || "unknown-origin";
    logger.info(
      { origin, audience: GOOGLE_CLIENT_ID.slice(0, 10) + "..." },
      "[google] verify start"
    );

    let ticket;
    try {
      ticket = await googleClient.verifyIdToken({
        idToken: credential,
        // The website and Android use the web client; iPhones may sign
        // tokens for the iPhone app's own client.
        audience: [GOOGLE_CLIENT_ID, GOOGLE_IOS_CLIENT_ID].filter(Boolean),
      });
    } catch (err) {
      const msg = getErrorMessage(err);
      logger.warn({ err: msg, origin }, "[google] token verification failed");

      if (isGoogleCertificateFetchError(msg)) {
        return res
          .status(503)
          .json(
            googleErrorBody(
              "google_verification_unavailable",
              "Google sign-in could not be verified right now. Please try again in a moment.",
              msg
            )
          );
      }

      if (isGoogleTokenVerificationError(msg)) {
        return res
          .status(401)
          .json(
            googleErrorBody(
              "invalid_google_token",
              googleTokenVerificationMessage(msg),
              msg
            )
          );
      }

      return res
        .status(401)
        .json(
          googleErrorBody(
            "invalid_google_token",
            googleTokenVerificationMessage(msg),
            msg
          )
        );
    }

    const payload = ticket.getPayload();
    const email = String(payload?.email || "")
      .toLowerCase()
      .trim();
    const emailVerified = Boolean(payload?.email_verified);
    const name = payload?.name ? String(payload.name).trim() : null;

    if (!email || !emailVerified) {
      return res.status(400).json(
        googleErrorBody(
          "unverified_email",
          "Your Google account email must be verified before signing in.",
          "missing or unverified email in Google token"
        )
      );
    }

    const { user, isNew } = await findOrCreateGoogleUser({ email, name });
    if (!user) {
      throw new Error("Google user lookup returned no user");
    }

    if (user?.isDisabled) {
      return res.status(403).json(
        googleErrorBody(
          "account_disabled",
          "This account is disabled. Please contact support.",
          `disabled account: ${email}`
        )
      );
    }

    establishLoginSession(req, user);

    if (isNew) {
      await notifyNewRegistration({ user, source: "google" });
    }

    req.session.save((saveErr) => {
      if (saveErr) {
        logger.error({ err: saveErr }, "[google] session.save error");
        return res.status(500).json(
          googleErrorBody(
            "session_error",
            "Google sign-in worked, but the login session could not be saved. Please try again.",
            getErrorMessage(saveErr)
          )
        );
      }
      res.set({
        "Cache-Control":
          "no-store, no-cache, must-revalidate, proxy-revalidate",
        Pragma: "no-cache",
        Expires: "0",
        "Surrogate-Control": "no-store",
        Vary: "Cookie",
      });
      logger.info({ email }, "[google] verify ok → session established");
      return res.json({
        ok: true,
        user: req.session.user,
        needsContactDetails: !user.phone,
      });
    });
  } catch (err) {
    const msg = getErrorMessage(err);
    logger.error({ err }, "[google] login error");
    return res
      .status(500)
      .json(
        googleErrorBody(
          "server_error",
          "We could not complete Google sign-in. Please try again.",
          msg
        )
      );
  }
});

/* ========================================================================== */
/*                     SIGN IN WITH APPLE (iPhone app)                        */
/* ========================================================================== */

router.post("/apple", authLimiter, validateRequest({ body: AppleLoginBodySchema }), async (req, res) => {
  const fail = (status, code, message) => res.status(status).json({ error: message, code });
  try {
    let identity;
    try {
      identity = await verifyAppleIdentityToken(req.body.identityToken);
    } catch (err) {
      if (err instanceof AppleTokenError && err.code === "apple_unavailable") {
        logger.warn({ err: err.message }, "[apple] keys unavailable");
        return fail(503, "apple_unavailable", "Apple sign-in could not be checked right now. Please try again in a moment.");
      }
      logger.warn({ err: getErrorMessage(err) }, "[apple] token rejected");
      return fail(401, "invalid_apple_token", "Apple sign-in did not work. Please try again.");
    }

    const { user, isNew, conflict } = await findOrCreateAppleUser({ ...identity, name: req.body.name });
    if (!user) {
      return conflict
        ? fail(409, "apple_account_conflict", "This email is already linked to a different Apple account. Please sign in another way.")
        : fail(400, "apple_email_missing", "Apple didn't share an email for this account. Please sign in another way.");
    }
    if (user.isDisabled) {
      return fail(403, "account_disabled", "This account is disabled. Please contact support.");
    }

    establishLoginSession(req, user);
    if (isNew) await notifyNewRegistration({ user, source: "apple" });

    // In the background: sign-in never waits on, or fails because of, Apple's token API.
    rememberAppleRefreshToken(user.id, req.body.authorizationCode).catch((err) => {
      logger.warn({ err: getErrorMessage(err), userId: user.id }, "[apple] refresh token not kept");
    });

    req.session.save((saveErr) => {
      if (saveErr) {
        logger.error({ err: saveErr }, "[apple] session.save error");
        return fail(500, "session_error", "Apple sign-in worked, but the login session could not be saved. Please try again.");
      }
      res.set({ "Cache-Control": "no-store", Vary: "Cookie" });
      return res.json({ ok: true, user: req.session.user, needsContactDetails: !user.phone });
    });
  } catch (err) {
    logger.error({ err }, "[apple] login error");
    return fail(500, "server_error", "We could not complete Apple sign-in. Please try again.");
  }
});

/* ========================================================================== */
/*                FACE ID / FINGERPRINT SIGN-IN (learner app)                 */
/* ========================================================================== */

const AppKeyBodySchema = z.object({ key: z.string().trim().min(20).max(200) });

// A key for this phone, made while signed in (not while viewing as someone).
router.post("/app-key", authLimiter, requireAuth, async (req, res) => {
  try {
    if (req.session.asUserId) return res.status(403).json({ error: "Not while viewing as another user" });
    const key = await createSignInKey(prisma, req.session.user.id);
    res.set("Cache-Control", "no-store");
    return res.json({ key });
  } catch (err) {
    logger.error({ err }, "[app-key] create failed");
    return res.status(500).json({ error: "Could not turn on Face ID sign-in" });
  }
});

router.post("/app-key/sign-in", authLimiter, validateRequest({ body: AppKeyBodySchema }), async (req, res) => {
  try {
    const result = await useSignInKey(prisma, req.body.key, googleUserSelect);
    if (result.error === "disabled") return res.status(403).json({ error: "Account disabled", code: "account_disabled" });
    if (result.error) return res.status(401).json({ error: "Please sign in again", code: "key_invalid" });

    establishLoginSession(req, result.user);
    req.session.save((saveErr) => {
      if (saveErr) {
        logger.error({ err: saveErr }, "[app-key] session.save error");
        return res.status(500).json({ error: "Could not sign in. Please try again." });
      }
      res.set({ "Cache-Control": "no-store", Vary: "Cookie" });
      return res.json({ ok: true, user: req.session.user, key: result.key });
    });
  } catch (err) {
    logger.error({ err }, "[app-key] sign-in failed");
    return res.status(500).json({ error: "Could not sign in. Please try again." });
  }
});

// Turning Face ID sign-in off, or "use another account", forgets the key.
router.post("/app-key/remove", authLimiter, validateRequest({ body: AppKeyBodySchema }), async (req, res) => {
  try {
    await removeSignInKey(prisma, req.body.key);
    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "[app-key] remove failed");
    return res.status(500).json({ error: "Could not remove the key" });
  }
});

/* ========================================================================== */
/*                         FREE SESSION JOIN LINK                             */
/* ========================================================================== */

const JoinLinkBodySchema = z.object({ token: z.string().trim().min(10).max(120), via: z.enum(["email", "shared", "whatsapp"]).catch("email") });

// A free-session learner's join link: it signs them in, with no password, and
// says where to go: the lesson once it's open (its Google Meet, or the
// classroom), otherwise the session page.
// Someone on the team who opens it stays signed in as themselves.
router.post("/join-link", joinLinkLimiter, validateRequest({ body: JoinLinkBodySchema }), async (req, res) => {
  res.set({ "Cache-Control": "no-store", Vary: "Cookie" });
  try {
    const join = await findTrialJoin(req.body.token);
    if (join.error) return res.status(join.error === "invalid" ? 404 : 410).json({ error: "This link can't be used", code: join.error });

    const body = { sessionId: join.session.id, open: join.open, meetUrl: join.open ? join.meetUrl : null };
    const current = req.session.user;
    // A coach or an admin trying the link out isn't the learner coming.
    if (join.open && !req.session.asUserId && (!current || current.role === "learner")) {
      await saveLinkClick(prisma, { sessionId: join.session.id, userId: join.user.id, source: req.body.via })
        .catch((err) => logger.error({ err }, "[join-link] could not record the click"));
    }
    if (current?.id === join.user.id && !req.session.asUserId) return res.json({ ...body, signedIn: "already" });
    if (current && current.role !== "learner") return res.json({ ...body, signedIn: "staff" });

    establishLoginSession(req, join.user);
    req.session.save((saveErr) => {
      if (saveErr) {
        logger.error({ err: saveErr }, "[join-link] session.save error");
        return res.status(500).json({ error: "Could not sign in. Please try again." });
      }
      logger.info({ userId: join.user.id, sessionId: join.session.id }, "[join-link] learner signed in by join link");
      return res.json({ ...body, signedIn: "now" });
    });
  } catch (err) {
    logger.error({ err }, "[join-link] failed");
    return res.status(500).json({ error: "Could not open the session. Please try again." });
  }
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie(SESSION_COOKIE_NAME, {
      ...sessionCookieOptions,
      maxAge: undefined, // clear immediately
    });
    res.json({ ok: true });
  });
});

router.get("/me", async (req, res) => {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    Pragma: "no-cache",
    Expires: "0",
    "Surrogate-Control": "no-store",
    Vary: "Cookie",
  });

  if (!req.session.user) return res.json({ user: null });

  const adminUser = await prisma.user.findUnique({
    where: { id: req.session.user.id },
    select: publicUserSelect,
  });

  if (!adminUser || adminUser.isDisabled) {
    req.session.destroy(() => {});
    return res.json({ user: null });
  }

  if (isSessionInvalidatedByPasswordChange(req, adminUser)) {
    req.session.destroy(() => {});
    return res
      .status(401)
      .json({ error: "Session expired, please log in again" });
  }

  if (req.session.asUserId) {
    const asUser = await prisma.user.findUnique({
      where: { id: req.session.asUserId },
      select: publicUserSelect,
    });
    return res.json({
      user: asUser ? { ...asUser, _impersonating: true } : null,
      admin: adminUser,
    });
  }

  return res.json({ user: adminUser });
});

/* ========================================================================== */
/*                           WEBSOCKET AUTH TOKEN                             */
/* ========================================================================== */

router.get("/ws-token", requireAuth, (req, res) => {
  try {
    const userId = String(req.viewUserId || req.user?.id || "").trim();
    if (!userId) {
      return res.status(401).json({ error: "Not authenticated" });
    }

    const { token, expiresAt } = createWsAuthToken({
      userId,
      ttlMs: getWsAuthTokenTtlMs(),
    });

    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      Pragma: "no-cache",
      Expires: "0",
      "Surrogate-Control": "no-store",
      Vary: "Cookie",
    });

    return res.json({ token, expiresAt });
  } catch (err) {
    logger.error({ err }, "Failed to issue websocket token");
    return res.status(500).json({ error: "Failed to issue websocket token" });
  }
});

/* ========================================================================== */
/*                          PASSWORD RESET (2-step)                           */
/* ========================================================================== */

router.post("/password/reset/start", emailCodeLimiter, validateRequest({ body: EmailOnlyBodySchema }), async (req, res) => {
  try {
    const email = String(req.body?.email || "")
      .toLowerCase()
      .trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.json({ ok: true });

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return res.json({ ok: true });

    const prev = await prisma.passwordResetCode.findUnique({
      where: { email },
    });
    if (prev) {
      const last = new Date(prev.updatedAt).getTime();
      const elapsed = Date.now() - last;
      if (elapsed < 60_000) return res.json({ ok: true });
    }

    const code = genCode();
    const data = {
      email,
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + 10 * 60_000),
      attempts: 0,
    };

    await prisma.passwordResetCode.upsert({
      where: { email },
      update: {
        codeHash: data.codeHash,
        expiresAt: data.expiresAt,
        attempts: 0,
      },
      create: data,
    });

    // If queueing fails, keep the anti-enumeration response stable.
    try {
      const emailContent = passwordResetEmail({
        code,
        locale: user.language || req.body.locale,
      });
      await enqueueEmail(email, emailContent.subject, emailContent.html, {
        locale: user.language || req.body.locale,
        userId: user.id,
        eventType: "password_reset",
      });
    } catch (err) {
      logger.error({ err, email }, "password/reset/start enqueue failed");
    }

    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "password/reset/start error");
    return res.json({ ok: true });
  }
});

router.post("/password/reset/complete", emailCodeLimiter, validateRequest({ body: PasswordResetCompleteBodySchema }), async (req, res) => {
  try {
    const email = String(req.body?.email || "")
      .toLowerCase()
      .trim();
    const code = String(req.body?.code || "").trim();
    const newPassword = String(req.body?.newPassword || "");

    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ error: "Valid email is required" });
    }

    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: "A 6-digit code is required" });
    }

    // Reuse shared password validation
    const pwError = validatePasswordStrength(newPassword, "New password");
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      // Don't leak whether the email exists in a detailed way
      return res.status(400).json({ error: "Invalid code" });
    }

    const pr = await prisma.passwordResetCode.findUnique({ where: { email } });
    if (!pr) {
      return res.status(400).json({ error: "Invalid or expired code" });
    }

    // Treat missing expiresAt as invalid/expired for safety
    const now = new Date();
    if (!pr.expiresAt || now >= pr.expiresAt) {
      await prisma.passwordResetCode.delete({ where: { email } });
      return res
        .status(400)
        .json({ error: "Code expired. Request a new one." });
    }

    if (pr.attempts >= 5) {
      await prisma.passwordResetCode.delete({ where: { email } });
      return res
        .status(429)
        .json({ error: "Too many attempts. Try again later." });
    }

    const ok = pr.codeHash === hashCode(code);
    if (!ok) {
      await prisma.passwordResetCode.update({
        where: { email },
        data: { attempts: { increment: 1 } },
      });
      return res.status(400).json({ error: "Invalid code" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const passwordChangedAt = new Date();
    await prisma.user.update({
      where: { email },
      data: { hashedPassword, passwordChangedAt },
    });

    await prisma.passwordResetCode.delete({ where: { email } });

    // Log the user in immediately
    establishLoginSession(req, user, {
      loginAtMs: passwordChangedAt.getTime(),
    });

    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "password/reset/complete error");
    return res.status(500).json({ error: "Failed to reset password" });
  }
});

/* ========================================================================== */
/*                REGISTER (instant) + EMAIL CONFIRMATION LINK                */
/* ========================================================================== */

// Sign-up creates the account and signs the learner in straight away. A
// confirmation link is emailed afterwards; until it is opened the dashboard
// shows a reminder. Nothing is blocked on the email arriving.
async function completeRegistration(req, res) {
  try {
    const email = String(req.body?.email || "")
      .toLowerCase()
      .trim();
    const password = String(req.body?.password || "");
    let name = String(req.body?.name || "");
    let phone = normalizePhone(req.body?.phone);
    if (!phone && req.body?.trialInviteToken) {
      const invite = await prisma.trialInvite.findUnique({ where: { token: req.body.trialInviteToken }, select: { name: true, phone: true } });
      if (!invite) return res.status(400).json({ code: "INVALID_INPUT", error: "This booking link is not valid" });
      phone = invite.phone;
      name = name || invite.name;
    }
    const marketingPhoneConsent = Boolean(req.body?.marketingPhoneConsent);
    const guardianConsent = req.body?.guardianConsent === true;
    const { trial } = req.body;

    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ error: "Valid email is required" });
    }

    const passwordError = validatePasswordStrength(password, "Password");
    if (passwordError) {
      return res.status(400).json({ code: "INVALID_PASSWORD", error: passwordError });
    }

    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) {
      return res.status(409).json({ code: "EMAIL_ALREADY_REGISTERED", error: "Email is already registered" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const confirm = newConfirmToken();
    const { user, request } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          name: name || null,
          phone,
          hashedPassword,
          role: "learner",
          emailConfirmTokenHash: confirm.hash,
          emailConfirmSentAt: new Date(),
          ...(trial ? { language: trial.locale } : req.body?.locale ? { language: req.body.locale } : {}),
          ...(guardianConsent ? { guardianConsentAt: new Date() } : {}),
          ...(marketingPhoneConsent
            ? {
                marketingPhoneConsentAt: new Date(),
                marketingPhoneConsentSource: "registration",
                marketingPhoneConsentVersion: MARKETING_PHONE_CONSENT_VERSION,
              }
            : {}),
        },
        select: googleUserSelect,
      });

      const request = trial
        ? await tx.freeSessionRequest.create({ data: { ...trial, userId: user.id, name, phone, email } })
        : null;
      return { user, request };
    });

    establishLoginSession(req, user);
    await Promise.all([
      queueConfirmEmail({ user, rawToken: confirm.raw, locale: trial?.locale || req.body?.locale || user.language }),
      notifyNewRegistration({ user, source: "email" }),
      request && notifyFreeSessionRequest(request),
    ]);

    return res.json({ ok: true, user, ...(request ? { requestId: request.id } : {}) });
  } catch (err) {
    if (err.code === "P2002") {
      return res.status(409).json({ code: "EMAIL_ALREADY_REGISTERED", error: "Email is already registered" });
    }
    logger.error({ err }, "register/complete error");
    return res.status(500).json({ error: "Failed to complete registration" });
  }
}

// Opened from the email. Works whether or not the learner is signed in on
// this device; a used or replaced link is reported as invalid.
router.post("/email/confirm", authLimiter, validateRequest({ body: ConfirmEmailBodySchema }), async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { emailConfirmTokenHash: hashConfirmToken(req.body.token) },
      select: { id: true, email: true, emailVerifiedAt: true },
    });
    if (!user) {
      return res.status(400).json({ code: "CONFIRM_LINK_INVALID", error: "This confirmation link is not valid any more" });
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: user.emailVerifiedAt || new Date(), emailConfirmTokenHash: null },
    });
    return res.json({ ok: true, email: user.email });
  } catch (err) {
    logger.error({ err }, "email/confirm error");
    return res.status(500).json({ error: "Could not confirm the email" });
  }
});

// "Send the link again" from the dashboard reminder.
router.post("/email/confirm/resend", emailCodeLimiter, requireAuth, async (req, res) => {
  try {
    const userId = req.session?.user?.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, language: true, emailVerifiedAt: true, emailConfirmSentAt: true },
    });
    if (!user) return res.status(401).json({ error: "Not authenticated" });
    if (user.emailVerifiedAt) return res.json({ ok: true, alreadyConfirmed: true });

    const elapsed = user.emailConfirmSentAt ? Date.now() - new Date(user.emailConfirmSentAt).getTime() : Infinity;
    if (elapsed < 60_000) {
      return res.status(429).json({ code: "CONFIRM_RESEND_WAIT", error: `Please wait ${Math.ceil((60_000 - elapsed) / 1000)}s before resending` });
    }

    const confirm = newConfirmToken();
    await prisma.user.update({
      where: { id: user.id },
      data: { emailConfirmTokenHash: confirm.hash, emailConfirmSentAt: new Date() },
    });
    const result = await queueConfirmEmail({ user, rawToken: confirm.raw, locale: req.body?.locale || user.language });
    if (!result?.queued) {
      return res.status(503).json({ code: "CONFIRM_EMAIL_UNAVAILABLE", error: "We couldn't send the email right now" });
    }
    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "email/confirm/resend error");
    return res.status(500).json({ error: "Could not send the confirmation email" });
  }
});

router.post("/register/complete", emailCodeLimiter,
  validateRequest({ body: PlainRegisterCompleteBodySchema }), completeRegistration);
router.post("/register/complete-trial", emailCodeLimiter,
  validateRequest({ body: CompleteTrialRegistrationBodySchema }), completeRegistration);

export default router;
