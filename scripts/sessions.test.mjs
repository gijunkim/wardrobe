import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { apiFixture, cutout, eventually, isolatedStore, png } from './test-fixtures.mjs';

const { createTemporaryStore } = await import('./temporary-store.mjs');
const { createExtractionService } = await import('./extraction-service.mjs');
const { importAssetBytes } = await import('./catalog.mjs');
const { validateCatalog } = await import('./store.mjs');
const { verifyCatalogAssets } = await import('./recovery.mjs');
const { createModelService } = await import('./fitting-service.mjs');
const shirt = { name: 'Tee', color: '#111111', part: 'upperbody', tags: ['cotton'], secondaryColor: null, occlusion: 'none' };
const shoe = { ...shirt, name: 'Boots', part: 'shoes' };

async function seed(store) {
  await createModelService(store).addModelPhotoBytes(await png('gray'));
  const asset = await importAssetBytes(await png('navy'), store.saveEncrypted);
  await store.mutateCatalog(c => {
    c.sources.push(asset);
    c.items.push({ ...asset, generated: true, name: 'Jeans', part: 'lowerbody', ownership: 'owned', sourceId: asset.id });
  });
  return asset.id;
}

async function persistentSnapshot(store) {
  const files = (await readdir(store.root)).filter(name => name !== 'work' && name !== 'service.lock');
  const snapshot = {};
  for (const file of files) snapshot[file] = await readFile(path.join(store.root, file));
  return snapshot;
}

async function encryptedOnly(store, namespace) {
  const dir = path.join(store.root, 'work', namespace);
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile());
  for (const entry of files) {
    assert.match(entry.name, /\.enc$/);
    const encrypted = await readFile(path.join(entry.parentPath, entry.name));
    assert.equal(encrypted.subarray(0, 5).toString(), 'WDRB1');
  }
  return files.length;
}

