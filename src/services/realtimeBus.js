import { createClient } from 'redis';
import { randomUUID } from 'node:crypto';
import { logger } from '../lib/logger.js';

const origin = randomUUID();
const handlers = new Map();
let publisher;
let subscriber;
let initializing;
const channel = 'speexify:realtime:v1';

function redisSocketOptions() {
  return {
    reconnectStrategy: (retries) => Math.min(1_000 * Math.max(1, retries), 5_000),
  };
}

export function onRealtimeEvent(topic, handler) {
  handlers.set(topic, handler);
}
export function startRealtimeBus() {
  if (initializing) return initializing;
  if (!process.env.REDIS_URL || process.env.NODE_ENV === 'test') return Promise.resolve();
  // Redis clients reconnect themselves after a transient outage. Do not create
  // a second publisher/subscriber pair while that recovery is in progress.
  if (publisher || subscriber) return Promise.resolve();
  let nextPublisher;
  let nextSubscriber;
  initializing = (async () => {
    nextPublisher = createClient({ url: process.env.REDIS_URL, socket: redisSocketOptions() });
    nextSubscriber = nextPublisher.duplicate();
    for (const client of [nextPublisher, nextSubscriber]) {
      client.on('error', err => logger.error({ err }, 'Realtime Redis error'));
    }
    await Promise.all([nextPublisher.connect(), nextSubscriber.connect()]);
    await nextSubscriber.subscribe(channel, raw => {
      try {
        const event = JSON.parse(raw);
        if (event.origin !== origin) handlers.get(event.topic)?.(event.payload);
      } catch (err) { logger.error({err}, 'Invalid realtime event'); }
    });
    publisher = nextPublisher;
    subscriber = nextSubscriber;
  })().catch(async (err) => {
    for (const client of [nextPublisher, nextSubscriber, publisher, subscriber]) {
      if (client?.isOpen) await client.quit().catch(() => {});
    }
    publisher = undefined;
    subscriber = undefined;
    throw err;
  }).finally(() => {
    initializing = undefined;
  });
  return initializing;
}
// When this server is the only subscriber, every publish only comes back to
// us and is dropped (same origin), yet each costs a Redis command; classroom
// signalling made that ~10% of all Redis usage. PUBLISH returns how many
// subscribers got the message, so after a publish that reached nobody else we
// skip publishing for a while and then probe again. A newly started second
// server is therefore reached within SOLO_RECHECK_MS.
export const SOLO_RECHECK_MS = 30_000;
let soloUntil = 0;

export function shouldPublishRealtime(now = Date.now()) {
  return now >= soloUntil;
}

export function recordPublishReceivers(receivers, now = Date.now()) {
  const count = Number(receivers);
  // Exactly 1 means only our own subscriber heard it. 0 or anything odd means
  // we cannot tell (our subscriber may be reconnecting), so keep publishing.
  soloUntil = count === 1 ? now + SOLO_RECHECK_MS : 0;
}

export function publishRealtimeEvent(topic, payload) {
  // Local delivery remains immediate; persisted notifications remain the recovery source.
  if (!shouldPublishRealtime()) return;
  void startRealtimeBus()
    .then(async () => {
      if (!publisher?.isReady) return;
      const receivers = await publisher.publish(channel, JSON.stringify({origin, topic, payload}));
      recordPublishReceivers(receivers);
    })
    .catch(err => logger.error({err, topic}, 'Realtime publish failed'));
}
