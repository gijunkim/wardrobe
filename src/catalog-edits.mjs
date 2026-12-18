import { PARTS } from './categories.mjs';

export function saveLook(catalog, input) {
  if (!input || input.revision !== catalog.revision) throw new Error('Catalog changed');
  const existing = catalog.looks.findIndex(value => value.id === input.id);
  if (typeof input.id !== 'string' || (existing < 0 && !/^[a-f0-9-]{36}$/.test(input.id))) throw new Error('Invalid outfit id');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 120) throw new Error('Outfit name required');
  if (!Array.isArray(input.itemIds) || input.itemIds.length < 1 || input.itemIds.length > 12 || new Set(input.itemIds).size !== input.itemIds.length) throw new Error('Choose 1–12 distinct pieces');
  if (input.itemIds.some(id => !catalog.items.some(item => item.id === id && !item.archived))) throw new Error('Outfit contains unavailable pieces');
  const look = { id: input.id, name: input.name.trim(), itemIds: [...input.itemIds] };
  if (existing < 0) catalog.looks.push(look); else catalog.looks[existing] = { ...catalog.looks[existing], ...look };
  return look;
}
export function updateItem(catalog, id, input) {
  const item = catalog.items.find(item => item.id === id);
  if (!item) throw Object.assign(new Error('Wardrobe item not found.'), { code: 'ITEM_NOT_FOUND' });
  if (input?.revision !== catalog.revision) throw new Error('Catalog changed; reload before saving');
  if (typeof input.archived === 'boolean') item.archived = input.archived;
  else if (Object.hasOwn(input, 'name') && Object.keys(input).every(key => key === 'name' || key === 'revision')) {
    item.name = validateItemName(input.name);
  } else Object.assign(item, validateItem(input));
  return item;
}

export async function deleteItem(catalog, id, input, backupDeletedItem) {
  const item = catalog.items.find(item => item.id === id);
  if (!item) throw Object.assign(new Error('Wardrobe item not found.'), { code: 'ITEM_NOT_FOUND' });
  if (input?.revision !== catalog.revision) {
    throw Object.assign(new Error('The catalog changed. Reload before deleting.'), { code: 'CATALOG_CHANGED' });
  }

  const usesItem = job => job.items.some(piece => piece.id === id);
  const snapshots = (catalog.tryOns || []).flatMap(job => job.items.filter(piece => piece.id === id));
  const images = [item.image, item.modeledImage, item.thumbnail, ...snapshots.map(piece => piece.image)];
  await backupDeletedItem(catalog.revision, images.filter(Boolean));

  catalog.items = catalog.items.filter(piece => piece.id !== id);
  catalog.looks = catalog.looks.flatMap(look => {
    if (!look.itemIds.includes(id)) return [look];
    const itemIds = look.itemIds.filter(pieceId => pieceId !== id);
    return itemIds.length ? [{ ...look, itemIds }] : [];
  });
  if (catalog.tryOns) catalog.tryOns = catalog.tryOns.filter(job => !usesItem(job));
  return catalog;
}

function validateItemName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 120) {
    throw Object.assign(new Error('Enter an item name of 1–120 characters.'), { code: 'INVALID_ITEM_NAME' });
  }
  return name.trim();
}

export function validateItem(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected item metadata');
  const name = validateItemName(input.name);
  if (!PARTS.includes(input.part)) throw new Error('Unknown garment type');
  if (input.color != null && (typeof input.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(input.color))) throw new Error('Invalid color');
  if (input.secondaryColor != null && (typeof input.secondaryColor !== 'string' || !/^#[a-f0-9]{6}$/i.test(input.secondaryColor))) throw new Error('Invalid secondary color');
  if (input.tags && (!Array.isArray(input.tags) || input.tags.length > 12 || input.tags.some(x => typeof x !== 'string' || x.length > 40))) throw new Error('Invalid tags');
  const ownership = input.ownership || 'unconfirmed';
  if (!['unconfirmed', 'owned', 'no-longer-owned'].includes(ownership)) throw new Error('Invalid ownership');
  return { name, part: input.part, color: input.color || '#808080', secondaryColor: input.secondaryColor || null, tags: input.tags || [], ownership };
}

export function deleteLook(catalog, id, input) {
  const index = catalog.looks.findIndex(look => look.id === id);
  if (index < 0) throw Object.assign(new Error('Outfit not found.'), { code: 'ITEM_NOT_FOUND' });
  if (input?.revision !== catalog.revision) throw Object.assign(new Error('Catalog changed.'), { code: 'CATALOG_CHANGED' });
  catalog.looks.splice(index, 1);
  return catalog;
}
