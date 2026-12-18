import { matchesSelection } from './try-on.mjs';
import { isOwnedPiece } from './ownership.mjs';

export function fittingRoomCatalog(catalog) {
  const garments = catalog.items.filter(item => item.generated && isOwnedPiece(item));
  const ids = new Set(garments.map(item => item.id));
  const tryOns = (catalog.tryOns || []).filter(job =>
    job.items.length > 0 && job.items.every(item => ids.has(item.id))
  );
  return { garments, tryOns };
}

export function savedPreview(looks = [], modelImage, chosen, options) {
  return looks.findLast(look => look.status === 'complete' && look.image &&
    matchesSelection(look, modelImage, chosen, options)) || null;
}
