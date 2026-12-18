// Presentation only. Never infer ownership from photos, generated images or tags.
export function ownershipState(item) {
  if (item.ownership === 'owned') return 'owned';
  if (item.ownership === 'no-longer-owned') return 'unowned';
  return 'uncertain';
}

export function isOwnedPiece(item) {
  return !item.archived && ownershipState(item) === 'owned';
}

export function outfitDraft(look) {
  return { ...look, itemIds: [...look.itemIds] };
}

export function ownershipLabel(item) {
  return { owned: 'Owned', unowned: 'No longer owned', uncertain: 'Ownership unconfirmed' }[ownershipState(item)];
}
