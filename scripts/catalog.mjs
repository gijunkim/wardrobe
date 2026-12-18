import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mutateCatalog } from './store.mjs';
import { imageExtension, MAX_BYTES, validateAndNormalizeUpload } from './image-ingest.mjs';
export { PARTS } from '../src/categories.mjs';

import { validateItem } from '../src/catalog-edits.mjs';
export { validateItem, saveLook, updateItem, deleteItem, deleteLook } from '../src/catalog-edits.mjs';

export async function importAsset(filename, save) {
  const { bytes } = await validateAndNormalizeUpload(await readFile(filename));
  return importAssetBytes(bytes, save);
}

export async function importAssetBytes(bytes, save) {
  if (bytes.length > MAX_BYTES) throw new Error('Image exceeds 30 MB');
  const ext = imageExtension(bytes);
  if (!ext) throw new Error('Use PNG, JPEG or WebP images');
  const hash = createHash('sha256').update(bytes).digest('hex');
  await save(`${hash}.enc`, bytes);
  return { id: hash, image: `/api/assets/${hash}.${ext}` };
}
export async function addSource(filename, mutate = mutateCatalog) {
  return mutate(async (catalog, save) => {
    const asset = await importAsset(filename, save);
    if (!catalog.sources.some(x => x.id === asset.id)) catalog.sources.push({ ...asset, status: 'selected' });
    return asset.id;
  });
}
export async function addReferenceItem(metadata, sourceId) {
  const item = validateItem(metadata);
  const id = createHash('sha256').update(`${sourceId}:${item.name}`).digest('hex');
  return mutateCatalog(catalog => {
    const source = catalog.sources.find(source => source.id === sourceId);
    if (!source) throw new Error('Source photo is required');
    if (!catalog.items.some(item => item.id === id)) catalog.items.push({ ...item, id, sourceId, image: source.image, generated: false, archived: false });
    return id;
  });
}
export async function addItem(filename, metadata, sourceId, mutate = mutateCatalog) {
  const item = validateItem(metadata);
  return mutate(async (catalog, save) => {
    if (!catalog.sources.some(x => x.id === sourceId)) throw new Error('Source photo is required');
    const asset = await importAsset(filename, save);
    if (!catalog.items.some(x => x.id === asset.id)) catalog.items.push({ ...asset, ...item, sourceId, generated: true, archived: false });
    return asset.id;
  });
}
export async function replaceItemImage(filename, itemId, mutate = mutateCatalog) {
  return mutate(async (catalog, save) => {
    const item = catalog.items.find(item => item.id === itemId);
    if (!item) throw new Error('Item not found');
    const asset = await importAsset(filename, save);
    item.image = asset.image;
    item.generated = true;
    return item.id;
  });
}

export { deleteTryOn } from './fitting-domain.mjs';

