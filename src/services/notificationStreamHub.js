import { onRealtimeEvent, publishRealtimeEvent, startRealtimeBus } from "./realtimeBus.js";
// src/services/notificationStreamHub.js
// One Server-Sent Events stream per signed-in browser tab (/api/notifications/stream).
// It carries bell notifications ("notification" events) and trainer–learner
// messages ("chat" events); other servers are reached through the realtime bus.
/** @type {Map<number, Set<import('http').ServerResponse>>} */
const subscribersByUser = new Map();

function getSet(userId) {
  let set = subscribersByUser.get(userId);
  if (!set) {
    set = new Set();
    subscribersByUser.set(userId, set);
  }
  return set;
}

export function subscribeNotificationStream(userId, res) {
  void startRealtimeBus().catch(() => {});
  const set = getSet(userId);
  set.add(res);

  res.on("close", () => {
    set.delete(res);
    if (set.size === 0) subscribersByUser.delete(userId);
  });
}

export function publishNotificationEvent(userId, payload) {
  deliverUserEvent(userId, "notification", payload);
  publishRealtimeEvent("notification", {userId, payload});
}

/** A named event other than a bell notification, e.g. "chat". */
export function publishUserEvent(userId, event, payload) {
  if (!/^[a-z_]+$/.test(event)) throw new Error(`publishUserEvent: invalid event name ${event}`);
  deliverUserEvent(userId, event, payload);
  publishRealtimeEvent("user-event", {userId, event, payload});
}

function deliverUserEvent(userId, event, payload) {
  const set = subscribersByUser.get(userId);
  if (!set?.size) return;

  const data = JSON.stringify(payload);
  for (const res of set) {
    try {
      res.write(`event: ${event}\ndata: ${data}\n\n`);
    } catch {
      set.delete(res);
    }
  }
}

onRealtimeEvent("notification", ({userId, payload}) => deliverUserEvent(userId, "notification", payload));
onRealtimeEvent("user-event", ({userId, event, payload}) => {
  if (/^[a-z_]+$/.test(String(event))) deliverUserEvent(userId, event, payload);
});
