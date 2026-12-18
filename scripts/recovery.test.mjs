import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { verifyCatalogAssets } from './recovery.mjs';
import { seal, unseal, validateCatalog } from './store.mjs';

test('an encrypted catalog revision can be restored with all referenced media intact', async () => {
  const bytes = Buffer.from('synthetic media');
  const id = createHash('sha256').update(bytes).digest('hex');
  const original = { schemaVersion: 1, revision: 4, sources: [{ id, image: `/api/assets/${id}.png` }], items: [{ id: 'piece', sourceId: id, image: `/api/assets/${id}.png` }], looks: [{ id: 'look', itemIds: ['piece'] }] };
  const key = randomBytes(32);
  const restored = JSON.parse(unseal(seal(Buffer.from(JSON.stringify(original)), key), key).toString());
  assert.deepEqual(restored, original);
  assert.equal(await verifyCatalogAssets(restored, async () => bytes), 1);
  await assert.rejects(verifyCatalogAssets(restored, async () => Buffer.from('corrupt')));
  await assert.rejects(verifyCatalogAssets(restored, async () => { throw new Error('Missing media'); }));
  assert.throws(() => validateCatalog({ ...original, sources: [] }));
  assert.throws(() => validateCatalog({ ...original, items: [] }));
});