test('online API isolates mixed try-ons, scopes assets, wipes dismissed images and persists only explicit saves', async () => {
  const bytes = await png('red'), generated = await png('purple');
  const calls = [];
  const { request, store } = await apiFixture({
    runner: async options => {
      calls.push(options);
      return options.expectImage === false ? { data: shirt } : { bytes: generated };
    },
    fetcher: async url => ({ bytes, title: 'Shopping', sourceUrl: url }),
  });
  const jeans = await seed(store);
  const before = await persistentSnapshot(store);
  assert.ok(before['catalog.enc'] && before['catalog.previous.enc'] && !before['deletion-backups']);
  const { sessionToken } = await request('POST', '/api/temporary/session');
  const headers = { 'x-session-token': sessionToken };
  const state = () => request('GET', '/api/temporary/state', {}, headers);
  await request('GET', '/api/temporary/state', {}, {}, 404);
  await request('POST', '/api/temporary/images', bytes, {}, 404);
  const piece = await request('POST', '/api/temporary/images', bytes, headers);
  const url = '/api/temporary/pieces/' + piece.id;
  assert.equal(piece.name, 'Tee');
  assert.ok(Buffer.isBuffer(await request('GET', piece.image, {}, headers)));
  const other = await request('POST', '/api/temporary/session');
  await request('GET', piece.image, {}, { 'x-session-token': other.sessionToken }, 404);
  await request('PATCH', url, { name: 'Jacket', part: 'wholebody_up' }, headers);
  const job = await request('POST', '/api/temporary/try-ons', { itemIds: [jeans, piece.id] }, headers);
  const result = await eventually(state, s => s.tryOns[0]?.status === 'complete');
  assert.equal(result.tryOns[0].id, job.id);
  assert.equal(result.pieces[0].name, 'Jacket');
  assert.deepEqual(await request('GET', result.tryOns[0].image, {}, headers), generated);
  assert.equal(calls[1].references.length, 3);
  assert.ok(calls.every(call => call.ephemeral && !JSON.stringify(call).includes(sessionToken)));
  assert.equal(await encryptedOnly(store, 'ephemeral'), 2);
  await request('DELETE', url, {}, headers);
  assert.deepEqual((await state()).tryOns, []);
  await request('GET', result.tryOns[0].image, {}, {}, 404);
  await request('GET', piece.image, {}, {}, 404);
  assert.equal(await encryptedOnly(store, 'ephemeral'), 0);
  const linked = await request('POST', '/api/temporary/links', { url: 'https://shop.example.com' }, headers);
  assert.deepEqual(await persistentSnapshot(store), before);
  const saved = await request('POST', '/api/temporary/pieces/' + linked.id + '/save',
    { metadata: { name: 'My shirt', image: '/bad', sourceId: 'bad' } }, headers);
  assert.equal(saved.catalog.revision, 3);
  assert.equal(saved.catalog.items.length, 2);
  assert.equal(saved.item.name, 'My shirt');
  assert.equal(saved.item.ownership, 'owned');
  assert.match(saved.item.image, /^\/api\/assets\//);
  assert.equal(saved.catalog.tryOns.length, 0);
  assert.ok(!JSON.stringify(saved.catalog).includes(sessionToken));
  assert.ok(!JSON.stringify(saved.catalog).includes('shop.example.com'));
  assert.equal((await state()).pieces.length, 0);
  assert.equal(await encryptedOnly(store, 'ephemeral'), 0);
  await request('DELETE', '/api/temporary/session', {}, headers);
  await request('GET', '/api/temporary/state', {}, headers, 404);
});

test('dismiss aborts active generation, invalidates queued work and cleans plaintext immediately', async () => {
  const store = await isolatedStore();
  await seed(store);
  const before = await persistentSnapshot(store);
  let release, signal;
  const temp = createTemporaryStore({ store, runner: async options => {
    if (options.expectImage === false) throw new Error('Identification unavailable');
    signal = options.signal;
    return new Promise(resolve => { release = resolve; });
  } });
  const { sessionToken: token } = await temp.createTemporarySession();
  const piece = await temp.addTemporaryPiece(token, await png('red'), { title: 'Fallback' });
  assert.equal(piece.name, 'Fallback');
  for (let i = 0; i < 2; i++) await temp.queueTemporaryTryOn(token, { itemIds: [piece.id] });
  await eventually(() => signal, Boolean);
  await temp.dismissTemporaryPiece(token, piece.id);
  assert.ok(signal.aborted);
  assert.equal(await encryptedOnly(store, 'ephemeral'), 0);
  release({ bytes: await png('pink') });
  await temp.clearTemporarySession(token);
  assert.deepEqual(await persistentSnapshot(store), before);
});

test('session startup removes stale ciphertext, TTL destroys assets and access without a catalog', async () => {
  const store = await isolatedStore();
  const dir = path.join(store.root, 'work', 'ephemeral');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'old.enc'), 'old');
  const temp = createTemporaryStore({ store, runner: () => ({}), ttlMs: 250 });
  await temp.wipeEphemeralRoot();
  const bytes = await png('green');
  const { sessionToken: token } = await temp.createTemporarySession();
  const piece = await temp.addTemporaryPiece(token, bytes);
  assert.equal(await encryptedOnly(store, 'ephemeral'), 1);
  await eventually(() => readdir(dir), entries => !entries.length);
  await assert.rejects(temp.readTemporaryAsset(token, piece.assetId), { code: 'ITEM_NOT_FOUND' });
  assert.deepEqual(await persistentSnapshot(store), {});
});

