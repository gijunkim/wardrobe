import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { apiFixture, isolatedStore, png, root } from './test-fixtures.mjs';
import { filterPieces } from '../src/search.mjs';
import { keychainIdentity } from './config.mjs';
import { createCatalogStore, createKeyProvider, seal, unseal } from './store.mjs';
import { recoverMissingCatalog } from './recovery.mjs';
import { addSource, addItem, replaceItemImage, validateItem } from './catalog.mjs';
import { queueTryOn } from './fitting-domain.mjs';
import { buildPrompt } from './fitting-prompt.mjs';
import { requestOrigin } from './access-policy.mjs';
import { wardrobeApi } from './wardrobe-api.mjs';
import { sessionVault } from './session-vault.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const piece = { name: 'Jacket', part: 'wholebody_up' };

test('missing primary blocks reads, mutation, service cleanup and new keys for every recovery artifact', async () => {
  for (const name of ['catalog.previous.enc', 'catalog.before-v2.enc', 'a'.repeat(64) + '.enc', 'deletion-backups']) {
    const store = await isolatedStore();
    assert.equal((await store.readCatalog()).revision, 0);
    const artifact = path.join(store.root, name);
    if (name === 'deletion-backups') await mkdir(artifact);
    else await writeFile(artifact, 'untouched');
    const missing = { code: 'RECOVERY_REQUIRED' };
    await assert.rejects(store.readCatalog(), missing);
    await assert.rejects(store.mutateCatalog(assert.fail), missing);
    await assert.rejects(wardrobeApi(undefined, store, assert.fail).configureServer({}), missing);
    const key = createKeyProvider(store.root, (_, args) => {
      assert.equal(args[0], 'find-generic-password');
      throw Object.assign(new Error(), { status: 44 });
    }, {});
    assert.throws(key, /unavailable/);
    assert.deepEqual(await readdir(store.root), [name]);
  }
});

test('recovery verifies thumbnail and previous catalog, leaves surviving ciphertext intact, never replaces a primary', async () => {
  const store = await isolatedStore();
  const bytes = await png('green');
  const id = hash(bytes);
  const thumb = path.join(store.root, id + '.enc');
  const primary = path.join(store.root, 'catalog.enc');
  const backup = path.join(store.root, 'catalog.previous.enc');
  await store.mutateCatalog(async (c, save) => {
    await save(id + '.enc', bytes);
    c.sources.push({ id, thumbnail: '/api/assets/' + id + '.png' });
  });
  await store.mutateCatalog(() => {});
  const saved = await readFile(backup);
  const media = await readFile(thumb);
  await rm(primary);
  await writeFile(thumb, 'broken');
  await assert.rejects(recoverMissingCatalog(store));
  await assert.rejects(readFile(primary), { code: 'ENOENT' });
  assert.deepEqual(await readFile(backup), saved);
  await writeFile(thumb, media);
  await assert.rejects(recoverMissingCatalog(createCatalogStore(store.root, () => randomBytes(32))));
  assert.deepEqual(await recoverMissingCatalog(store), { restoredFromRevision: 1 });
  const restored = await readFile(primary);
  assert.equal((await store.readCatalog()).revision, 1);
  await assert.rejects(recoverMissingCatalog(store), { code: 'EEXIST' });
  assert.deepEqual(await readFile(primary), restored);
  assert.deepEqual(await readFile(backup), saved);
});

