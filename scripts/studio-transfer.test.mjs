import test from 'node:test';
import assert from 'node:assert/strict';
import { studioInput } from '../src/studio-transfer.mjs';

const origin = 'https://studio.example';
const image = new File(['image'], 'look.png', { type: 'image/png' });
function input(text, files = [], internal = false, type = 'text/plain') {
  return studioInput({ files, getData: key => key === type ? text : '' }, internal, origin);
}

test('internal drags never import files or links', () => {
  assert.equal(input('', [image], true), null);
  assert.equal(input('https://shop.example/look', [], true), null);
});

test('local URLs veto even a simultaneous file payload', () => {
  for (const url of ['/api/image', '//studio.example/look', origin + '/look', 'https://STUDIO.example:443/api/image']) {
    assert.equal(input(url), null);
    assert.equal(input('# image\r\n' + url, [image], false, 'text/uri-list'), null);
    assert.equal(input(url, [image], false, 'text/uri-list'), null);
  }
});

test('external files and valid external HTTPS links are accepted', () => {
  assert.deepEqual(input('', [image]), [image]);
  const url = 'https://shop.example/look';
  assert.equal(input(' ' + url + ' '), url);
  assert.equal(input(url, [], false, 'text/uri-list'), url);
  for (const text of ['http://shop.example', 'https://%', 'file:///look.png', 'plain text']) {
    assert.equal(input(text), null);
  }
});
