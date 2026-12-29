import axios from "axios";

// Push notifications to the Speexify learner app through Expo's push
// service, which hands them to Apple (APNs) or Google (FCM).
// EXPO_ACCESS_TOKEN is optional: set it once "enhanced push security" is
// turned on for the Expo project, so only this server can send to the app.

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export const appPushTransport = { post: (url, body, config) => axios.post(url, body, config) };

export function isExpoPushToken(value) {
  return typeof value === "string" && value.length <= 200
    && /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/.test(value);
}

export class AppPushError extends Error {
  constructor(message, { statusCode, deviceGone = false } = {}) {
    super(message);
    this.name = "AppPushError";
    this.statusCode = statusCode;
    // True when the phone uninstalled the app or the token is no longer valid.
    this.deviceGone = deviceGone;
  }
}

/**
 * Send one notification to one app token.
 * `data.path` is the app screen to open when the notification is tapped.
 * `badge` is the number to show on the app's icon (iPhone); left alone when not given.
 * `channelId` is the Android channel; send one the phone has made (see channelFor).
 */
export async function sendAppPush(token, { title, body, data = {}, ttlSeconds = 3600, collapseId, badge, channelId = "reminders" } = {}) {
  if (!isExpoPushToken(token)) throw new AppPushError("Invalid app push token", { statusCode: 400, deviceGone: true });
  const headers = { Accept: "application/json", "Content-Type": "application/json" };
  if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  const message = {
    to: token,
    title,
    body,
    data,
    sound: "default",
    priority: "high",
    channelId,
    ttl: Math.max(0, Math.min(Math.floor(ttlSeconds), 2_419_200)),
    ...(collapseId ? { collapseId } : {}),
    ...(Number.isInteger(badge) && badge >= 0 ? { badge } : {}),
  };
  let response;
  try {
    response = await appPushTransport.post(EXPO_PUSH_URL, message, { headers, timeout: 15_000 });
  } catch (error) {
    throw new AppPushError(`Expo push request failed: ${error.message}`, { statusCode: error.response?.status });
  }
  const ticket = Array.isArray(response.data?.data) ? response.data.data[0] : response.data?.data;
  if (ticket?.status === "ok") return { ticketId: ticket.id || null };
  const reason = ticket?.details?.error || ticket?.message || "Expo push was not accepted";
  throw new AppPushError(String(reason), { statusCode: 400, deviceGone: ticket?.details?.error === "DeviceNotRegistered" });
}
