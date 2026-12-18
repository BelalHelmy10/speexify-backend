import axios from "axios";
import { trialJoinToken } from "./trialJoinLinks.js";

// WhatsApp session reminders go through YCloud, connected to the company's
// WhatsApp Business app number (coexistence), so learners hear from the number
// they already know. Nothing is queued or sent until the key and number are set.
export const whatsappTransport = { post: (...args) => axios.post(...args) };

export function whatsappConfiguration() {
  const apiKey = process.env.YCLOUD_API_KEY || "";
  const from = toWhatsAppNumber(process.env.WHATSAPP_FROM || "");
  return {
    enabled: Boolean(apiKey && from) && process.env.WHATSAPP_REMINDERS_ENABLED !== "false",
    apiKey,
    from,
    template: process.env.WHATSAPP_REMINDER_TEMPLATE || "session_reminder",
    language: process.env.WHATSAPP_REMINDER_LANGUAGE || "ar",
    // A free session's reminder, whose button is the learner's join link
    // (docs/trial-join-links.md). Until it's set, free sessions use the one above.
    trialTemplate: process.env.WHATSAPP_TRIAL_REMINDER_TEMPLATE || "",
    trialLanguage: process.env.WHATSAPP_TRIAL_REMINDER_LANGUAGE || "ar",
    baseUrl: String(process.env.YCLOUD_API_URL || "https://api.ycloud.com/v2").replace(/\/+$/, ""),
  };
}

/** Turn a stored phone into E.164. Numbers without a country code are taken
 * as Egyptian (01xxxxxxxxx), which is how most learners type them. */
export function toWhatsAppNumber(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (/^01[0125]\d{8}$/.test(digits)) digits = `2${digits}`;
  else if (/^1[0125]\d{8}$/.test(digits)) digits = `20${digits}`;
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

function formatTime(date, timeZone, locale) {
  const options = { hour: "numeric", minute: "2-digit" };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: timeZone || "Africa/Cairo" }).format(new Date(date));
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "Africa/Cairo" }).format(new Date(date));
  }
}

/** Template parameters for the approved reminder:
 * body {{1}} name, {{2}} Arabic time, {{3}} name, {{4}} English time;
 * URL button suffix = session id. A free session's learner gets the trial
 * template instead, once it's set: same body, and the URL button suffix is
 * their join code, so the button signs them in and opens the classroom. */
export function buildWhatsAppReminder(session, person) {
  const firstName = String(person.name || "").trim().split(/\s+/)[0] || "";
  const body = [
    firstName || "صديقنا",
    formatTime(session.startAt, person.timezone, "ar-EG"),
    firstName || "there",
    formatTime(session.startAt, person.timezone, "en-US"),
  ];
  const { trialTemplate, trialLanguage } = whatsappConfiguration();
  const joinCode = session.isTrial && trialTemplate && person.role === "learner" ? trialJoinToken(session.id, person.id) : null;
  if (joinCode) return { body, button: joinCode, template: trialTemplate, language: trialLanguage };
  return { body, button: String(session.id) };
}

/** Sends an approved template. `template` and `language` default to the
 * session reminder; other messages (such as Plan B) pass their own. */
export async function sendWhatsAppTemplate({ to, body = [], button = null, externalId = null, template = null, language = null }) {
  const config = whatsappConfiguration();
  if (!config.enabled) throw new Error("WhatsApp reminders are not configured");
  const recipient = toWhatsAppNumber(to);
  if (!recipient) {
    const error = new Error("Recipient phone number is not valid for WhatsApp");
    error.statusCode = 400;
    throw error;
  }
  const components = [{ type: "body", parameters: body.map((text) => ({ type: "text", text: String(text) })) }];
  if (button) components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: String(button) }] });
  try {
    const response = await whatsappTransport.post(`${config.baseUrl}/whatsapp/messages`, {
      from: config.from,
      to: recipient,
      type: "template",
      template: { name: template || config.template, language: { code: language || config.language }, components },
      ...(externalId ? { externalId: String(externalId) } : {}),
    }, {
      headers: { "X-API-Key": config.apiKey, "Content-Type": "application/json" },
      timeout: 15_000,
    });
    return { providerMessageId: response?.data?.id || null, status: response?.data?.status || null };
  } catch (err) {
    const status = err.response?.status;
    const detail = err.response?.data?.error;
    const error = new Error(`WhatsApp send failed${status ? ` (${status})` : ""}: ${detail?.code || ""} ${detail?.message || err.message}`.trim());
    // 422 is a business rule (template not approved, quota): retrying won't help.
    error.statusCode = status === 422 ? 400 : status;
    throw error;
  }
}
