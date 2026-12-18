import test from 'node:test';
import assert from 'node:assert/strict';
import {fittingRoomCatalog, savedPreview} from '../src/saved-preview.mjs';
import {isOwnedPiece} from '../src/ownership.mjs';
const items=[{id:'a',image:'a.png'},{id:'b',image:'b.png'}];
const look={status:'complete',image:'result.png',modelImage:'model.png',items};
test('cached preview matches the entire outfit independent of selection order',()=>{
 assert.equal(savedPreview([look],'model.png',[...items].reverse()),look);
 assert.equal(savedPreview([look],'model.png',[items[0]]),null);
 assert.equal(savedPreview([look],'model.png',[]),null);
});
test('stale models, changed garment images and unfinished looks are not previews',()=>{
 assert.equal(savedPreview([look],'new.png',items),null);
 assert.equal(savedPreview([look],'model.png',[items[0],{...items[1],image:'new.png'}]),null);
 assert.equal(savedPreview([{...look,status:'running'}],'model.png',items),null);
});

test('wardrobe count includes unfinished owned pieces; fittings and their history require eligible pieces throughout', () => {
  const owned = { id: 'owned', ownership: 'owned', generated: true };
  const otherPieces = [
    { ...owned, id: 'archived', archived: true },
    { ...owned, id: 'former', ownership: 'no-longer-owned' },
    { ...owned, id: 'unconfirmed', ownership: undefined },
    { ...owned, id: 'unfinished', generated: false },
  ];
  const idea = { ...owned, id: 'shopping-idea' };
  const eligibleJob = { id: 'wardrobe-look', status: 'complete', items: [owned] };
  const mixedJobs = [...otherPieces, idea].map(piece => ({
    id: 'look-' + piece.id, status: 'complete', items: [owned, piece],
  }));
  const catalog = {
    items: [owned, ...otherPieces], recommendations: [idea],
    tryOns: [eligibleJob, ...mixedJobs, { id: 'pending-idea', status: 'running', items: [idea] }],
  };
  const original = structuredClone(catalog);
  assert.deepEqual(catalog.items.filter(isOwnedPiece).map(item => item.id), ['owned', 'unfinished']);
  assert.deepEqual(fittingRoomCatalog(catalog), { garments: [owned], tryOns: [eligibleJob] });
  assert.deepEqual(catalog, original);
  assert.deepEqual(fittingRoomCatalog({ items: [owned] }), { garments: [owned], tryOns: [] });
});

test('preview picks the newest matching take without crossing mode, style or note', () => {
  const three = { ...look, mode: '3d', style: 'realistic', image: 'three.png' };
  const sheet = { ...three, style: 'turnaround', image: 'sheet.png' };
  const take = { ...look, style: 'editorial', variant: 2, image: 'take.png' };
  const note = { ...look, prompt: 'sunlit', image: 'light.png' };
  const looks = [look, three, sheet, take, note];
  const preview = opts => savedPreview(looks, 'model.png', items, opts);
  assert.equal(preview(), look);
  assert.equal(preview({ style: 'editorial' }), take);
  assert.equal(preview({ mode: '3d' }), null);
  assert.equal(preview({ mode: '3d', style: 'turnaround' }), null);
  assert.equal(preview({ prompt: ' sunlit ' }), note);
  assert.equal(preview({ style: 'street' }), null);
});

import { filterPieces } from '../src/search.mjs';
test('search combines category, name, tags, hex values and color families', () => {
  const piece = { name: 'Crew tee', part: 'upperbody', tags: ['Cotton'], color: '#112347', secondaryColor: '#ffffff' };
  const pieces = [piece, {name:'Denim',part:'lowerbody'}];
  for (const query of ['cotton CREW','Navy', 'blue white', '112347', '#FFFFFF']) {
    assert.deepEqual(filterPieces(pieces, 'all', query), [piece]);
  }
  assert.deepEqual(filterPieces(pieces, 'lowerbody', 'tee'), []);
  assert.deepEqual(filterPieces(pieces, 'all', ''), pieces);
});

import { CATEGORIES, PARTS, sortPieces, partRank } from '../src/categories.mjs';
test('search and stable category sort preserve input and place unknown parts last', () => {
  const expected = ['upperbody', 'wholebody_up', 'lowerbody', 'shoes', 'accessories_up'];
  assert.deepEqual(PARTS, expected);
  assert.deepEqual(CATEGORIES.filter(x => x.optional).map(x => x.label), ['Layers', 'Accessories']);
  assert.ok(partRank('other') > partRank('accessories_up'));
  const pieces = ['other', ...expected.toReversed(), 'upperbody'].map((part, i) => ({ part, name: 'a' + i }));
  const before = structuredClone(pieces);
  const ordered = [5, 6, 4, 3, 2, 1, 0].map(i => pieces[i]);
  assert.deepEqual(sortPieces(pieces), ordered);
  assert.deepEqual(filterPieces(pieces, 'all', 'a'), ordered);
  assert.deepEqual(pieces, before);
});

test('only missing historical part fields tolerate a category edit', () => {
  const chosen = [{ ...items[0], part: 'upperbody' }, items[1]];
  const changed = { ...look, items: [{ ...items[0], part: 'wholebody_up' }, items[1]] };
  assert.equal(savedPreview([look, changed], 'model.png', chosen), look);
  assert.equal(savedPreview([{ ...look, items: [items[0], items[0]] }], 'model.png', chosen), null);
});
