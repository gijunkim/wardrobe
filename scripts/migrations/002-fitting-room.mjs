// Applied explicitly by set-model inside mutateCatalog, after an encrypted backup.
export function migrateFitting(catalog) {
  if (catalog.schemaVersion === 1) {
    catalog.schemaVersion = 2;
    catalog.model = null;
    catalog.tryOns = [];
  }
  return catalog;
}