test('CLI imports authenticate first, remove metadata and refuse corrupt or misaddressed existing media', async () => {
  const dir = (await isolatedStore()).root;
  const key = randomBytes(32);
  const store = createCatalogStore(dir, () => key);
  const file = path.join(dir, 'source.jpeg');
  await writeFile(file, await sharp(await png('red')).jpeg().withMetadata({ orientation: 6 }).toBuffer());
  const source = await addSource(file, store.mutateCatalog);
  const name = source + '.enc';
  const media = path.join(dir, name);
  const meta = await sharp(await store.readEncrypted(name)).metadata();
  assert.deepEqual([meta.width, meta.height, meta.exif], [600, 560, undefined]);
  const encrypted = await readFile(media);
  const id = await addItem(file, piece, source, store.mutateCatalog);
  assert.deepEqual(await readFile(media), encrypted);
  const primary = await readFile(path.join(dir, 'catalog.enc'));
  for (const bad of [seal(Buffer.from('wrong'), key), seal(Buffer.from('foreign'), randomBytes(32))]) {
    await writeFile(media, bad);
    await assert.rejects(replaceItemImage(file, id, store.mutateCatalog));
    assert.deepEqual(await readFile(media), bad);
  }
  await writeFile(media, encrypted);
  await writeFile(file, await png('purple'));
  const before = await readdir(dir);
  const wrong = createCatalogStore(dir, () => Buffer.alloc(32)).mutateCatalog;
  await assert.rejects(addSource(file, wrong));
  await assert.rejects(addItem(file, piece, source, wrong));
  await assert.rejects(replaceItemImage(file, id, wrong));
  assert.deepEqual(await readdir(dir), before);
  assert.deepEqual(await readFile(media), encrypted);
  assert.deepEqual(await readFile(path.join(dir, 'catalog.enc')), primary);
  await writeFile(file, Buffer.from([255, 216, 255]));
  await assert.rejects(addSource(file, store.mutateCatalog), { code: 'INVALID_IMAGE' });
});

test('identifier validation precedes lookup, cache is scoped to service and account, both format markers read', () => {
  assert.deepEqual(keychainIdentity({}), { service: 'dev.wardrobe.local', account: 'default' });
  const env = {};
  let calls = 0;
  const get = createKeyProvider(root, () => Buffer.alloc(32, ++calls).toString('hex'), env);
  for (const field of ['WARDROBE_KEYCHAIN_SERVICE', 'WARDROBE_KEYCHAIN_ACCOUNT']) {
    for (const value of ['', 'a b', 'a\n', 'a\rb', '-a', 'x;rm', '$x', 'a"b', "a'b", 'a|b', 'a/b', 'a\\b', 'a&b', 'x'.repeat(129)]) {
      env[field] = value;
      assert.throws(get, /identifier/);
    }
    delete env[field];
  }
  assert.equal(calls, 0);
  const key = get();
  assert.deepEqual(get(), key);
  env.WARDROBE_KEYCHAIN_ACCOUNT = 'another';
  assert.notDeepEqual(get(), key);
  env.WARDROBE_KEYCHAIN_SERVICE = 'other.service';
  assert.equal(get()[0], 3);
  const bytes = seal(Buffer.from('sample'), key);
  assert.equal(bytes.subarray(0, 5).toString(), 'WDRB1');
  bytes.set([73, 82, 73, 83, 49]);
  assert.equal(unseal(bytes, key).toString(), 'sample');
});

test('catalog locks record ownership, reject live owners and reclaim a confirmed dead process', async () => {
  const store = await isolatedStore();
  const lock = path.join(store.root, 'catalog.lock');
  const file = path.join(lock, 'owner.json');
  await store.mutateCatalog(async () => {
    const owner = JSON.parse(await readFile(file));
    assert.equal(owner.pid, process.pid);
    assert.ok(owner.timestamp > 0);
    await assert.rejects(store.mutateCatalog(assert.fail), { code: 'CATALOG_BUSY' });
  });
  await mkdir(lock);
  await assert.rejects(store.mutateCatalog(assert.fail), { code: 'CATALOG_BUSY' });
  await writeFile(file, JSON.stringify({ token: 'expired', timestamp: 1, pid: 2147483647 }));
  await store.mutateCatalog(() => {});
  assert.equal((await store.readCatalog()).revision, 2);
});

test('only one service can clean the directory and start work, GET stays passive, loopback enforced', async () => {
  let starts = 0;
  const { request, store } = await apiFixture({ startWorker: () => starts++ });
  const marker = path.join(store.root, 'work', 'ephemeral', 'active');
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, 'live');
  await assert.rejects(wardrobeApi(undefined, store, () => starts++).configurePreviewServer({}), /Another/);
  assert.equal(await readFile(marker, 'utf8'), 'live');
  await request('GET', '/api/catalog');
  await request('GET', '/api/catalog');
  assert.equal(starts, 1);
  await request('GET', '/api/catalog', {}, { 'x-forwarded-for': '192.0.2.1' }, 403);
  assert.equal(requestOrigin({ host: 'localhost:5187' }, undefined, '192.0.2.1'), null);
  const bytes = await png('navy');
  const image = '/api/assets/' + hash(bytes) + '.png';
  await store.mutateCatalog(async (c, save) => {
    await save(hash(bytes) + '.enc', bytes);
    c.sources.push({ id: 'one', thumbnail: image });
  });
  assert.deepEqual(await request('GET', image), bytes);
});

