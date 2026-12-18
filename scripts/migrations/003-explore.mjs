import { migrateFitting } from './002-fitting-room.mjs';

// Explicitly applied by the local Explore import command under the catalog lock.
// mutateCatalog preserves the complete prior encrypted revision before committing.
export function migrateExplore(catalog) {
  migrateFitting(catalog);
  if (catalog.schemaVersion === 2) {
    catalog.schemaVersion = 3;
    catalog.recommendations = [];
    catalog.exploreGuide = null;
  }
  return catalog;
}

export function rollbackExplore(catalog) {
  if (catalog.schemaVersion !== 3) return catalog;
  // Keep the newer app if a shopping-piece preview exists; never discard history.
  const ids = new Set(catalog.recommendations.map(x => x.id));
  if (catalog.tryOns.some(job => job.items.some(item => ids.has(item.id)))) throw new Error('Shopping try-ons exist; retain schema 3 to preserve history');
  delete catalog.recommendations;
  delete catalog.exploreGuide;
  catalog.schemaVersion = 2;
  return catalog;
}
