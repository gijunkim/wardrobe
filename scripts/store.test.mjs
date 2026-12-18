import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, unseal } from './store.mjs';

test('encrypted media survives a round trip without plaintext disclosure', () => {
  const key = randomBytes(32);
  const source = Buffer.from('synthetic wardrobe photograph and catalog');
  const encrypted = seal(source, key);
  assert.equal(encrypted.includes(source), false);
  assert.deepEqual(unseal(encrypted, key), source);
  assert.notDeepEqual(seal(source, key), encrypted);
});

test('tampering, wrong keys and unknown formats fail closed', () => {
  const key = randomBytes(32);
  const encrypted = seal(Buffer.from('synthetic record'), key);
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => unseal(encrypted, key));
  assert.throws(() => unseal(seal(Buffer.from('record'), key), randomBytes(32)));
  assert.throws(() => unseal(Buffer.from('plaintext'), key));
});

test('encrypted filenames cannot escape the private store', async () => {
  const { validateStorageName } = await import('./store.mjs');
  for (const name of ['../catalog.enc', '/tmp/catalog.enc', 'catalog.enc/other', 'secret', '', null]) assert.throws(() => validateStorageName(name));
  for (const name of ['catalog.enc', 'catalog.previous.enc', 'review-plan.enc', 'a'.repeat(64) + '.enc']) assert.doesNotThrow(() => validateStorageName(name));
});
