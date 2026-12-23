// Run with the backend's own environment. Checks the actual ICE list
// generated for a synthetic viewer without printing credentials or hosts.
import { buildIceServers } from "../src/services/iceServers.js";

const urls = buildIceServers("diagnostic")
  .filter(server => server.username && server.credential)
  .flatMap(server => server.urls);
const relay = urls.filter(url => /^turns?:/i.test(url));
const tls443 = relay.some(url => /^turns:[^/?]+:443(?:\?transport=tcp)?$/i.test(url));
console.log(JSON.stringify({ authenticatedRelay: relay.length > 0, tls443 }));
if (!relay.length || (process.argv.includes("--require-443") && !tls443)) process.exitCode = 1;
