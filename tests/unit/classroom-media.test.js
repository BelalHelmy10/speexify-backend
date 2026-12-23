import { test } from "node:test";
import assert from "node:assert/strict";
import { mediaDetails } from "../../src/observability/classroomMedia.js";
import { summarizeClassroomEvents } from "../../src/observability/classroomFieldReport.js";
import { sampleFromStats, summarizeSamples } from "../../deploy/jitsi/rtcstats-collector/stats.mjs";
import { createMediaSampler } from "../../deploy/jitsi/rtcstats-collector/mediaHealth.mjs";
import { buildConfig } from "../../deploy/jitsi/rtcstats-collector/build-config.mjs";
import { runInNewContext } from "node:vm";

// A connection whose upload estimate, as in browsers, stays near what is sent.
function simulate(measure) {
  let packets = 0, estimate = 2000000, height = 720;
  return (capacity, { camera = true, rtt = .12, flow = true, pc = 1 } = {}) => {
    const need = camera ? { 720: 1500000, 360: 500000, 180: 200000, 0: 40000 }[height] : 40000;
    estimate = Math.min(capacity, Math.max(estimate, Math.min(estimate * 1.3, need * 1.5)));
    ({ height } = measure(pc, new Map([
      ["audio", { id: "audio", type: "inbound-rtp", kind: "audio", packetsReceived: packets += flow ? 90 : 0 }],
      ["video", { id: "video", type: "outbound-rtp", kind: "video", qualityLimitationReason: camera && height && estimate < need ? "bandwidth" : "none" }],
      ["pair", { type: "candidate-pair", selected: true, currentRoundTripTime: rtt, availableOutgoingBitrate: estimate }],
    ])));
    return height;
  };
}
const times = (n, run) => Array.from({ length: n }, run);

test("quality drops within seconds and is fully back soon after a short dip", () => {
  const step = simulate(createMediaSampler());
  assert.ok(times(10, () => step(3000000)).every(h => h === 720));
  assert.equal(times(4, () => step(90000)).at(-1), 0);
  times(8, () => step(90000));
  // The estimate restarts at 90 kbps, so it is still low when quality returns.
  const back = times(25, () => step(3000000));
  assert.equal(back.at(-1), 720);
  assert.ok(back.indexOf(720) <= 20, String(back));
});

test("a connection that stays weak keeps video small or paused, with rarer trials", () => {
  const weak = simulate(createMediaSampler());
  const paused = times(200, () => weak(100000)).slice(20);
  assert.ok(paused.filter(h => h === 0).length > 120, String(paused));
  assert.ok(paused.every(h => h <= 180));
  const modest = simulate(createMediaSampler());
  const small = times(200, () => modest(300000)).slice(60);
  assert.ok(small.filter(h => h === 180).length > 95, String(small));
  assert.ok(small.every(h => h && h < 720));
});

test("a camera that is off and a distant connection are not congestion", () => {
  const off = simulate(createMediaSampler());
  assert.ok(times(60, () => off(100000, { camera: false })).every(h => h === 720));
  const far = simulate(createMediaSampler());
  assert.ok(times(60, () => far(3000000, { rtt: .5 })).every(h => h === 720));
  assert.equal(times(3, () => far(3000000, { rtt: .9 })).at(-1), 360);
  assert.equal(times(5, () => far(3000000, { rtt: .5 })).at(-1), 720);
});

test("a pause never outlives a complete outage or a route change", () => {
  const step = simulate(createMediaSampler());
  times(5, () => step(90000));
  assert.equal(step(90000), 0);
  assert.equal(step(90000, { flow: false }), 180);
  times(4, () => step(90000));
  assert.equal(step(90000, { pc: 2 }), 720);
});

test("deployed config accepts only our actual parent and sends numeric call data", async () => {
  const sent = [], limits = [], listeners = {};
  const pc = { getStats: async () => new Map([["video", { type: "inbound-rtp", kind: "video", framesDecoded: 1, address: "sensitive" }]]) };
  const room = { getActivePeerConnection: () => pc, getParticipants: () => [{}], isP2PActive: () => false,
    setSenderVideoConstraint: h => limits.push(h) };
  const parent = { postMessage: (data, origin) => sent.push({ data, origin }) };
  const window = { parent, APP: { conference: { _room: room } }, addEventListener: (name, fn) => { listeners[name] = fn; } };
  runInNewContext(await buildConfig(), { window, config: {}, setInterval: () => 1 });
  const event = { origin: "https://speexify.com", source: parent, data: { type: "speexify-quality", slow: true } };
  listeners.message({ ...event, origin: "https://untrusted.invalid" });
  listeners.message({ ...event, source: {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 0);
  listeners.message(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(limits, [360]);
  assert.equal(sent[0].origin, event.origin);
  assert.equal(sent[0].data.video, true);
  assert.equal(sent[0].data.route, "bridge");
  assert.ok(!JSON.stringify(sent).includes("sensitive"));
});

test("collector omits stale layers, handles resets, and measures jitter and freezes as deltas", () => {
  const fixture = n => ({
    h: { id: "h", kind: "video", type: "inbound-rtp", frameHeight: 720, framesDecoded: 500 },
    v: { id: "v", kind: "video", type: "inbound-rtp", frameHeight: 180, framesDecoded: n * 10, freezeCount: n, totalFreezesDuration: n * .3 },
    a: { id: "a", kind: "audio", type: "inbound-rtp", jitterBufferDelay: n * 2, jitterBufferEmittedCount: n * 100, bytesReceived: n * 20 },
  });
  const a = sampleFromStats(fixture(1)), b = sampleFromStats(fixture(2), a.counters);
  assert.equal(b.sample.recvHeight, 180);
  assert.equal(b.sample.jitterBufferMs, 20);
  assert.equal(b.traffic, 20);
  assert.equal(b.sample.freezeMs, 300);
  assert.equal(summarizeSamples([a.sample,b.sample]).freezes, 1);
  const reset = sampleFromStats(fixture(0), b.counters);
  assert.equal(reset.sample.jitterBufferMs, null);
  assert.equal(reset.sample.freezeMs, null);
});

test("only allowlisted bounded values, separate group and direct reports", () => {
  assert.deepEqual(mediaDetails({ rttMs: -5, height: Infinity, address: "secret", route: "xyz", lossPermille: 9999 }),
    { rttMs: 0, lossPermille: 1000 });
  const rows = ["p2p", "bridge", "bridge"].map((route,i) => ({ sessionId: 1, userId: 2, at: i, event: "media_sample",
    details: { participants: i === 2 ? 3 : 1, rttMs: 100 * i, route } }));
  rows.push({ sessionId: 1, userId: 2, at: 4, event: "first_audio", details: { elapsedMs: 1234 } });
  const report = summarizeClassroomEvents(rows);
  assert.equal(report.times.first_audio.medianMs, 1234);
  assert.deepEqual(report.media.map(row => row.rttMsP95), [0, 100, 200]);
});