test('extraction API identifies, checks real alpha and commits only the selected cutout and source in one revision', async () => {
  const source = await png('gray'), first = await cutout(), second = await cutout('green');
  const steps = [];
  const { store, request } = await apiFixture({ runner: async options => {
    steps.push(options);
    if (options.expectImage === false) return { data: { garments: [shirt, shoe, { ...shirt, name: 'Opaque' }] } };
    return { bytes: [first, second, source][steps.length - 2] };
  } });
  const { id } = await request('POST', '/api/extractions');
  const url = '/api/extractions/current';
  const scoped = (method, path, body, headers, status) =>
    request(method, path, body, { 'x-session-token': id, ...headers }, status);
  const uploaded = await scoped('POST', url + '/photos', source);
  assert.ok(Buffer.isBuffer(await scoped('GET', uploaded.photos[0].image)));
  await scoped('POST', url + '/run');
  const session = await eventually(() => scoped('GET', url), s => s.status === 'complete');
  assert.deepEqual(session.items.map(item => item.status), ['complete', 'complete', 'failed']);
  assert.equal(steps.length, 4);
  assert.ok(steps.every(step => step.ephemeral && !step.workDir.includes(id)));
  assert.equal(steps[0].outputSchema.additionalProperties, false);
  assert.match(steps[1].prompt, /transparent_background: true.*ONLY/);
  assert.ok(steps[1].transparent);
  const chosen = session.items[1];
  assert.deepEqual(await scoped('GET', chosen.image), second);
  assert.equal(await encryptedOnly(store, 'extractions'), 3);
  await scoped('POST', url + '/commit', { selectedItems: [chosen.id, 'unknown'] }, {}, 409);
  await scoped('POST', url + '/commit', { selectedItems: [session.items[2].id] }, {}, 409);
  assert.deepEqual(await persistentSnapshot(store), {});
  const saved = await scoped('POST', url + '/commit', { selectedItems: [{ id: chosen.id, name: 'Green boots', image: 'bad' }] });
  const catalog = validateCatalog(await store.readCatalog());
  assert.deepEqual(saved.catalog, catalog);
  assert.equal(catalog.revision, 1);
  assert.equal(catalog.sources.length, 1);
  assert.equal(catalog.items.length, 1);
  const [item] = catalog.items;
  assert.deepEqual([item.name, item.part, item.ownership, item.generated, item.archived], ['Green boots', 'shoes', 'owned', true, false]);
  assert.deepEqual(await request('GET', item.image), second);
  assert.equal(await verifyCatalogAssets(catalog, store.readEncrypted), 2);
  assert.equal((await store.readCatalog()).revision, 1);
  assert.deepEqual(await readdir(path.join(store.root, 'work', 'extractions')), []);
  await scoped('GET', url, {}, {}, 404);
  await scoped('GET', chosen.image, {}, {}, 404);
  const draft = await request('POST', '/api/extractions');
  await request('POST', url + '/photos', source, { 'x-session-token': draft.id });
  await request('DELETE', url, {}, { 'x-session-token': draft.id });
  assert.deepEqual(await readdir(path.join(store.root, 'work', 'extractions')), []);
});

test('identification fails closed for unknown parts and duplicate cutouts deduplicate on commit', async () => {
  const store = await isolatedStore();
  const bytes = await cutout();
  let garments = [{ ...shirt, part: 'illegal' }];
  const service = createExtractionService({ store, runner: async options =>
    options.expectImage === false ? { data: { garments } } : { bytes } });
  async function run() {
    const { id } = await service.createSession();
    await service.addPhoto(id, await png('gray'));
    service.startExtraction(id);
    return eventually(() => service.getSession(id), state => state.status !== 'running');
  }
  const invalid = await run();
  assert.equal(invalid.status, 'failed');
  await service.discardSession(invalid.id);
  garments = [shirt, shirt];
  const session = await run();
  const ids = session.items.map(item => item.id);
  await assert.rejects(service.commitSession(session.id, ids, async () => { throw new Error('busy'); }));
  assert.equal(service.getSession(session.id).status, 'complete');
  const saved = await service.commitSession(session.id, ids, store.mutateCatalog);
  assert.equal(saved.catalog.items.length, 1);
  assert.equal(saved.catalog.sources.length, 1);
  assert.equal(saved.catalog.revision, 1);
});

