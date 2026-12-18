import { sortPieces } from './categories.mjs';

// Catalog colors are typically hex swatches. Give each one a searchable family.
const swatches = [
  ['black', 20,20,20], ['charcoal gray grey', 62,62,62], ['gray grey', 128,128,128],
  ['silver gray grey', 190,190,190], ['white', 255,255,255], ['ivory cream white', 249,240,216],
  ['beige tan', 205,183,149], ['taupe brown', 141,122,106], ['brown', 101,63,38],
  ['burgundy red', 114,28,43], ['red', 232,30,35], ['orange', 237,121,33],
  ['yellow', 239,207,46], ['olive green', 105,111,58], ['green', 26,151,56],
  ['teal green', 16,125,129], ['navy blue', 20,37,75], ['blue', 26,91,211],
  ['blue', 0,0,255], ['slate blue gray grey', 97,124,152], ['light blue', 155,202,241],
  ['purple', 129,63,167], ['pink', 230,145,172],
];

function colorFamily(value) {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) return '';
  const [r,g,b] = value.slice(1).match(/../g).map(hex => parseInt(hex, 16));
  let best = Infinity, family = '';
  for (const [label, red, green, blue] of swatches) {
    const distance = (red-r)**2 + (green-g)**2 + (blue-b)**2;
    if (distance < best) { best = distance; family = label; }
  }
  return family;
}

export function filterPieces(items, category, query) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return sortPieces(items.filter(item => {
    if (category !== 'all' && item.part !== category) return false;
    if (!terms[0]) return true;
    const text = [item.name, ...(item.tags || []), item.colorName, item.color, item.secondaryColor,
      colorFamily(item.color), colorFamily(item.secondaryColor)].filter(value => typeof value === 'string').join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  }));
}
