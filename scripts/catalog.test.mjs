import test from 'node:test';
import assert from 'node:assert/strict';
import { updateItem, validateItem } from './catalog.mjs';
const metadata = { name: 'Jacket', part: 'wholebody_up', color: '#111111', tags: [] };
test('reject stale edits without modifying the catalog', () => {
  const catalog = { revision: 3, items: [{ id: 'one', ...metadata }] };
  assert.throws(() => updateItem(catalog, 'one', { ...metadata, name: 'Changed', revision: 2 }));
  assert.equal(catalog.items[0].name, 'Jacket');
});
test('archive and restore preserve garment and source', () => {
  const catalog = { revision: 3, items: [{ id: 'one', sourceId: 'source', ...metadata }] };
  updateItem(catalog, 'one', { revision: 3, archived: true });
  updateItem(catalog, 'one', { revision: 3, archived: false });
  assert.equal(catalog.items[0].sourceId, 'source');
  assert.equal(catalog.items[0].archived, false);
});
test('metadata validates category, color and ownership; ignores untrusted paths', () => {
  assert.throws(() => validateItem({ ...metadata, part: 'anything' }));
  assert.throws(() => validateItem({ ...metadata, color: 'url(external)' }));
  assert.equal(validateItem({ ...metadata, image: '/etc/passwd' }).image, undefined);
  assert.equal(validateItem(metadata).ownership, 'unconfirmed');
});

test('outfits reject missing or archived pieces and update in place', async () => {
  const { saveLook } = await import('./catalog.mjs');
  const catalog = { revision: 1, items: [{ id: 'shirt' }, { id: 'old', archived: true }], looks: [] };
  const draft = { id: '00000000-0000-4000-8000-000000000001', revision: 1, name: 'Everyday', itemIds: ['shirt'] };
  assert.throws(() => saveLook(catalog, { ...draft, itemIds: ['missing'] }));
  assert.throws(() => saveLook(catalog, { ...draft, itemIds: ['old'] }));
  assert.throws(() => saveLook(catalog, { ...draft, itemIds: ['shirt', 'shirt'] }));
  saveLook(catalog, draft);
  saveLook(catalog, { ...draft, name: 'Updated' });
  assert.equal(catalog.looks.length, 1);
  assert.equal(catalog.looks[0].name, 'Updated');
});

test('existing outfits with legacy IDs remain editable without accepting new arbitrary IDs', async () => {
  const { saveLook } = await import('./catalog.mjs');
  const look = { id: 'old look', name: 'Work', itemIds: ['shirt'], extra: true };
  const catalog = { revision: 3, items: [{ id: 'shirt' }], looks: [look] };
  saveLook(catalog, { ...look, revision: 3, name: 'Office' });
  assert.deepEqual(catalog.looks, [{ ...look, name: 'Office' }]);
  assert.throws(() => saveLook(catalog, { ...look, revision: 3, id: 'new' }));
});
