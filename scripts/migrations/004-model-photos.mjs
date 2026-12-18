import { createHash } from 'node:crypto';
import { migrateExplore } from './003-explore.mjs';

export function modelPhoto({ image, sourceId }, label) {
  const id = createHash('sha256').update(JSON.stringify(['model', image])).digest('hex');
  return { id, image, sourceId: sourceId || null, label, createdAt: new Date().toISOString() };
}

export function syncActiveModel(catalog) {
  const active = catalog.modelPhotos.find(photo => photo.id === catalog.activeModelId);
  catalog.model = active ? { image: active.image, sourceId: active.sourceId ?? null } : null;
  return catalog.model;
}

export function migrateModelPhotos(catalog) {
  migrateExplore(catalog);
  if (catalog.schemaVersion === 3) {
    catalog.schemaVersion = 4;
    catalog.modelPhotos = catalog.model ? [modelPhoto(catalog.model, 'Default')] : [];
    catalog.activeModelId = catalog.modelPhotos[0]?.id ?? null;
    syncActiveModel(catalog);
  }
  return catalog;
}
