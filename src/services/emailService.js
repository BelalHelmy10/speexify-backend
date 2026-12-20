// src/services/emailService.js
import axios from "axios";
import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { normalizeEmailLocale, withEmailDirection } from "./emailTemplates.js";
import { recordBusinessMetric } from "../observability/metrics.js";
import { notifyOperationalAlert } from "../observability/alerts.js";
import { checkReminderDelivery } from "./sessionReminderService.js";
import { CHAT_EMAIL_EVENT, checkChatEmailDelivery } from "./chatEmailDelivery.js";
import { sendDeviceNotification } from "./pushNotificationService.js";
import { sendAppPush } from "./appPushService.js";
import { sendWhatsAppTemplate } from "./whatsappService.js";

const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const EMAIL_FROM =
  process.env.EMAIL_FROM || "Speexify <no-reply@mail.speexify.com>";
const DELIVERY_RETRY_DELAYS_MS = [
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];
const RESEND_DAILY_QUOTA_ERROR = "daily_quota_exceeded";
const RESEND_DAILY_QUOTA_EVENT = "reached_daily_quota";

function parseFromHeader(from) {
  let name = "Speexify";
  let email = String(from || "").trim();

  const match = email.match(/^(.*)<(.+@.+)>$/);
  if (match) {
    name = match[1].trim().replace(/^"|"$/g, "") || "Speexify";
    email = match[2].trim();
  }

  return { name, email };
}

function normalizeRecipients(to) {
  // supports: string, array of strings, {email, name}, array of {email, name}
  if (!to) return [];

  const arr = Array.isArray(to) ? to : String(to).split(",");

  return arr
    .map((item) => {
      if (!item) return null;

      if (typeof item === "string") {
        return { email: item.trim().toLowerCase() };
      }

      if (typeof item === "object" && item.email) {
        return { email: String(item.email).trim().toLowerCase(), name: item.name?.trim() };
      }

      return null;
    })
    .filter(Boolean);
}

function retryDelayMs(attempts) {
  return DELIVERY_RETRY_DELAYS_MS[
    Math.min(Math.max(Number(attempts) - 1, 0), DELIVERY_RETRY_DELAYS_MS.length - 1)
  ];
}

function resendDailyQuotaRetryAt(quotaAt, deliveryId) {
  const reset = new Date(quotaAt);
  if (!Number.isFinite(reset.getTime())) reset.setTime(Date.now());
  reset.setUTCHours(24, 0, 0, 0);
  // Spread retries across the first minute after the UTC quota reset.
  return new Date(reset.getTime() + 1000 * (1 + deliveryId % 60));
}

function resendRetryAfter(value, now) {
  if (!value) return 0;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Math.max(0, milliseconds || 0);
}

async function sendViaResend(toList, subject, html, idempotencyKey = null) {
  const { name, email } = parseFromHeader(EMAIL_FROM);
  const payload = {
    from: name ? `${name} <${email}>` : email,
    to: toList.map((r) => r.email),
    subject: String(subject || ""),
    html: String(html || ""),
  };

  const response = await axios.post("https://api.resend.com/emails", payload, {
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    timeout: 15000,
  });
  return { providerMessageId: response?.data?.id || null };
}

async function filterSuppressedRecipients(toList) {
  if (!prisma.emailSuppression || !toList.length) {
    return { allowed: toList, suppressed: [] };
  }

  const emails = [...new Set(toList.map((recipient) => recipient.email))];
  const rows = await prisma.emailSuppression.findMany({
    where: { email: { in: emails } },
    select: { email: true, reason: true },
  });
  const suppressedByEmail = new Map(rows.map((row) => [row.email, row.reason]));
  return {
    allowed: toList.filter((recipient) => !suppressedByEmail.has(recipient.email)),
    suppressed: toList.filter((recipient) => suppressedByEmail.has(recipient.email)),
  };
}

