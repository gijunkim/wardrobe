import { readFile } from 'node:fs/promises';
import { modelLabel, queueTryOn } from './fitting-domain.mjs';
import { migrateModelPhotos, modelPhoto, syncActiveModel } from './migrations/004-model-photos.mjs';
import { mutateCatalog, wardrobeStore } from './store.mjs';
import { importAssetBytes } from './catalog.mjs';
import { validateAndNormalizeUpload } from './image-ingest.mjs';

export { syncActiveModel };

export function createModelService(store) {
  async function addModelPhotoBytes(bytes, label, sourceId = null, activate = true) {
    const normalized = await validateAndNormalizeUpload(bytes);
    return store.mutateCatalog(async (catalog, save) => {
      migrateModelPhotos(catalog);
      if (sourceId !== null && !catalog.sources.some(x => x.id === sourceId && x.status !== 'excluded')) {
        throw new Error('Selected source required');
      }
      const photos = catalog.modelPhotos;
      const name = modelLabel(label ?? (photos.length ? 'Photo ' + (photos.length + 1) : 'Default'));
      const { image } = await importAssetBytes(normalized.bytes, save);
      let photo = photos.find(p => p.image === image);
      if (!photo) {
        photo = modelPhoto({ image, sourceId }, name);
        photos.push(photo);
      }
      if (activate || !catalog.activeModelId) catalog.activeModelId = photo.id;
      syncActiveModel(catalog);
      return photo;
    });
  }

  function changeModel(id, revision, change) {
    return store.mutateCatalog(catalog => {
      if (revision !== catalog.revision) throw Object.assign(new Error('Catalog changed'), { code: 'CATALOG_CHANGED' });
      const photo = catalog.modelPhotos?.find(p => p.id === id);
      if (!photo) throw Object.assign(new Error('Model photo unavailable'), { code: 'ITEM_NOT_FOUND' });
      change(catalog, photo);
      syncActiveModel(catalog);
      return catalog;
    });
  }

  return {
    addModelPhotoBytes,
    activateModelPhoto: (id, revision) => changeModel(id, revision, catalog => { catalog.activeModelId = id; }),
    renameModelPhoto: (id, label, revision) => changeModel(id, revision, (_, photo) => { photo.label = modelLabel(label); }),
    deleteModelPhoto: (id, revision) => changeModel(id, revision, catalog => {
      catalog.modelPhotos = catalog.modelPhotos.filter(photo => photo.id !== id);
      if (catalog.activeModelId === id) catalog.activeModelId = catalog.modelPhotos[0]?.id ?? null;
    }),
  };
}

export const { addModelPhotoBytes, activateModelPhoto, renameModelPhoto, deleteModelPhoto } = createModelService(wardrobeStore);

export async function setModel(filename, sourceId, label) {
  const { image, sourceId: source } = await addModelPhotoBytes(await readFile(filename), label, sourceId);
  return { image, sourceId: source };
}

export async function requestTryOn(input, mutate = mutateCatalog) {
  return mutate(catalog => queueTryOn(catalog,input));
}

// A permanent deletion can remove a fitting request while the worker is active.
export async function changeTryOn(id, change, mutate = mutateCatalog) {
  const removed = new Error('Fitting request was removed');
  try {
    return await mutate(async (catalog, save) => {
      const job = catalog.tryOns?.find(x => x.id === id);
      if (!job) throw removed;
      await change(job, save);
      return job.id;
    });
  } catch (error) {
    if (error !== removed) throw error;
    return null;
  }
}

export async function finishTryOn(id, bytes, store = wardrobeStore) {
  return changeTryOn(id, async (job, save) => {
    if (job.status !== 'running') throw new Error('Request is not running');
    const asset = await importAssetBytes(bytes, save);
    job.image = asset.image; job.status = 'complete'; job.completedAt = new Date().toISOString(); delete job.error;
  }, store.mutateCatalog);
}