test('promotion never reactivates a different garment whose original asset id was reused', async () => {
  const store = await isolatedStore();
  const temp = createTemporaryStore({ store, runner: async () => ({ data: shirt }) });
  const { sessionToken } = await temp.createTemporarySession();
  const bytes = await png('olive');
  const piece = await temp.addTemporaryPiece(sessionToken, bytes);
  const original = await store.mutateCatalog(async (catalog, save) => {
    const original = await importAssetBytes(await temp.readTemporaryAsset(sessionToken, piece.assetId), save);
    const replaced = await importAssetBytes(await png('blue'), save);
    catalog.sources.push(replaced);
    catalog.items.push({ ...original, image: replaced.image, generated: true, archived: true, sourceId: replaced.id });
    return original;
  });
  const { catalog, item } = await temp.promoteTemporaryPiece(sessionToken, piece.id, {}, store.mutateCatalog);
  assert.equal(catalog.items.length, 2);
  assert.equal(catalog.items[0].archived, true);
  assert.notEqual(item.id, original.id);
  assert.equal(item.image, original.image);
  await temp.clearTemporarySession(sessionToken);
});

test('temporary errors are actionable without exposing generation details or saving failures', async () => {
  const store = await isolatedStore();
  await seed(store);
  const before = await persistentSnapshot(store);
  const temp = createTemporaryStore({ store, runner: async options => {
    if (options.expectImage === false) return { data: shirt };
    throw new Error('Sensitive provider output at /private/example');
  } });
  const { sessionToken: token } = await temp.createTemporarySession();
  const piece = await temp.addTemporaryPiece(token, await png('red'));
  await temp.queueTemporaryTryOn(token, { itemIds: [piece.id] });
  const state = await eventually(() => temp.getTemporaryState(token), s => s.tryOns[0].status === 'failed');
  assert.match(state.tryOns[0].error, /retry/i);
  assert.doesNotMatch(state.tryOns[0].error, /sensitive|private|provider/i);
  assert.deepEqual(await persistentSnapshot(store), before);
  await temp.clearTemporarySession(token);
});

test('promotion validates ownership overrides for both new and already imported images', async () => {
  const { request } = await apiFixture({ runner: async () => ({ data: shirt }) });
  const { sessionToken } = await request('POST', '/api/temporary/session');
  const headers = { 'x-session-token': sessionToken };
  const bytes = await png('brown');
  for (const ownership of ['unconfirmed', 'no-longer-owned', undefined]) {
    const piece = await request('POST', '/api/temporary/images', bytes, headers);
    const url = '/api/temporary/pieces/' + piece.id + '/save';
    await request('POST', url, { ownership: 'invalid' }, headers, 409);
    const saved = await request('POST', url, { metadata: { ownership } }, headers);
    assert.equal(saved.catalog.items.length, 1);
    assert.equal(saved.item.ownership, ownership ?? 'owned');
    assert.equal(saved.catalog.items[0].ownership, saved.item.ownership);
  }
  await request('DELETE', '/api/temporary/session', {}, headers);
});

test('extraction bounds distinct photos and accepts large review payloads only on commit', async () => {
  const { request } = await apiFixture();
  const { id } = await request('POST', '/api/extractions');
  const url = '/api/extractions/current';
  const scoped = (method, path, body, headers, status) =>
    request(method, path, body, { 'x-session-token': id, ...headers }, status);
  for (let i = 0; i < 6; i++) {
    const photo = await png('red', 540 + i);
    const state = await scoped('POST', url + '/photos', photo);
    assert.equal(state.photos.length, i + 1);
  }
  await scoped('POST', url + '/photos', await png('blue'), {}, 400);
  assert.equal((await scoped('GET', url)).photos.length, 6);
  const selection = { selectedItems: Array.from({ length: 120 }, () => ({ id: 'a'.repeat(36), name: 'b'.repeat(120) })) };
  await scoped('POST', url + '/commit', selection, {}, 409);
  await scoped('POST', url + '/run', selection, {}, 413);
  await scoped('POST', url + '/commit', { padding: 'x'.repeat(131072) }, {}, 413);
  await scoped('DELETE', url);
});
