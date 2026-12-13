// src/lib/throttledSessionTouch.js
//
// express-session calls store.touch() on every request whose session did not
// change. With connect-redis that is an EXPIRE per request, on top of the GET
// that loads the session: about half of all Redis commands Speexify sends.
// Sessions live for 30 days, so refreshing their expiry once an hour is plenty.
// This wrapper skips touches for a session that was saved or touched within
// the interval. Each server instance remembers its own touches; a skipped touch
// only means the Redis TTL is at most `intervalMs` shorter than it would be.

export const DEFAULT_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_TRACKED_SESSIONS = 50_000;

export function withThrottledTouch(
  store,
  {
    intervalMs = DEFAULT_TOUCH_INTERVAL_MS,
    maxTrackedSessions = DEFAULT_MAX_TRACKED_SESSIONS,
    now = () => Date.now(),
  } = {}
) {
  if (!store || typeof store.touch !== "function") return store;

  const lastWrite = new Map();
  const originalTouch = store.touch.bind(store);
  const originalSet = typeof store.set === "function" ? store.set.bind(store) : null;
  const originalDestroy =
    typeof store.destroy === "function" ? store.destroy.bind(store) : null;

  function remember(sid) {
    // Re-insert so the Map's insertion order tracks recency.
    lastWrite.delete(sid);
    lastWrite.set(sid, now());
    while (lastWrite.size > maxTrackedSessions) {
      lastWrite.delete(lastWrite.keys().next().value);
    }
  }

  store.touch = function throttledTouch(sid, sess, cb) {
    const last = lastWrite.get(sid);
    if (last !== undefined && now() - last < intervalMs) {
      if (typeof cb === "function") cb(null);
      return undefined;
    }
    return originalTouch(sid, sess, (err, ...rest) => {
      if (!err) remember(sid);
      if (typeof cb === "function") cb(err, ...rest);
    });
  };

  if (originalSet) {
    // A save writes the session with a fresh TTL, so it counts as a touch.
    store.set = function trackedSet(sid, sess, cb) {
      return originalSet(sid, sess, (err, ...rest) => {
        if (!err) remember(sid);
        if (typeof cb === "function") cb(err, ...rest);
      });
    };
  }

  if (originalDestroy) {
    store.destroy = function trackedDestroy(sid, cb) {
      lastWrite.delete(sid);
      return originalDestroy(sid, cb);
    };
  }

  return store;
}
