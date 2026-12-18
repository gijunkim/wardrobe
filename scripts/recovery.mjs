import { exploreAssets } from './explore-domain.mjs';
import { fittingAssets } from './fitting-domain.mjs';
import { createHash } from 'node:crypto';
import { readCatalog, readEncrypted, validateCatalog, wardrobeStore } from './store.mjs';

export async function verifyCatalogAssets(catalog, read = readEncrypted) {
  validateCatalog(catalog);
  const paths = new Set([...catalog.sources, ...catalog.items, ...catalog.looks].flatMap(item => [item.image, item.modeledImage, item.thumbnail]).filter(Boolean));
  for (const image of [...fittingAssets(catalog), ...exploreAssets(catalog)]) paths.add(image);
  for (const image of paths) {
    const match = image.match(/^\/api\/assets\/([a-f0-9]{64})\.(png|jpg|webp)$/);
    if (!match) throw new Error('Invalid asset reference');
    const bytes = await read(`${match[1]}.enc`);
    if (createHash('sha256').update(bytes).digest('hex') !== match[1]) throw new Error('Asset integrity check failed');
  }
  return paths.size;
}

export async function verifyRecovery() {
  const current = await readCatalog();
  const previous = validateCatalog(JSON.parse((await readEncrypted('catalog.previous.enc')).toString()));
  const assets = await verifyCatalogAssets(current);
  await verifyCatalogAssets(previous);
  return { revision: current.revision, previousRevision: previous.revision, assets, recoveryVerified: true };
}

export async function restorePrevious(expectedRevision, { mutateCatalog, readEncrypted } = wardrobeStore) {
  if (!Number.isSafeInteger(expectedRevision)) throw new Error('Expected revision required');
  return mutateCatalog(async current => {
    if (current.revision !== expectedRevision) throw new Error('Catalog changed; recovery cancelled');
    const previous = validateCatalog(JSON.parse((await readEncrypted('catalog.previous.enc')).toString()));
    await verifyCatalogAssets(previous, readEncrypted);
    current.schemaVersion = previous.schemaVersion;
    if (previous.schemaVersion >= 2) { current.model = previous.model; current.tryOns = previous.tryOns; }
    else { delete current.model; delete current.tryOns; }
    if (previous.schemaVersion >= 3) { current.recommendations = previous.recommendations; current.exploreGuide = previous.exploreGuide; }
    else { delete current.recommendations; delete current.exploreGuide; }
    if (previous.schemaVersion >= 4) {
      current.modelPhotos = previous.modelPhotos;
      current.activeModelId = previous.activeModelId;
    } else {
      delete current.modelPhotos;
      delete current.activeModelId;
    }
    current.items = previous.items;
    current.sources = previous.sources;
    current.looks = previous.looks;
    // mutateCatalog preserves the pre-recovery state as the next previous revision.
    return { restoredFromRevision: previous.revision };
  });
}

export function recoverMissingCatalog(store = wardrobeStore) {
  return store.recoverMissing(verifyCatalogAssets);
}
