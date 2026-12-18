import { deleteItem, deleteLook, saveLook, updateItem } from './catalog-edits.mjs';

const pieces = [
  ['cream-tee', 'upperbody', 'Heavyweight Cream Tee', '#f2ede4', ['cotton', 'essential', 'minimal']],
  ['oatmeal-knit', 'upperbody', 'Oatmeal Merino Knit', '#d6ccb8', ['merino', 'knitwear', 'fall']],
  ['wool-overshirt', 'wholebody_up', 'Charcoal Wool Overshirt', '#36383b', ['wool', 'outerwear', 'structured']],
  ['trench-coat', 'wholebody_up', 'Khaki Cotton Trench', '#b5a282', ['trench', 'outerwear', 'tailored']],
  ['stone-trousers', 'lowerbody', 'Relaxed Stone Trousers', '#c8bfb0', ['pleated', 'wool', 'tailored']],
  ['suede-loafers', 'shoes', 'Espresso Suede Loafers', '#4a372b', ['suede', 'loafers', 'classic']],
  ['leather-bag', 'accessories_up', 'Grained Leather Crossbody', '#1c1c1c', ['leather', 'bag', 'everyday']],
];

export function demoCatalog() {
  const items = pieces.map(([id, part, name, color, tags, file = id]) => ({
    id, part, name, color, tags: [...tags], image: '/demo/piece-' + file + '.png',
    generated: true, archived: false, ownership: 'owned', sourceId: id,
  }));
  const model = { id: 'front', label: 'Studio Front', image: '/demo/model-front.png' };
  const looks = [
    { id: 'street', name: 'Trench + Knit', itemIds: ['trench-coat', 'oatmeal-knit', 'stone-trousers', 'suede-loafers'] },
    { id: 'studio', name: 'Charcoal + Cream', itemIds: ['wool-overshirt', 'cream-tee', 'stone-trousers', 'suede-loafers'] },
  ];
  const tryOns = looks.map(({ id, itemIds }) => ({
    id, style: id, status: 'complete', modelImage: model.image, image: '/demo/look-' + id + '.png',
    items: itemIds.map(key => ({ ...items.find(piece => piece.id === key) })),
  }));
  return { revision: 0, model, modelPhotos: [model], activeModelId: model.id, items, looks, tryOns };
}

export function createDemoApi() {
  const catalog = demoCatalog();
  return async function request(url, method = 'GET', input = {}) {
    if (url === '/api/catalog' && method === 'GET') return structuredClone(catalog);
    const id = decodeURIComponent(url.split('/').at(-1));
    const action = method + ' ' + url;
    if (input.revision !== undefined && input.revision !== catalog.revision) throw new Error('Catalog changed');
    if (action === 'PUT /api/looks') saveLook(catalog, input);
    else if (action.startsWith('PATCH /api/items/')) updateItem(catalog, id, input);
    else if (action.startsWith('DELETE /api/items/')) await deleteItem(catalog, id, input, () => {});
    else if (action.startsWith('DELETE /api/looks/')) deleteLook(catalog, id, input);
    else if (action.startsWith('DELETE /api/try-ons/')) catalog.tryOns = catalog.tryOns.filter(job => job.id !== id);
    else if (action === 'PATCH /api/models/front') catalog.model.label = input.label.trim();
    else if (action !== 'PUT /api/models/active') throw new Error('Offline demo. Choose a cached photo from Recent Looks.');
    catalog.revision++;
    return structuredClone(catalog);
  };
}