async function markDeliveryFailed(deliveryId, error, attempts, expiresAt = null, channel = "EMAIL") {
  const now = Date.now();
  const resendError = channel === "EMAIL" ? error.response?.data?.name : null;
  const quotaExceeded = resendError === RESEND_DAILY_QUOTA_ERROR;
  const retryAfter = channel === "EMAIL" && error.response?.status === 429
    ? resendRetryAfter(error.response.headers?.["retry-after"], now)
    : 0;
  const backoff = expiresAt ? [10_000, 30_000, 60_000][Math.min(attempts - 1, 2)] : retryDelayMs(attempts);
  const scheduledRetry = quotaExceeded ? resendDailyQuotaRetryAt(now, deliveryId).getTime() : now + backoff;
  const nextAttemptAt = new Date(Math.max(now + retryAfter, scheduledRetry));
  const expired = expiresAt && nextAttemptAt >= new Date(expiresAt);
  const permanent = expiresAt && !quotaExceeded && (attempts >= 5 || ([400, 401, 403, 404, 410, 413].includes(error.statusCode || error.response?.status)));
  const lastError = [resendError, error?.message || error || "Email delivery failed"].filter(Boolean).join(": ").slice(0, 1000);
  await prisma.notificationDelivery.update({
    where: { id: deliveryId },
    data: {
      status: expired ? "EXPIRED" : permanent ? "EXHAUSTED" : "FAILED",
      attempts,
      nextAttemptAt,
      lastAttemptAt: new Date(),
      lastError,
      lockedAt: null,
      lockedBy: null,
    },
  });
  if (channel === "EMAIL") recordBusinessMetric("email", "failed");
  if (quotaExceeded) alertResendDailyQuota();
}

function alertResendDailyQuota() {
  void notifyOperationalAlert({
    key: "email-resend-daily-quota",
    severity: "critical",
    title: "Transactional email daily quota reached",
    actual: "Resend delays new emails until the quota resets at midnight UTC",
  });
}

/**
 * sendEmail(to, subject, html)
 * - Uses Resend API
 * - If RESEND_API_KEY missing -> logs and returns (safe dev mode)
 */
export async function sendEmail(to, subject, html, options = {}) {
  const recipients = normalizeRecipients(to);
  const localizedHtml = withEmailDirection(html, normalizeEmailLocale(options.locale));

  if (!recipients.length) {
    logger.warn({ to, subject }, "sendEmail called with no valid recipients");
    return;
  }

  const { allowed: toList, suppressed } = await filterSuppressedRecipients(recipients);
  if (suppressed.length) {
    recordBusinessMetric("email", "suppressed", { count: suppressed.length });
  }
  if (!toList.length) {
    logger.warn({ subject, suppressed: suppressed.map((recipient) => recipient.email) }, "Email skipped for suppressed recipients");
    return { sent: false, suppressed: true, deliveryId: null };
  }

  const delivery = options.track
    ? await prisma.notificationDelivery.create({
        data: {
          userId: options.userId || null,
          notificationId: options.notificationId || null,
          eventType: String(options.eventType || "email"),
          recipient: toList.map((recipient) => recipient.email).join(","),
          subject: String(subject || ""),
          bodyHtml: localizedHtml,
          status: "PROCESSING",
          attempts: 1,
          lastAttemptAt: new Date(),
        },
      })
    : null;

  if (!RESEND_API_KEY) {
    logger.info(
      { to: toList, subject },
      "[DEV EMAIL] Email NOT SENT — RESEND_API_KEY is missing."
    );
    if (delivery) {
      await markDeliveryFailed(
        delivery.id,
        new Error("RESEND_API_KEY is not configured"),
        delivery.attempts
      );
    }
    return { sent: false, deliveryId: delivery?.id || null };
  }

  try {
    const provider = await sendViaResend(toList, subject, localizedHtml);
    recordBusinessMetric("email", "sent");

    if (delivery) {
      await prisma.notificationDelivery.update({
        where: { id: delivery.id },
        data: {
          status: "SENT",
          providerMessageId: provider.providerMessageId,
          sentAt: new Date(),
          lockedAt: null,
          lockedBy: null,
        },
      });
    }

    logger.info({ to: toList, subject }, "📧 Email sent via Resend");
    return { sent: true, deliveryId: delivery?.id || null };
  } catch (err) {
    if (delivery) {
      await markDeliveryFailed(delivery.id, err, delivery.attempts);
    }
    logger.error(
      {
        to: toList,
        subject,
        message: err.message,
        status: err.response?.status,
        responseData: err.response?.data,
      },
      "❌ Failed to send email via Resend"
    );
    throw err;
  }
}

