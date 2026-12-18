import { PARTS } from '../src/categories.mjs';
import { createHash } from 'node:crypto';
import { migrateExplore } from './migrations/003-explore.mjs';
const imagePattern = /^\/api\/assets\/[a-f0-9]{64}\.(png|jpg|webp)$/;
function text(value, limit, optional = false) {
  if (optional && (value == null || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('Invalid Explore text');
  return value.trim();
}
export function publicLink(value) {
  const url = new URL(text(value, 1500));
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(url.hostname) || /\.(local|localhost|internal)$/i.test(url.hostname)) throw new Error('Use a public HTTPS source link');
  return url.href;
}
function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error('Observation date required');
  return value;
}
function links(value = []) {
  if (!Array.isArray(value) || value.length > 8) throw new Error('Invalid research links');
  return value.map(x => ({ label: text(x.label, 100), url: publicLink(x.url) }));
}
export function recommendation(input) {
  if (!input || !PARTS.includes(input.part) || !imagePattern.test(input.image)) throw new Error('Invalid shopping piece');
  const legacy = Object.hasOwn(input, 'priceKRW') && !Object.hasOwn(input, 'price');
  const price = legacy ? input.priceKRW : input.price ?? null;
  const currency = legacy ? 'KRW' : input.currency ?? null;
  if (price !== null && (!Number.isFinite(price) || price < 0 || price > Number.MAX_SAFE_INTEGER ||
      (legacy && !Number.isSafeInteger(price)) || !currency)) throw new Error('Invalid price');
  if (currency !== null && (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))) throw new Error('Invalid currency');
  const productUrl = publicLink(input.productUrl);
  const variant = text(input.variant, 100);
  return {
    id: createHash('sha256').update(JSON.stringify(['recommendation', productUrl, variant])).digest('hex'),
    brand: text(input.brand, 80), name: text(input.name, 120), variant,
    part: input.part, image: input.image, productUrl,
    location: text(input.location, 160), ...(legacy ? { priceKRW: price } : { price, currency }), checkedAt: date(input.checkedAt),
    why: text(input.why, 700), styling: text(input.styling, 700), catch: text(input.catch, 700),
    material: text(input.material, 400), fit: text(input.fit, 500),
    evidence: text(input.evidence, 700), sources: links(input.sources),
    archived: input.archived === true,
  };
}
export function guide(input) {
  if (input === null) return null;
  if (!input || !Array.isArray(input.stores) || input.stores.length > 15 || !Array.isArray(input.notes) || input.notes.length > 12) throw new Error('Invalid shopping guide');
  return {
    title: text(input.title, 120), intro: text(input.intro, 1200), checkedAt: date(input.checkedAt),
    stores: input.stores.map(x => ({ name: text(x.name, 80), location: text(x.location, 160), purpose: text(x.purpose, 700), caution: text(x.caution, 500), url: publicLink(x.url), optional: x.optional === true })),
    notes: input.notes.map(x => ({ title: text(x.title, 120), body: text(x.body, 1500), sources: links(x.sources) })),
  };
}
export function validateExplore(catalog) {
  if (!Array.isArray(catalog.recommendations) || catalog.recommendations.length > 200) throw new Error('Invalid recommendation collection');
  const ids = new Set(catalog.items.map(x => x.id));
  for (const item of catalog.recommendations) {
    const clean = recommendation(item);
    if (clean.id !== item.id || ids.has(item.id)) throw new Error('Invalid recommendation identity');
    ids.add(item.id);
  }
  guide(catalog.exploreGuide);
}
export function applyExplore(catalog, batch, expectedRevision) {
  if (catalog.revision !== expectedRevision) throw new Error('Catalog changed; refresh before importing');
  if (!batch || !Array.isArray(batch.recommendations) || batch.recommendations.length > 50) throw new Error('Invalid import');
  // Validate the entire proposal before mutating the canonical catalog.
  const incoming = batch.recommendations.map(recommendation);
  if (new Set(incoming.map(x => x.id)).size !== incoming.length) throw new Error('Duplicate shopping piece');
  const nextGuide = guide(batch.guide);
  const next = structuredClone(catalog);
  migrateExplore(next);
  for (const item of incoming) {
    const i = next.recommendations.findIndex(x => x.id === item.id);
    if (i < 0) next.recommendations.push(item); else next.recommendations[i] = item;
  }
  next.exploreGuide = nextGuide;
  validateExplore(next);
  Object.assign(catalog, next);
  return { recommendations: incoming.length, stores: nextGuide?.stores.length || 0 };
}
export function exploreAssets(catalog) { return (catalog.recommendations || []).map(x => x.image); }
