export const CATEGORIES = [
  { id: 'upperbody', label: 'Tops', singular: 'Top' },
  { id: 'wholebody_up', label: 'Layers', singular: 'Layer', optional: true },
  { id: 'lowerbody', label: 'Bottoms', singular: 'Bottom' },
  { id: 'shoes', label: 'Shoes', singular: 'Shoes' },
  { id: 'accessories_up', label: 'Accessories', singular: 'Accessory', optional: true },
];

export const PARTS = CATEGORIES.map(category => category.id);
export const ALL_CATEGORY = { id: 'all', label: 'All' };
export const FILTER_CATEGORIES = [ALL_CATEGORY, ...CATEGORIES];
export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map(category => [category.id, category]));

export function partRank(part) {
  const index = PARTS.indexOf(part);
  return index < 0 ? PARTS.length : index;
}

export function sortPieces(items) {
  return [...items].sort((a, b) => partRank(a.part) - partRank(b.part));
}