/**
 * Persist an email for the notification worker without contacting the provider
 * during the booking/cancellation request. The row is the durable handoff.
 */
export async function enqueueEmail(to, subject, html, options = {}) {
  const recipients = normalizeRecipients(to);
  const localizedHtml = withEmailDirection(html, normalizeEmailLocale(options.locale));

  if (!recipients.length) {
    logger.warn({ to, subject }, "enqueueEmail called with no valid recipients");
    return { queued: false, deliveryId: null };
  }

  let filtered;
  try {
    filtered = await filterSuppressedRecipients(recipients);
  } catch (error) {
    recordBusinessMetric("email", "queueFailures");
    void notifyOperationalAlert({
      key: "email-suppression-lookup-failed",
      severity: "critical",
      title: "Email suppression lookup failed",
      actual: error?.message || "database error",
    });
    throw error;
  }

  if (filtered.suppressed.length) {
    recordBusinessMetric("email", "suppressed", { count: filtered.suppressed.length });
  }
  if (!filtered.allowed.length) {
    logger.warn({ subject, suppressed: filtered.suppressed.map((recipient) => recipient.email) }, "Email not queued for suppressed recipients");
    return { queued: false, suppressed: true, deliveryId: null };
  }

  const toList = filtered.allowed;

  let delivery;
  try {
    delivery = await prisma.notificationDelivery.create({
      data: {
        userId: options.userId || null,
        notificationId: options.notificationId || null,
        eventType: String(options.eventType || "email"),
        recipient: toList.map((recipient) => recipient.email).join(","),
        subject: String(subject || ""),
        bodyHtml: localizedHtml,
        status: "PENDING",
        attempts: 0,
        // A later start lets a waiting email be called off first (see checkChatEmailDelivery).
        nextAttemptAt: options.notBefore instanceof Date ? options.notBefore : new Date(),
        ...(options.deliveryKey ? { deliveryKey: String(options.deliveryKey) } : {}),
        ...(options.payload ? { payload: options.payload } : {}),
      },
      select: { id: true },
    });
  } catch (error) {
    // The same email (same deliveryKey) is already queued.
    if (options.deliveryKey && error?.code === "P2002") return { queued: false, duplicate: true, deliveryId: null };
    recordBusinessMetric("email", "queueFailures");
    void notifyOperationalAlert({
      key: "email-queue-write-failed",
      severity: "critical",
      title: "Transactional email could not be queued",
      actual: error?.message || "database error",
      context: { eventType: options.eventType || "email" },
    });
    throw error;
  }

  recordBusinessMetric("email", "queued");

  return { queued: true, deliveryId: delivery.id };
}

/**
 * Retry durable email deliveries. The claim update makes the worker safe to
 * run on more than one instance without sending the same row concurrently.
 */
