import { readFile } from 'node:fs/promises';
import { importAsset } from './catalog.mjs';
import { mutateCatalog } from './store.mjs';
import { applyExplore } from './explore-domain.mjs';
import { rollbackExplore } from './migrations/003-explore.mjs';

// Local, explicitly invoked import. The web server never fetches a submitted URL.
export async function importExplore(filename) {
  let raw;
  if (filename === '-') {
    const chunks = []; let size = 0;
    for await (const chunk of process.stdin) { size += chunk.length; if (size > 200000) throw new Error('Explore import is too large'); chunks.push(Buffer.from(chunk)); }
    raw = Buffer.concat(chunks);
  } else raw = await readFile(filename);
  if (raw.length > 200000) throw new Error('Explore import is too large');
  const input = JSON.parse(raw);
  if (!Array.isArray(input.recommendations) || input.recommendations.length > 50 || !Number.isSafeInteger(input.revision)) throw new Error('Invalid import');
  return mutateCatalog(async (catalog, save) => {
    // Validate all metadata before writing any assets. Image paths come only from
    // this trusted local command, never from a browser request or a remote fetch.
    const pending = { ...input, recommendations: input.recommendations.map(x => ({ ...x, image: `/api/assets/${'0'.repeat(64)}.png` })) };
    applyExplore(structuredClone(catalog), pending, input.revision);
    const recommendations = [];
    for (const item of input.recommendations) {
      const asset = await importAsset(item.imageFile, save);
      recommendations.push({ ...item, image: asset.image });
    }
    return applyExplore(catalog, { ...input, recommendations }, input.revision);
  });
}
export async function removeExplore(expectedRevision) {
  return mutateCatalog(catalog => {
    if (catalog.revision !== expectedRevision) throw new Error('Catalog changed; rollback cancelled');
    rollbackExplore(catalog);
    return { schemaVersion: catalog.schemaVersion };
  });
}
