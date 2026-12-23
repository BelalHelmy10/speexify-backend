// Runs inside the Jitsi frame, bundled by build-config.mjs. The parent
// cannot request arbitrary commands, track data, SDP or candidate details.
export function installMediaMonitor(createSampler) {
  if (window.parent === window) return;
  const origins = new Set(['https://speexify.com', 'https://www.speexify.com']);
  const sample = createSampler();
  let target, busy = false, slow = false, timer, previous, lastHeight;
  async function poll() {
    if (busy || !target) return;
    busy = true;
    try {
      const app = window.APP;
      const room = app?.store?.getState?.()['features/base/conference']?.conference || app?.conference?._room;
      const pc = room?.getActivePeerConnection?.();
      if (!pc || !room.getParticipants?.().length) return;
      const stats = await pc.getStats();
      if (pc !== room.getActivePeerConnection() || !target) return;
      const data = sample(pc, stats);
      const height = Math.min(slow ? 360 : 720, data.height);
      const route = room.isP2PActive() ? 'p2p' : 'bridge';
      window.parent.postMessage({
        type: 'speexify-media', ...data, route, participants: room.getParticipants().length,
        audioMuted: room.getLocalAudioTrack?.()?.isMuted?.() ?? true,
        videoMuted: room.getLocalVideoTrack?.()?.isMuted?.() ?? true,
      }, target);
      if (height !== lastHeight || previous !== pc) {
        // Cap encodings only. Never issue a camera unmute on recovery.
        if (height < 720 || lastHeight < 720) await room.setSenderVideoConstraint(height);
        previous = pc;
        lastHeight = height;
      }
    } catch { /* Unsupported host versions keep Jitsi's built-in adaptation. */ }
    finally { busy = false; }
  }
  window.addEventListener('message', event => {
    if (event.source !== window.parent || !origins.has(event.origin)) return;
    if (event.data?.type !== 'speexify-quality' || typeof event.data.slow !== 'boolean') return;
    target = event.origin;
    slow = event.data.slow;
    if (!timer) timer = setInterval(poll, 2000);
    void poll();
  });
  window.addEventListener('pagehide', () => { clearInterval(timer); target = null; timer = null; });
}