export async function processNotificationDeliveryBatch({
  limit = 100,
  workerId = `notifications-${process.pid}`,
} = {}) {
  const now = new Date();
  await prisma.notificationDelivery.updateMany({
    where: { status: "PROCESSING", lockedAt: { lt: new Date(now.getTime() - 15 * 60_000) } },
    data: { status: "FAILED", nextAttemptAt: now, lastError: "Recovered stale notification delivery claim", lockedAt: null, lockedBy: null },
  });
  await prisma.notificationDelivery.updateMany({
    where: { status: { in: ["PENDING", "FAILED"] }, expiresAt: { lte: now } },
    data: { status: "EXPIRED", lockedAt: null, lockedBy: null },
  });
  const candidates = await prisma.notificationDelivery.findMany({
    where: { status: { in: ["PENDING", "FAILED"] }, nextAttemptAt: { lte: now } },
    orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { nextAttemptAt: "asc" }, { id: "asc" }],
    take: Math.min(Math.max(Number(limit) || 100, 1), 100),
  });
  let succeeded = 0;
  let failed = 0;
  async function deliver(candidate) {
    const claimed = await prisma.notificationDelivery.updateMany({
      where: { id: candidate.id, status: candidate.status, nextAttemptAt: { lte: now } },
      data: { status: "PROCESSING", attempts: { increment: 1 }, lockedAt: new Date(), lockedBy: workerId, lastAttemptAt: new Date() },
    });
    if (claimed.count !== 1) return;
    const attempt = Number(candidate.attempts || 0) + 1;
    const finish = (status, extra = {}) => prisma.notificationDelivery.update({
      where: { id: candidate.id }, data: { status, lockedAt: null, lockedBy: null, ...extra },
    });
    try {
      const eligibility = candidate.eventType === CHAT_EMAIL_EVENT
        ? await checkChatEmailDelivery(candidate)
        : await checkReminderDelivery(candidate);
      if (!eligibility.allowed) {
        await finish(eligibility.status, eligibility.nextAttemptAt ? { nextAttemptAt: eligibility.nextAttemptAt } : {});
        return;
      }
      if (eligibility.refresh) {
        await prisma.notificationDelivery.update({ where: { id: candidate.id }, data: eligibility.refresh });
        Object.assign(candidate, eligibility.refresh);
      }
      let providerMessageId = null;
      let notificationId = candidate.notificationId;
      let feedbackReset = {};
      if (candidate.channel === "IN_APP") {
        const { createNotification } = await import("./notificationsService.js");
        const notification = await createNotification({
          userId: candidate.userId, type: candidate.eventType,
          title: candidate.payload.title, body: candidate.payload.body, data: candidate.payload.data,
          deliveryKey: candidate.deliveryKey, skipPreferenceCheck: true, skipDedup: true,
        });
        notificationId = notification.id;
      } else if (candidate.channel === "PUSH") {
        const subscription = candidate.pushSubscriptionId && await prisma.pushSubscription.findFirst({
          where: { id: candidate.pushSubscriptionId, userId: candidate.userId },
        });
        if (!subscription) {
          await finish("CANCELED");
          return;
        }
        const ttl = Math.floor((new Date(candidate.expiresAt).getTime() - Date.now()) / 1000);
        if (ttl <= 0) { await finish("EXPIRED"); return; }
        const topic = createHash("sha256").update(candidate.deliveryKey).digest("base64url").slice(0, 32);
        await sendDeviceNotification(subscription, {
          ...candidate.payload, tag: `speexify-session-${candidate.sessionId}`,
        }, { ttl, topic });
      } else if (candidate.channel === "APP_PUSH") {
        const device = candidate.payload?.appPushTokenId && await prisma.appPushToken.findFirst({
          where: { id: candidate.payload.appPushTokenId, userId: candidate.userId },
        });
        if (!device) {
          await finish("CANCELED");
          return;
        }
        const ttl = Math.floor((new Date(candidate.expiresAt).getTime() - Date.now()) / 1000);
        if (ttl <= 0) { await finish("EXPIRED"); return; }
        const sent = await sendAppPush(device.token, {
          title: candidate.payload.title, body: candidate.payload.body, data: candidate.payload.data,
          ttlSeconds: ttl, collapseId: `speexify-session-${candidate.sessionId}`,
        });
        providerMessageId = sent.ticketId;
      } else if (candidate.channel === "WHATSAPP") {
        const message = candidate.payload?.whatsapp;
        if (!message) { await finish("CANCELED", { lastError: "WhatsApp reminder has no message" }); return; }
        const provider = await sendWhatsAppTemplate({
          to: candidate.recipient, body: message.body, button: message.button, externalId: `delivery-${candidate.id}`,
          template: message.template, language: message.language,
        });
        providerMessageId = provider.providerMessageId;
      } else if (!candidate.channel || candidate.channel === "EMAIL") {
        if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY is not configured");
        const filtered = await filterSuppressedRecipients(normalizeRecipients(candidate.recipient));
        if (!filtered.allowed.length) {
          await finish("SUPPRESSED", { lastError: "Recipient is on the provider suppression list" });
          recordBusinessMetric("email", "suppressed");
          return;
        }
        const failedMessage = candidate.providerEventType === "email.failed" ? candidate.providerMessageId : null;
        // Resend replays the previous response for the same idempotency key.
        const key = failedMessage ? `delivery/${candidate.id}/retry/${failedMessage}` : `delivery/${candidate.id}`;
        const provider = await sendViaResend(filtered.allowed, candidate.subject, candidate.bodyHtml, key);
        providerMessageId = provider.providerMessageId;
        recordBusinessMetric("email", "sent");
        if (failedMessage) {
          feedbackReset = { providerEventId: null, providerEventType: null, providerEventAt: null };
        }
      } else {
        await finish("CANCELED", { lastError: "Unsupported delivery channel" });
        return;
      }
      await finish("SENT", { providerMessageId, notificationId, sentAt: new Date(), lastError: null, ...feedbackReset });
      succeeded += 1;
    } catch (error) {
      if (candidate.channel === "APP_PUSH" && error.deviceGone) {
        await prisma.appPushToken.deleteMany({ where: { id: candidate.payload?.appPushTokenId, userId: candidate.userId } });
        await finish("CANCELED", { lastError: "App token no longer valid" });
        return;
      }
      if (candidate.channel === "PUSH" && [404, 410].includes(error.statusCode)) {
        await prisma.pushSubscription.deleteMany({ where: { id: candidate.pushSubscriptionId, userId: candidate.userId } });
        await finish("CANCELED", { lastError: "Device subscription expired" });
        return;
      }
      await markDeliveryFailed(candidate.id, error, attempt, candidate.expiresAt, candidate.channel || "EMAIL");
      failed += 1;
      logger.error({
        message: error.message, code: error.response?.data?.name || error.code,
        status: error.response?.status, deliveryId: candidate.id, channel: candidate.channel, attempts: attempt,
      }, "notification delivery failed");
    }
  }
  // Bound provider concurrency while preventing slow email sends from blocking
  // all of the website and device reminders in this batch.
  for (let i = 0; i < candidates.length; i += 5) {
    await Promise.all(candidates.slice(i, i + 5).map(deliver));
  }
  return { inspected: candidates.length, succeeded, failed };
}

