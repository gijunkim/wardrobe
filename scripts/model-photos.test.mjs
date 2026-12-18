import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { apiFixture, png, isolatedStore } from './test-fixtures.mjs';

const { migrateModelPhotos } = await import('./migrations/004-model-photos.mjs');
const { validateCatalog } = await import('./store.mjs');
const { fittingAssets, queueTryOn } = await import('./fitting-domain.mjs');
const { restorePrevious, verifyCatalogAssets } = await import('./recovery.mjs');
const { readBinaryBody } = await import('./wardrobe-api.mjs');
const { createModelService } = await import('./fitting-service.mjs');

test('model migration is idempotent, deterministic and keeps Explore and fitting validation active', () => {
  const image = '/api/assets/' + '1'.repeat(64) + '.png';
  const model = { image, sourceId: 'source' };
  const c = migrateModelPhotos({ schemaVersion: 2, revision: 1, items: [], looks: [], tryOns: [],
    sources: [{ id: 'source' }], model });
  assert.equal(c.schemaVersion, 4);
  assert.equal(c.activeModelId, createHash('sha256').update(JSON.stringify(['model', image])).digest('hex'));
  assert.deepEqual(c.model, model);
  assert.equal(c.modelPhotos[0].label, 'Default');
  const copy = structuredClone(c);
  validateCatalog(migrateModelPhotos(c));
  assert.deepEqual(c, copy);
  for (const changes of [{ activeModelId: null }, { activeModelId: 'unknown' }, { model: null },
    { model: { image, sourceId: null } }, { modelPhotos: [...c.modelPhotos, ...c.modelPhotos] },
    { recommendations: null }, { tryOns: {} }]) assert.throws(() => validateCatalog({ ...c, ...changes }));
  for (const patch of [{ sourceId: 'missing' }, { label: ' ' }, { createdAt: 'bad' }, { image: 'local' }]) {
    assert.throws(() => validateCatalog({ ...c, modelPhotos: [{ ...c.modelPhotos[0], ...patch }] }));
  }
});

test('model endpoints retain inactive assets, deduplicate uploads, check revisions and sync deletion', async () => {
  const { request, store } = await apiFixture();
  const first = await png('red'), second = await png('green');
  await request('POST', '/api/models', first, { origin: 'https://wrong.test' }, 403);
  await request('POST', '/api/models', first, { 'content-type': 'image/gif' }, 415);
  await request('POST', '/api/models', first.subarray(0, 80), {}, 400);
  const { photo: a } = await request('POST', '/api/models', first, { 'x-model-label': 'Front' });
  const { photo: b } = await request('POST', '/api/models', second, { 'x-model-label': 'Side' });
  assert.equal(a.label, 'Front');
  assert.equal(b.label, 'Side');
  const { catalog: c } = await request('POST', '/api/models', second);
  assert.equal(c.modelPhotos.length, 2);
  assert.equal(c.activeModelId, b.id);
  assert.equal(c.model.sourceId, null);
  assert.ok(fittingAssets(c).includes(a.image));
  assert.ok(Buffer.isBuffer(await request('GET', a.image)));
  await request('PUT', '/api/models/active', { modelId: a.id, revision: 1 }, {}, 409);
  await request('PUT', '/api/models/active', { modelId: 'absent', revision: 3 }, {}, 404);
  const activated = await request('PUT', '/api/models/active', { modelId: a.id, revision: 3 });
  assert.equal(activated.model.image, a.image);
  const updated = await request('PATCH', '/api/models/' + a.id, { label: 'New', revision: 4 });
  assert.equal(updated.modelPhotos[0].label, 'New');
  updated.items.push({ id: 'top', part: 'upperbody', generated: true, ownership: 'owned', image: a.image });
  const input = { itemIds: ['top'], revision: 5 };
  assert.equal(queueTryOn(updated, input).modelImage, a.image);
  assert.equal(queueTryOn(updated, { ...input, modelId: b.id }).modelImage, b.image);
  assert.throws(() => queueTryOn(updated, { ...input, modelId: 'absent' }));
  assert.equal(updated.model.image, a.image);
  assert.equal(await verifyCatalogAssets(await store.readCatalog(), store.readEncrypted), 2);
  const removed = await request('DELETE', '/api/models/' + a.id, { revision: 5 });
  assert.equal(removed.model.image, b.image);
  await request('GET', a.image, {}, {}, 404);
  await request('DELETE', '/api/models/' + b.id, { revision: 6 });
  assert.equal((await store.readCatalog()).model, null);
});

test('recovery can cross the schema boundary in both directions and verifies inactive photos', async () => {
  const store = await isolatedStore();
  const models = createModelService(store);
  await models.addModelPhotoBytes(await png('blue'));
  await restorePrevious(1, store);
  const old = await store.readCatalog();
  assert.equal(old.schemaVersion, 1);
  assert.ok(!('modelPhotos' in old || 'activeModelId' in old));
  await restorePrevious(2, store);
  const first = (await store.readCatalog()).model;
  await models.addModelPhotoBytes(await png('red'));
  await store.mutateCatalog(() => {});
  const { writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  await writeFile(join(store.root, first.image.split('/').pop().replace('.png', '.enc')), 'corrupt');
  await assert.rejects(restorePrevious(5, store), /Unsupported encrypted file/);
  assert.equal((await store.readCatalog()).revision, 5);
});

test('binary uploads enforce the streaming limit without a content length', async () => {
  const stream = Object.assign(Readable.from([Buffer.alloc(2), Buffer.alloc(2)]), { headers: { 'content-type': 'image/webp' } });
  await assert.rejects(readBinaryBody(stream, 3), { status: 413 });
});

test('each encrypted recovery file independently blocks new-key initialization without touching Keychain', async () => {
  const { hasEncryptedCatalog } = await import('./store.mjs');
  const { writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  for (const name of ['catalog.enc', 'catalog.previous.enc', 'catalog.before-v2.enc']) {
    const { root } = await isolatedStore();
    assert.equal(hasEncryptedCatalog(root), false);
    await writeFile(join(root, name), 'synthetic');
    assert.equal(hasEncryptedCatalog(root), true);
  }
});

test('binary uploads accept image type parameters without relaxing the allowlist', async () => {
  const bytes = Buffer.from([0, 1, 2]);
  const request = type => Object.assign(Readable.from([bytes]), { headers: { 'content-type': type } });
  for (const type of ['image/png; charset=binary', 'Image/JPEG ; quality=95', 'image/webp; a=b; c=d']) {
    assert.deepEqual(await readBinaryBody(request(type)), bytes);
  }
  for (const type of [undefined, 'text/html; type=image/png', 'image/pngx; charset=binary']) {
    await assert.rejects(readBinaryBody(request(type)), { status: 415 });
  }
});
