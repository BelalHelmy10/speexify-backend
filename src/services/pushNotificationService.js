import { sendNotification } from "web-push";

export const pushTransport = { sendNotification };

export function pushConfiguration() {
  const publicKey = process.env.VAPID_PUBLIC_KEY || "";
  const privateKey = process.env.VAPID_PRIVATE_KEY || "";
  const subject = process.env.VAPID_SUBJECT || "mailto:support@speexify.com";
  return { enabled: Boolean(publicKey && privateKey), publicKey, privateKey, subject };
}

export async function sendDeviceNotification(subscription, payload, { ttl = 120, topic } = {}) {
  const config = pushConfiguration();
  if (!config.enabled) throw new Error("Device notifications are not configured");
  return pushTransport.sendNotification({
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.p256dh, auth: subscription.auth },
  }, JSON.stringify(payload), {
    vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
    TTL: Math.max(0, Math.min(120, ttl)), urgency: "high", timeout: 15_000,
    ...(topic ? { topic } : {}),
  });
}