function normalizeProviderRecipients(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || "").trim().toLowerCase()).filter(Boolean);
  return normalizeRecipients(value).map((recipient) => recipient.email);
}

// A bounce or complaint is the last word on an email. Resend may deliver its
// events more than once and out of order, so a late "sent" or "delivered"
// must not hide one.
const FINAL_DELIVERY_STATUSES = new Set(["BOUNCED", "COMPLAINED"]);

function isLateDeliveryEvent(delivery, nextStatus, eventAt) {
  if (FINAL_DELIVERY_STATUSES.has(delivery.status) && !FINAL_DELIVERY_STATUSES.has(nextStatus)) return true;
  const lastAt = delivery.providerEventAt ? new Date(delivery.providerEventAt).getTime() : NaN;
  const thisAt = eventAt ? new Date(eventAt).getTime() : NaN;
  return !FINAL_DELIVERY_STATUSES.has(nextStatus) && thisAt < lastAt;
}

/**
 * Apply a signed provider event to the durable delivery ledger. Bounce and
 * complaint events permanently suppress the address so later retries cannot
 * keep damaging sender reputation.
 *
 * Resend's payload has no id of its own; `eventId` is the signed `svix-id`
 * header, which stays the same when an event is sent again.
 */
export async function recordResendWebhookEvent(event = {}, { eventId: deliveredEventId = null } = {}) {
  const type = String(event.type || "").toLowerCase();
  const data = event.data && typeof event.data === "object" ? event.data : {};
  const eventId = String(deliveredEventId || event.id || "").trim() || null;
  const providerMessageId = String(data.email_id || data.id || "").trim() || null;
  const recipient = normalizeProviderRecipients(data.to || data.recipient || [])[0] || null;
  const eventAt = event.created_at || data.created_at || null;

  if (!type || (!eventId && !providerMessageId && !recipient)) {
    return { handled: false, reason: "missing_provider_event_identity" };
  }

  const isBounce = type.includes("bounced");
  const isComplaint = type.includes("complained") || type.includes("complaint");

  // Every write below is safe to repeat. A repeated bounce or complaint still
  // runs them, in case the first attempt failed halfway; only the alert is
  // left out (see below).
  if (eventId && prisma.notificationDelivery && !isBounce && !isComplaint) {
    const duplicate = await prisma.notificationDelivery.findFirst({
      where: { providerEventId: eventId },
      select: { id: true },
    });
    if (duplicate) return { handled: true, duplicate: true, deliveryId: duplicate.id };
  }

  const delivery = providerMessageId
    ? await prisma.notificationDelivery.findFirst({
        where: { providerMessageId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })
    : recipient
      ? await prisma.notificationDelivery.findFirst({
          where: { recipient: { contains: recipient } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        })
      : null;

  const isDelivered = type === "email.delivered";
  const isSent = type === "email.sent";
  const isFailed = type === "email.failed";
  const failureReason = data.failed?.reason || data.reason || data.message || type;
  const quotaFailed = isFailed && failureReason === RESEND_DAILY_QUOTA_EVENT && !!providerMessageId;
  const retryAt = quotaFailed && delivery
    ? resendDailyQuotaRetryAt(eventAt || Date.now(), delivery.id)
    : null;
  let nextStatus = isDelivered || isSent ? "SENT" : null;
  if (isBounce) nextStatus = "BOUNCED";
  if (isComplaint) nextStatus = "COMPLAINED";
  if (isFailed) {
    nextStatus = retryAt ? "FAILED" : "EXHAUSTED";
    if (delivery?.expiresAt && retryAt && retryAt >= delivery.expiresAt) nextStatus = "EXPIRED";
  }

  const staleSend = isSent && delivery?.providerEventType === "email.failed";
  if (delivery && nextStatus && !staleSend && !isLateDeliveryEvent(delivery, nextStatus, eventAt)) {
    await prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: nextStatus,
        providerMessageId: providerMessageId || undefined,
        providerEventId: eventId || undefined,
        providerEventType: type,
        providerEventAt: eventAt ? new Date(eventAt) : new Date(),
        sentAt: nextStatus === "SENT" ? (delivery.sentAt || new Date()) : undefined,
        lastError: nextStatus === "SENT" ? null : String(failureReason).slice(0, 1000),
        nextAttemptAt: retryAt || undefined,
        lockedAt: null,
        lockedBy: null,
      },
    });
    if (quotaFailed) alertResendDailyQuota();
  }

  if ((isBounce || isComplaint) && recipient && prisma.emailSuppression) {
    const alreadyRecorded = eventId
      ? await prisma.emailSuppression.findFirst({ where: { providerEventId: eventId }, select: { id: true } })
      : null;
    await prisma.emailSuppression.upsert({
      where: { email: recipient },
      update: {
        reason: isComplaint ? "complaint" : "bounce",
        source: "resend",
        providerEventId: eventId,
        lastEventAt: eventAt ? new Date(eventAt) : new Date(),
      },
      create: {
        email: recipient,
        reason: isComplaint ? "complaint" : "bounce",
        source: "resend",
        providerEventId: eventId,
        lastEventAt: eventAt ? new Date(eventAt) : new Date(),
      },
    });
    if (alreadyRecorded) return { handled: true, duplicate: true, deliveryId: delivery?.id || null, status: nextStatus };
    recordBusinessMetric("email", isComplaint ? "complained" : "bounced");
    void notifyOperationalAlert({
      key: isComplaint ? "email-complaint" : "email-bounce",
      severity: "warning",
      title: isComplaint ? "Email complaint received" : "Email bounce received",
      actual: recipient,
      context: { eventType: type, deliveryId: delivery?.id || null },
    });
  }

  return { handled: true, deliveryId: delivery?.id || null, status: nextStatus };
}
