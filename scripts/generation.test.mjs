import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { PARTS } from '../src/categories.mjs';
import { png, cutout, root, isolatedStore } from './test-fixtures.mjs';
const { validateAndNormalizeUpload, validatePng, prepareModelReference, prepareGarmentReference } = await import('./image-ingest.mjs');
const { runCodexGeneration, validateGeneratedPath } = await import('./generation-runner.mjs');
const { generateTryOn } = await import('./fitting-generation.mjs');
const { scheduleGeneration } = await import('./generation-queue.mjs');
const { drain } = await import('./fitting-worker.mjs');

test('normalization actually decodes, bounds pixels, rotates and strips EXIF', async () => {
  const jpeg = await sharp(await png('red', 300, 400)).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const upload = await validateAndNormalizeUpload(jpeg);
  assert.deepEqual([upload.width, upload.height, upload.ext], [400, 300, 'jpg']);
  assert.match(upload.hash, /^[a-f0-9]{64}$/);
  assert.equal((await sharp(upload.bytes).metadata()).exif, undefined);
  await assert.rejects(validateAndNormalizeUpload(jpeg, { maxPixels: 100000 }));
  await assert.rejects(validateAndNormalizeUpload(jpeg, { maxBytes: 8 }));
  await assert.rejects(validateAndNormalizeUpload(jpeg.subarray(0, -200)));
  await assert.rejects(validateAndNormalizeUpload(Buffer.from('<svg width="10" height="10"/>')));
  const webp = await sharp(jpeg).webp().toBuffer();
  assert.equal((await validateAndNormalizeUpload(webp)).ext, 'webp');
  const animation = await sharp(Buffer.concat([Buffer.alloc(300, 0), Buffer.alloc(300, 255)]),
    { raw: { width: 10, height: 20, channels: 3, pageHeight: 10 } }).webp({ delay: [80, 80] }).toBuffer();
  await assert.rejects(validateAndNormalizeUpload(animation));
});

test('references preserve transparency and aspect ratio at independent limits with private permissions', async () => {
  const bytes = await png('#11223300', 4000, 1000);
  const model = await prepareModelReference(bytes, path.join(root, 'model.jpg'));
  const garment = await prepareGarmentReference(bytes, path.join(root, 'garment.png'));
  for (const [file, width, format] of [[model, 3072, 'jpeg'], [garment, 1536, 'png']]) {
    const meta = await sharp(file).metadata();
    assert.deepEqual([meta.width, meta.height, meta.format], [width, width / 4, format]);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
  assert.equal((await sharp(garment).metadata()).hasAlpha, true);
});

test('five garments produce five ordered references, with a labeled sheet and fenced prompt', async () => {
  const workDir = await mkdtemp(path.join(root, 'five-'));
  const items = PARTS.toReversed().map(part => ({ part, name: part + '<&>', image: part }));
  const bytes = await cutout();
  await generateTryOn({ modelImage: 'model', items }, workDir, () => bytes, async ({ references, prompt }) => {
    assert.equal(references.length, 5);
    assert.match(prompt, /image_gen.imagegen.*transparent_background: false/);
    assert.match(prompt, /original head orientation/);
    const { garments } = JSON.parse(prompt.match(/<references>(.*)<\/references>/)[1]);
    assert.deepEqual(garments.map(item => item.category), PARTS);
    assert.deepEqual(garments.slice(3).map(item => [item.image, item.panel]), [[5, 'A'], [5, 'B']]);
    const meta = await sharp(references.at(-1)).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['png', 2048, 1024]);
    assert.equal((await sharp(references[0]).metadata()).width, 560);
  });
  assert.deepEqual(await readdir(workDir), []);
  await assert.rejects(generateTryOn({ modelImage: 'model', items }, workDir, () => bytes, () => { throw new Error('failure'); }));
  assert.deepEqual(await readdir(workDir), []);
});

