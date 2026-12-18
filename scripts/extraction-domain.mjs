import { randomUUID } from 'node:crypto';
import { PARTS } from '../src/categories.mjs';
import { importAssetBytes, validateItem } from './catalog.mjs';

const string = { type: 'string' };
function record(properties) {
  return { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) };
}

export const garmentSchema = record({
  name: string, part: { type: 'string', enum: PARTS }, color: string, tags: { type: 'array', items: string },
});
export const identifySchema = record({
  garments: { type: 'array', items: record({
    ...garmentSchema.properties, secondaryColor: { type: ['string', 'null'] }, occlusion: string,
  }) },
});

export function identifiedGarments(data) {
  if (!Array.isArray(data?.garments) || data.garments.length > 20) throw new Error('Invalid identification');
  return data.garments.map(garment => {
    const metadata = validateItem(garment);
    if (typeof garment.occlusion !== 'string' || garment.occlusion.length > 300) throw new Error('Invalid occlusion');
    return { ...metadata, occlusion: garment.occlusion };
  });
}

export function selectedGarments(items, selected) {
  if (!Array.isArray(selected) || !selected.length) throw new Error('Select a garment');
  const seen = new Set();
  return selected.map(choice => {
    const id = typeof choice === 'string' ? choice : choice?.id;
    const item = items.find(item => item.id === id && item.status === 'complete');
    if (!item || seen.has(id)) throw new Error('Invalid garment selection');
    seen.add(id);
    const changes = typeof choice === 'string' ? {} : choice.metadata ?? choice;
    return { item, metadata: validateItem({ ...item, ...changes, ownership: 'owned' }) };
  });
}

// Only validated metadata and server-selected bytes may cross into the persistent store.
export async function importGarment(catalog, save, metadata, original, cutout = original) {
  if (typeof save !== 'function') throw new Error('Storage unavailable');
  const ownership = metadata.ownership ?? 'owned';
  const asset = await importAssetBytes(cutout, save);
  const existing = catalog.items.find(item => item.generated && item.image === asset.image);
  if (existing) {
    Object.assign(existing, { generated: true, archived: false, ownership });
    return existing;
  }
  const source = original === cutout ? asset : await importAssetBytes(original, save);
  if (!catalog.sources.some(photo => photo.id === source.id)) catalog.sources.push({ ...source, status: 'selected' });
  const id = catalog.items.some(item => item.id === asset.id) ? randomUUID() : asset.id;
  const item = { ...asset, id, ...metadata, sourceId: source.id, ownership, generated: true, archived: false };
  catalog.items.push(item);
  return item;
}