test('session capabilities only work in headers and model labels stay out of URLs', async () => {
  const { request } = await apiFixture({ runner: async () => ({ data: piece }) });
  const bytes = await png('orange');
  const { sessionToken } = await request('POST', '/api/temporary/session');
  const headers = { 'x-session-token': sessionToken };
  await request('GET', '/api/temporary/state?sessionToken=' + sessionToken, {}, {}, 404);
  await request('DELETE', '/api/temporary/session', { sessionToken }, {}, 404);
  const temp = await request('POST', '/api/temporary/images', bytes, headers);
  const { id } = await request('POST', '/api/extractions');
  const extraction = { 'x-session-token': id };
  const { photos } = await request('POST', '/api/extractions/current/photos', bytes, extraction);
  for (const [image, token] of [[temp.image, sessionToken], [photos[0].image, id]]) {
    assert.ok(!image.includes(token));
    await request('GET', image, {}, {}, 404);
    await request('GET', image + '?sessionToken=' + token, {}, {}, 404);
    await request('GET', image, {}, { 'x-session-token': token === id ? sessionToken : id }, 404);
    assert.ok(Buffer.isBuffer(await request('GET', image, {}, { 'x-session-token': token })));
  }
  const { photo } = await request('POST', '/api/models?label=ignored', bytes, { 'x-model-label': encodeURIComponent('Front 100%') });
  assert.equal(photo.label, 'Front 100%');
});

test('both temporary namespaces share a bounded session budget and release capacity', async () => {
  const { root } = await isolatedStore();
  const a = sessionVault(root, 'ephemeral'), b = sessionVault(root, 'extractions');
  const sessions = await Promise.all(Array.from({ length: 16 }, () => a.create({})));
  await assert.rejects(b.create({}), { status: 429 });
  await a.discard(sessions.pop().id);
  const other = await b.create({});
  await b.discard(other.id);
  await Promise.all(sessions.map(session => a.discard(session.id)));
});

test('malformed swatches stay unsearchable, ordinary Studio requires ownership and prompts omit local paths', () => {
  for (const value of [['#112233'], 42, false, { toString: null }]) {
    assert.throws(() => validateItem({ ...piece, color: value }));
    assert.throws(() => validateItem({ ...piece, secondaryColor: value }));
    assert.deepEqual(filterPieces([{ ...piece, color: value }], 'all', 'navy'), []);
  }
  const item = { ...piece, id: 'piece', generated: true, image: 'coat' };
  const c = { schemaVersion: 2, revision: 1, model: { image: 'front' }, items: [item], tryOns: [] };
  for (const ownership of [undefined, 'unconfirmed', 'no-longer-owned']) {
    item.ownership = ownership;
    assert.throws(() => queueTryOn(c, { itemIds: ['piece'], revision: 1 }));
  }
  item.ownership = 'owned';
  const job = queueTryOn(c, { itemIds: ['piece'], revision: 1 });
  const prompt = buildPrompt(job, [path.join(root, 'model.jpg'), path.join(root, 'coat.png')]);
  assert.ok(!prompt.includes(root));
});

test('upload slots apply before fetching online sources and are released after failures', async () => {
  const gate = Promise.withResolvers();
  let started = 0;
  const { request } = await apiFixture({ fetcher: async () => {
    started++;
    await gate.promise;
    throw new Error('Synthetic upload failure');
  } });
  const { sessionToken } = await request('POST', '/api/temporary/session');
  const upload = status => request('POST', '/api/temporary/links', {}, { 'x-session-token': sessionToken }, status);
  const pending = Array.from({ length: 4 }, () => upload(409));
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(started, 4);
    await upload(429);
    assert.equal(started, 4);
  } finally {
    gate.resolve();
    await Promise.all(pending);
  }
  await upload(409);
  assert.equal(started, 5);
});
