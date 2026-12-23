// node build-config.mjs > /tmp/speexify-custom-config.js
// Install the combined file as web/custom-config.js on the Jitsi host.
import { readFile } from 'node:fs/promises';
import { createMediaSampler } from './mediaHealth.mjs';
import { installMediaMonitor } from './mediaMonitor.mjs';

export async function buildConfig() {
  const base = await readFile(new URL('./custom-config.js', import.meta.url), 'utf8');
  return base + '\n;(' + installMediaMonitor.toString() + ')(' + createMediaSampler.toString() + ');\n';
}
if (import.meta.main) process.stdout.write(await buildConfig());
