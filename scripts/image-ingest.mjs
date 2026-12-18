import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { CATEGORY_MAP, sortPieces } from '../src/categories.mjs';

export const MAX_BYTES = 30 * 1024 * 1024;
const MAX_PIXELS = 50_000_000;
const formats = { png: 'png', jpeg: 'jpg', webp: 'webp' };

export function imageExtension(bytes) {
  return bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'jpg'
    : bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP' ? 'webp' : null;
}

function animatedPng(bytes) {
  for (let offset = 8; offset + 8 <= bytes.length; offset += 12 + bytes.readUInt32BE(offset)) {
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}

function decoder(bytes, limitInputPixels = MAX_PIXELS) {
  return sharp(bytes, { limitInputPixels, failOn: 'warning' });
}

export async function validateAndNormalizeUpload(bytes, { maxBytes = MAX_BYTES, maxPixels = MAX_PIXELS } = {}) {
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length > maxBytes || !imageExtension(bytes)) throw new Error();
    const image = decoder(bytes, maxPixels);
    const { format, pages } = await image.metadata();
    if (!Object.hasOwn(formats, format) || pages > 1 || (format === 'png' && animatedPng(bytes))) throw new Error();
    const { data, info } = await image.rotate().toFormat(format, format === 'png' ? {} : { quality: 96 }).toBuffer({ resolveWithObject: true });
    if (data.length > MAX_BYTES) throw new Error();
    const hash = createHash('sha256').update(data).digest('hex');
    return { bytes: data, width: info.width, height: info.height, ext: formats[format], hash };
  } catch {
    throw Object.assign(new Error('Use a valid single PNG, JPEG or WebP within the upload limits.'), { code: 'INVALID_IMAGE' });
  }
}

export async function validatePng(bytes, { minDimension = 512, transparent = false } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES || imageExtension(bytes) !== 'png') throw new Error('Invalid image size');
  const image = decoder(bytes);
  const info = await image.metadata();
  if (info.format !== 'png' || animatedPng(bytes) || Math.min(info.width, info.height) < minDimension) {
    throw new Error('Invalid result image');
  }
  if (transparent) {
    if (!info.hasAlpha) throw new Error('Missing alpha channel');
    const alpha = await image.extractChannel('alpha').raw().toBuffer();
    let clear = 0, solid = 0;
    const minimum = Math.ceil(alpha.length / 1000);
    for (const a of alpha) {
      if (a <= 8) clear++;
      if (a >= 247) solid++;
      if (clear >= minimum && solid >= minimum) return;
    }
    throw new Error('Missing transparent or opaque regions');
  }
  await image.resize(1, 1).raw().toBuffer();
}

async function save(image, outPath) {
  await writeFile(outPath, await image.toBuffer(), { flag: 'wx', mode: 0o600 });
  return outPath;
}

function reference(bytes, size) {
  return decoder(bytes).rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true });
}

export function prepareModelReference(bytes, outPath) {
  return save(reference(bytes, 3072).jpeg({ quality: 94 }), outPath);
}

export function prepareGarmentReference(bytes, outPath) {
  return save(reference(bytes, 1536).png(), outPath);
}

async function panel(item, index) {
  const left = index * 1024;
  const category = CATEGORY_MAP[item.part]?.singular || item.category;
  const text = [index ? 'B' : 'A', category, item.name].join('  /  ')
    .replace(/[<>&\x00-\x1f]/g, ' ').slice(0, 44);
  const label = `<svg width="1024" height="96"><text x="512" y="60" text-anchor="middle"
    font-family="sans-serif" font-size="32" font-weight="bold">${text}</text></svg>`;
  const input = await decoder(item.bytes ?? item.buffer).rotate().resize(976, 904, {
    fit: 'contain', background: '#ffffff',
  }).png().toBuffer();
  return [{ input, left: left + 24, top: 12 }, { input: Buffer.from(label), left, top: 928 }];
}

export async function buildCompositeSheet(items, outPath) {
  if (items.length !== 2) throw new Error('Two garments required');
  const panels = await Promise.all(items.map(panel));
  const sheet = sharp({ create: { width: 2048, height: 1024, channels: 3, background: '#ffffff' } });
  return save(sheet.composite(panels.flat()).png(), outPath);
}

export async function prepareTryOnReferences(job, workDir, read) {
  const items = sortPieces(job.items);
  const compositeSheet = items.length === 5;
  const singles = compositeSheet ? items.slice(0, 3) : items;
  const references = [await prepareModelReference(await read(job.modelImage), path.join(workDir, 'model.jpg'))];
  for (const [index, item] of singles.entries()) {
    references.push(await prepareGarmentReference(await read(item.image), path.join(workDir, 'garment-' + index + '.png')));
  }
  if (compositeSheet) {
    const pair = await Promise.all(items.slice(3).map(async item => ({ ...item, bytes: await read(item.image) })));
    references.push(await buildCompositeSheet(pair, path.join(workDir, 'sheet.png')));
  }
  return { items, references, compositeSheet };
}