test('verified bytes are independent of later path changes and reject wrong threads, escapes, formats and fake alpha', async () => {
  const dir = path.join(root, 'generated_images', 'thread-a');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'image.png');
  const bytes = await cutout();
  await writeFile(file, bytes);
  const verified = await validateGeneratedPath(file, { threadId: 'thread-a', since: Date.now() - 60000, transparent: true });
  const since = Date.now() - 60000;
  for (const threadId of [undefined, null, '', '..', 'thread-b', '../thread-a']) {
    await assert.rejects(validateGeneratedPath(file, { threadId, since }));
  }
  await assert.rejects(validateGeneratedPath(file, { threadId: 'thread-a' }), /boundary/);
  const outside = path.join(root, 'outside.png');
  await writeFile(outside, bytes);
  const link = path.join(dir, 'link.png');
  await symlink(outside, link);
  await assert.rejects(validateGeneratedPath(link, { threadId: 'thread-a', since }));
  await writeFile(file, await sharp(bytes).jpeg().toBuffer());
  assert.deepEqual(verified.bytes, bytes);
  await assert.rejects(validateGeneratedPath(file, { threadId: 'thread-a', since }));
  for (const color of ['red', '#00000000', '#00ff0088']) {
    await assert.rejects(validatePng(await png(color), { transparent: true }));
  }
  await assert.rejects(validatePng(await png('red', 400, 400)));
  await validatePng(await png('red', 400, 400), { minDimension: 384 });
});

test('isolated CLI double verifies credentials, exact invocation, thread capture and selective artifact cleanup', async t => {
  const dir = path.join(root, 'generated_images', 'synthetic');
  await mkdir(dir, { recursive: true });
  const old = path.join(dir, 'old.png');
  await writeFile(old, await png('orange'));
  const bin = path.join(root, 'fake-cli.cjs');
  await writeFile(bin, '#!' + process.execPath + '\n' + `
    const fs = require('node:fs');
    if (process.env.TEST_PRIVATE_VALUE || process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) process.exit(2);
    const args = process.argv.slice(2);
    if (args.join(' ') === 'login status') { console.error('Logged in using ChatGPT'); process.exit(0); }
    const value = flag => args[args.indexOf(flag) + 1];
    const prompt = fs.readFileSync(0, 'utf8');
    const imagePath = process.env.CODEX_HOME + '/generated_images/synthetic/' + prompt + '.png';
    if (prompt !== 'old') fs.writeFileSync(imagePath, fs.readFileSync(value('-i')));
    if (prompt !== 'no-thread') console.log(JSON.stringify({type:'thread.started',thread_id:'synthetic'}));
    fs.writeFileSync(value('-o'), JSON.stringify({imagePath, error:null,args}));
  `, { mode: 0o700 });
  const env = { TEST_PRIVATE_VALUE: 'must-not-leak', WARDROBE_CODEX_BIN: bin, OPENAI_API_KEY: 'dummy', CODEX_API_KEY: 'dummy' };
  for (const [key, value] of Object.entries(env)) {
    const oldValue = process.env[key];
    t.after(() => { if (oldValue == null) delete process.env[key]; else process.env[key] = oldValue; });
    process.env[key] = value;
  }
  const run = async (prompt, expectImage = true) => runCodexGeneration({
    expectImage,
    workDir: await mkdtemp(path.join(root, 'exec-')), references: [old], prompt, ephemeral: true,
  });
  const result = await run('new');
  assert.equal(result.threadId, 'synthetic');
  assert.deepEqual(result.bytes, await readFile(old));
  const args = result.data.args.join(' ');
  assert.match(args, /^exec -m gpt-6.3-astra -c model_reasoning_effort=high --json --ephemeral --skip-git-repo-check -C .* -s read-only --output-schema .* -o .* -i .* -$/);
  await assert.rejects(stat(result.imagePath), { code: 'ENOENT' });
  await assert.rejects(run('old'), /Stale/);
  await run('unexpected', false);
  assert.deepEqual(await readdir(dir), ['old.png']);
  await assert.rejects(run('no-thread'), /Missing generation thread/);
  assert.deepEqual(await readFile(path.join(dir, 'no-thread.png')), await readFile(old));
});

