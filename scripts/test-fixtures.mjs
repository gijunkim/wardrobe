import { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';

export const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-synthetic-'));
after(() => rm(root, { recursive: true, force: true }));
process.env.WARDROBE_DATA_DIR = root;
process.env.CODEX_HOME = root;
process.env.WARDROBE_CODEX_BIN = path.join(root, 'no-live-cli');

const { createCatalogStore } = await import('./store.mjs');
const { default: wardrobeApi } = await import('./wardrobe-api.mjs');

export const png = (background, width = 560, height = 600) =>
  sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

export async function cutout(color = 'blue') {
  return sharp(await png(color, 400, 400)).extend({
    top: 80, bottom: 80, left: 80, right: 80, background: '#00000000',
  }).png().toBuffer();
}

export async function eventually(read, check) {
  for (let i = 0; i < 300; i++) {
    const state = await read();
    if (check(state)) return state;
    await delay(10);
  }
  assert.fail('Timed out waiting for test state');
}

export async function isolatedStore() {
  const dir = await mkdtemp(path.join(root, 'store-'));
  const key = randomBytes(32);
  return createCatalogStore(dir, () => key);
}

export async function apiFixture(options = {}) {
  const store = await isolatedStore();
  let handle;
  const plugin = wardrobeApi(undefined, store, options.startWorker ?? (() => {}), { runner: () => assert.fail('Unexpected generation'), ...options });
  await plugin.configureServer({ middlewares: { use(fn) { handle = fn; } } });
  async function request(method, url, data = {}, headers = {}, expected = 200) {
    const upload = Buffer.isBuffer(data);
    const body = upload ? [data.subarray(0, 8), data.subarray(8)] : [JSON.stringify(data)];
    const req = Object.assign(Readable.from(body), { method, url, headers: {
      host: 'localhost:5187', origin: 'http://localhost:5187',
      'content-type': upload ? 'image/png' : 'application/json', ...headers,
    } });
    const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(body) { this.body = body; } };
    await handle(req, res, () => assert.fail('Route not found'));
    assert.equal(res.status, expected, method + ' ' + url + ' returned ' + String(res.body).slice(0, 100));
    return expected === 200 && !Buffer.isBuffer(res.body) ? JSON.parse(res.body) : res.body;
  }
  return { store, request };
}
