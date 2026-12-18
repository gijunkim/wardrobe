import { createHash } from 'node:crypto';
import { matchesSelection, settings, validateStoredJobSettings } from '../src/try-on.mjs';
import { isOwnedPiece } from '../src/ownership.mjs';
import { PARTS } from '../src/categories.mjs';
export { migrateFitting } from './migrations/002-fitting-room.mjs';

export const assetPattern = /^\/api\/assets\/[a-f0-9]{64}\.(png|jpg|webp)$/;

export function fittingAssets(catalog) {
  return [catalog.model?.image, ...(catalog.modelPhotos || []).map(photo => photo.image), ...(catalog.tryOns || []).flatMap(job =>
    [job.modelImage, job.image, ...job.items.map(item => item.image)])].filter(Boolean);
}

function checkedVariant(value = 0) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid take number');
  return value;
}

export function modelLabel(label) {
  if (typeof label !== 'string' || !label.trim() || label.length > 120) throw new Error('Invalid model label');
  return label.trim();
}

function validateModels({ modelPhotos, activeModelId, model, sources }) {
  if (!Array.isArray(modelPhotos) || new Set(modelPhotos.map(p => p.id)).size !== modelPhotos.length ||
      new Set(modelPhotos.map(p => p.image)).size !== modelPhotos.length) throw new Error('Invalid model photos');
  for (const photo of modelPhotos) {
    if (typeof photo.id !== 'string' || !photo.id.trim() || typeof photo.image !== 'string' || !assetPattern.test(photo.image) ||
        (photo.sourceId != null && !sources.some(source => source.id === photo.sourceId)) ||
        modelLabel(photo.label) !== photo.label || typeof photo.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(photo.createdAt))) throw new Error('Invalid model photo');
  }
  const active = modelPhotos.find(photo => photo.id === activeModelId);
  if (modelPhotos.length === 0 ? activeModelId !== null || model !== null :
      !active || model?.image !== active.image || (model.sourceId ?? null) !== (active.sourceId ?? null)) {
    throw new Error('Invalid active model reference');
  }
}

export function validateFitting(catalog) {
  if (!Array.isArray(catalog.tryOns) || new Set(catalog.tryOns.map(x => x.id)).size !== catalog.tryOns.length) throw new Error('Invalid fitting requests');
  if (catalog.schemaVersion >= 4) validateModels(catalog);
  else if (catalog.model && (!assetPattern.test(catalog.model.image) || !catalog.sources.some(x => x.id === catalog.model.sourceId))) throw new Error('Invalid model reference');
  const ids = new Set([...catalog.items, ...(catalog.recommendations || [])].map(item => item.id));
  for (const job of catalog.tryOns) {
    if (!/^[a-f0-9]{64}$/.test(job.id) || !['queued','running','complete','failed'].includes(job.status) ||
        !Array.isArray(job.items) || !job.items.length || job.items.length > 5 ||
        !Number.isSafeInteger(job.attempts) || job.attempts < 0) throw new Error('Invalid fitting request');
    validateStoredJobSettings(job);
    checkedVariant(job.variant);
    if (!assetPattern.test(job.modelImage) || job.items.some(item => !ids.has(item.id) || !assetPattern.test(item.image))) throw new Error('Invalid fitting snapshot');
    if (job.status === 'complete' && !assetPattern.test(job.image)) throw new Error('Missing fitting result');
  }
  if (fittingAssets(catalog).some(image => !assetPattern.test(image))) throw new Error('Invalid fitting asset');
}

export function requestId(modelImage, snapshots, { style, prompt }, variant) {
  const original = style === 'studio' && !prompt && variant === 0;
  const payload = [modelImage, snapshots.map(x => original ? [x.id, x.image] : [x.id, x.image, x.part])];
  if (!original) payload.push(style, prompt, variant);
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function resolveModel(catalog, modelId) {
  const model = catalog.schemaVersion === 4
    ? catalog.modelPhotos.find(photo => photo.id === (modelId === undefined ? catalog.activeModelId : modelId))
    : modelId === undefined && catalog.model;
  if (![2, 3, 4].includes(catalog.schemaVersion) || !model) throw new Error('Model photo is not ready');
  return model.image;
}

export function snapshotItems(available, input) {
  if (!Array.isArray(input.itemIds) || input.itemIds.length < 1 || input.itemIds.length > 5 ||
      new Set(input.itemIds).size !== input.itemIds.length) throw new Error('Select one to five pieces');
  const items = input.itemIds.map(id => available.find(x => x.id === id && !x.archived));
  if (items.some(x => !x || !PARTS.includes(x.part)) || new Set(items.map(x => x.part)).size !== items.length) throw new Error('Choose one finished item per category');
  return items.map(({id,image,name,part}) => ({id,image,name,part})).sort((a,b) => a.id.localeCompare(b.id));
}

export function queueTryOn(catalog, input) {
  const modelImage = resolveModel(catalog, input?.modelId);
  if (input?.revision !== catalog.revision) throw new Error('Catalog changed. Refresh and try again.');
  const available = [...catalog.items.filter(x => x.generated && isOwnedPiece(x)), ...(catalog.recommendations || [])];
  const snapshots = snapshotItems(available, input);
  const options = settings(input);
  let variant = checkedVariant(input.variant);
  if (input.forceNew === true) {
    let max = 0;
    for (const job of catalog.tryOns) {
      if (matchesSelection(job, modelImage, snapshots, options)) max = Math.max(max, checkedVariant(job.variant));
    }
    if (max === Number.MAX_SAFE_INTEGER) throw new Error('Take limit reached');
    variant = max + 1;
  }
  // A recategorized piece can collide with an earlier, category-blind Studio id.
  let id = requestId(modelImage, snapshots, options, variant);
  if (variant === 0 && catalog.tryOns.some(job => job.id === id && !matchesSelection(job, modelImage, snapshots, options))) {
    variant = 1;
    id = requestId(modelImage, snapshots, options, variant);
  }
  const existing = catalog.tryOns.find(x => x.id === id);
  if (existing && !(existing.status === 'failed' && input.retry === true)) return existing;
  if (catalog.tryOns.filter(x => ['queued','running'].includes(x.status)).length >= 5) throw new Error('Finish your pending try-ons before adding more');
  const createdAt = new Date().toISOString();
  if (existing) {
    Object.assign(existing, { status: 'queued', error: null, createdAt });
    return existing;
  }
  const job = { id, modelImage, items: snapshots, ...options, variant, status: 'queued', attempts: 0, createdAt };
  catalog.tryOns.push(job);
  return job;
}

export function deleteTryOn(catalog, id, input) {
  const index = catalog.tryOns?.findIndex(job => job.id === id) ?? -1;
  if (index < 0) throw Object.assign(new Error('Try-on not found.'), { code: 'ITEM_NOT_FOUND' });
  if (input?.revision !== catalog.revision) throw Object.assign(new Error('Catalog changed.'), { code: 'CATALOG_CHANGED' });
  if (!['failed', 'complete'].includes(catalog.tryOns[index].status)) {
    throw Object.assign(new Error('Wait for this queued or running try-on to finish before deleting it.'), { code: 'TRY_ON_ACTIVE' });
  }
  catalog.tryOns.splice(index, 1);
  return catalog;
}