test('interactive jobs run before the next background step without preempting work in flight', async () => {
  const order = [];
  const first = scheduleGeneration(async () => { order.push('start'); await Promise.resolve(); order.push('end'); }, 'background');
  const second = scheduleGeneration(() => order.push('extract'), 'background');
  const studio = scheduleGeneration(() => order.push('studio'));
  await Promise.all([first, second, studio]);
  assert.deepEqual(order, ['start', 'end', 'studio', 'extract']);
});

test('worker retries a busy save without regenerating and leaves a replacement owner lock intact', async () => {
  const store = await isolatedStore();
  const { importAssetBytes } = await import('./catalog.mjs');
  const { queueTryOn } = await import('./fitting-domain.mjs');
  await store.mutateCatalog(async (c, save) => {
    const asset = await importAssetBytes(await png('red'), save);
    c.sources.push(asset);
    c.items.push({ ...asset, sourceId: asset.id, name: 'Shirt', part: 'upperbody', generated: true, ownership: 'owned' });
    Object.assign(c, { schemaVersion: 2, model: { image: asset.image, sourceId: asset.id }, tryOns: [] });
    queueTryOn(c, { itemIds: [asset.id], revision: 0 });
  });
  let calls = 0, busy = false;
  const owner = path.join(store.root, 'fitting-worker.lock', 'owner.json');
  const wrapped = { ...store, mutateCatalog(fn) {
    if (busy) {
      busy = false;
      throw Object.assign(new Error('busy'), { code: 'CATALOG_BUSY' });
    }
    return store.mutateCatalog(fn);
  } };
  await drain(wrapped, async ({ workDir }) => {
    calls++;
    assert.match(path.basename(workDir), /^tryon-[a-f0-9]{64}$/);
    await writeFile(owner, JSON.stringify({ token: 'another' }));
    busy = true;
    return { bytes: await png('blue') };
  });
  assert.equal(calls, 1);
  assert.equal((await store.readCatalog()).tryOns[0].status, 'complete');
  assert.equal(JSON.parse(await readFile(owner)).token, 'another');
  assert.deepEqual(await readdir(path.join(store.root, 'work')), []);
  await rm(owner);
});

test('interrupted worker accepts only a fresh image from the recorded thread', async () => {
  const { importAssetBytes } = await import('./catalog.mjs');
  const { queueTryOn } = await import('./fitting-domain.mjs');
  const dir = path.join(root, 'generated_images', 'recovered');
  await mkdir(dir, { recursive: true });
  const imagePath = path.join(dir, 'output.png');
  await writeFile(imagePath, await png('navy'));
  const since = (await stat(imagePath)).birthtimeMs - 1;
  const threadId = 'recovered';
  for (const receipt of [null, threadId, { threadId }, { since }, { threadId: 'other', since },
    { threadId, since: since + 1000 }, { threadId, since }]) {
    const store = await isolatedStore();
    const job = await store.mutateCatalog(async (catalog, save) => {
      const asset = await importAssetBytes(await png('white'), save);
      catalog.sources.push(asset);
      catalog.items.push({ ...asset, part: 'shoes', generated: true, ownership: 'owned', sourceId: asset.id });
      Object.assign(catalog, { schemaVersion: 2, model: { image: asset.image, sourceId: asset.id }, tryOns: [] });
      const job = queueTryOn(catalog, { itemIds: [asset.id], revision: 0 });
      job.status = 'running';
      return job;
    });
    const work = path.join(store.root, 'work', 'tryon-' + job.id);
    await mkdir(work, { recursive: true });
    if (receipt) await writeFile(path.join(work, 'thread.json'), JSON.stringify(receipt));
    await writeFile(path.join(work, 'result.json'), JSON.stringify({ imagePath }));
    await drain(store, assert.fail);
    const valid = receipt?.threadId === threadId && receipt.since === since;
    assert.equal((await store.readCatalog()).tryOns[0].status, valid ? 'complete' : 'failed');
    await stat(imagePath);
  }
});
