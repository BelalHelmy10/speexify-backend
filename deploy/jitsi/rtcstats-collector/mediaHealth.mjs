// Sample the active transport only. Never retain addresses, track ids or SDP
// in reports. Each route switch starts fresh counter baselines.
//
// The upload estimate cannot grow far beyond what is being sent, so a small
// picture keeps it low even on a perfect connection. It must never decide
// when quality comes back: every step up is a trial instead, and one that
// fails doubles the wait before the next.
export function createMediaSampler() {
  let previous = new Map();
  let lastConnection;
  let bad = 0, good = 0, critical = 0, paused = 0, level = 0;
  let wait = 5, trial = 0, baseRtt = Infinity;
  const move = (next) => {
    if (next < level) trial = 15;
    else {
      if (trial) wait = Math.min(wait * 2, 40);
      trial = 0;
    }
    // Stepping down must not delay a pause that is already due.
    if (next < level || next === 3) critical = 0;
    level = next;
    bad = good = paused = 0;
  };
  return (connection, stats) => {
    if (connection !== lastConnection) {
      previous.clear();
      lastConnection = connection;
      bad = good = critical = paused = level = trial = 0;
      wait = 5;
      baseRtt = Infinity;
    }
    const next = new Map();
    let pair, selected, audio = false, video = false, squeezed = false, freezeMs = 0;
    let lost = 0, received = 0, concealed = 0, samples = 0, delay = 0, emitted = 0;
    stats.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) selected = stats.get(s.selectedCandidatePairId);
      if (s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) pair = s;
      // Our own picture is being held back by the connection. Without this a
      // low estimate only means that little is being sent (camera off).
      if (s.type === 'outbound-rtp' && s.qualityLimitationReason === 'bandwidth') squeezed = true;
      if (s.type !== 'inbound-rtp') return;
      const before = previous.get(s.id);
      next.set(s.id, s);
      const delta = (key) => Math.max(0, (s[key] - before?.[key]) || 0);
      const voice = (s.kind || s.mediaType) === 'audio';
      if (voice) {
        audio ||= (s.totalSamplesReceived ?? s.packetsReceived) > 0;
        samples += delta('totalSamplesReceived');
        concealed += Math.max(0, delta('concealedSamples') - delta('silentConcealedSamples'));
        delay += delta('jitterBufferDelay');
        emitted += delta('jitterBufferEmittedCount');
      } else {
        video ||= s.framesDecoded > 0;
        freezeMs += Math.round(delta('totalFreezesDuration') * 1000);
      }
      lost += delta('packetsLost');
      received += delta('packetsReceived');
    });
    previous = next;
    const transport = selected || pair;
    const rtt = transport?.currentRoundTripTime;
    const upload = transport?.availableOutgoingBitrate;
    const loss = lost + received >= 25 ? lost / (lost + received) : 0;
    const conceal = samples ? concealed / samples : 0;
    const jitter = emitted ? delay / emitted : 0;
    // Distance alone is not congestion, so delay is judged by its increase.
    if (rtt >= 0) baseRtt = Math.min(baseRtt, rtt);
    const queued = rtt >= 0 ? rtt - baseRtt : 0;
    const estimate = squeezed && upload > 0 ? upload : Infinity;
    // Only pause when audio or packets are still flowing. Never carry a
    // suspension across a route change or a complete outage.
    const severe = received > 0 && (conceal > .09 || loss > .15 || estimate < 140000);
    // The estimate needs a while to climb after a step up.
    const congested = severe || queued > .3 || loss > .045 || conceal > .03 ||
      jitter > .2 || freezeMs > 500 || (estimate < 480000 && level < 2 && trial < 8);
    const healthy = !congested && (received > 0 || rtt >= 0) && queued < .15;
    critical = severe ? critical + 1 : 0;
    bad = congested ? bad + 1 : 0;
    good = healthy ? good + 1 : 0;
    // At 2s a sample: back up after 10 healthy seconds a step, 80 at most.
    if (trial && !--trial) wait = 5;
    if (level === 3) {
      if (!received || ++paused > Math.min(wait, 29)) move(2);
    } else if (critical >= 4) move(3);
    else if (bad >= 3 && level < 2) move(level + 1);
    else if (good >= wait && level) move(level - 1);
    return {
      height: [720, 360, 180, 0][level], audio, video, freezeMs,
      ...(Number.isFinite(rtt) && { rttMs: Math.round(rtt * 1000) }),
      ...(upload > 0 && { uploadKbps: Math.round(upload / 1000) }),
      ...(emitted && { jitterBufferMs: Math.round(jitter * 1000) }),
      ...(samples && { concealPermille: Math.round(conceal * 1000) }),
      ...(received + lost && { lossPermille: Math.round(loss * 1000) }),
    };
  };
}
