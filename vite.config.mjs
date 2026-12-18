import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(async ({ command, mode }) => {
  const plugins = [react()];
  if (command === 'build') return { plugins };
  if (mode === 'demo') {
    const local = { host: '127.0.0.1', port: 5198, strictPort: true, cors: false };
    return { plugins, server: local, preview: local };
  }

  const { dataRoot } = await import('./scripts/config.mjs');
  const { wardrobeApi } = await import('./scripts/wardrobe-api.mjs');
  let remoteOrigin;
  if (process.env.WARDROBE_REMOTE_ACCESS === '1') {
    remoteOrigin = JSON.parse(readFileSync(path.join(dataRoot, 'remote-access.json'), 'utf8')).origin;
    if (typeof remoteOrigin !== 'string' || !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(remoteOrigin)) {
      throw new Error('Invalid private origin');
    }
  }
  const allowedHosts = remoteOrigin ? [new URL(remoteOrigin).hostname] : [];
  const local = { host: '127.0.0.1', allowedHosts, port: 5187, strictPort: true, cors: false };
  return { plugins: [...plugins, wardrobeApi(remoteOrigin)], server: local, preview: local };
});
