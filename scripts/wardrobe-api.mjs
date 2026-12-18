import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { acquire } from './lock.mjs';
import { requestOrigin } from './access-policy.mjs';
import { deleteItem, deleteLook, deleteTryOn, updateItem, saveLook } from './catalog.mjs';
import { exploreAssets } from './explore-domain.mjs';
import { createExtractionService } from './extraction-service.mjs';
import { assetPattern, fittingAssets } from './fitting-domain.mjs';
import { readAsset } from './fitting-generation.mjs';
import { catalogProgress } from './fitting-progress.mjs';
import { createModelService, requestTryOn } from './fitting-service.mjs';
import { startFittingWorker } from './fitting-worker.mjs';
import { MAX_BYTES } from './image-ingest.mjs';
import { fetchOnlineGarmentSource } from './online-source.mjs';
import { wardrobeStore } from './store.mjs';
import { createTemporaryStore } from './temporary-store.mjs';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const tooLarge = () => httpError(413, 'Request too large');

export async function readBinaryBody(req, maxBytes = MAX_BYTES) {
  const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
    throw httpError(415, 'Use PNG, JPEG or WebP.');
  }
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit = 10000) {
  if (req.headers['content-type'] !== 'application/json') throw httpError(403, 'Invalid request');
  req.setEncoding('utf8');
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw tooLarge();
  }
  try {
    const input = JSON.parse(body || '{}');
    if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  } catch { /* Report a generic client error. */ }
  throw httpError(400, 'Invalid request body.');
}

function binary(bytes, name) {
  const ext = name.split('.').pop();
  return { bytes, type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) };
}

async function catalogAsset(store, pathname) {
  if (!assetPattern.test(pathname)) throw httpError(404, 'Not found');
  const catalog = await store.readCatalog();
  const assets = [...fittingAssets(catalog), ...exploreAssets(catalog)];
  const records = [...catalog.sources, ...catalog.items, ...catalog.looks];
  if (!assets.includes(pathname) && !records.some(x => x.image === pathname || x.modeledImage === pathname || x.thumbnail === pathname)) {
    throw httpError(404, 'Not found');
  }
  return binary(await readAsset(pathname, store.readEncrypted), pathname);
}

function route(method, template, run, parse = method === 'GET' ? null : readJson) {
  const pattern = template.replace(/:(\w+)/g, '(?<$1>[^/]+)');
  return { method, pattern: new RegExp('^/api/' + pattern + '$'), run, parse };
}

function catalogRoutes(store, startWorker) {
  const { readCatalog, mutateCatalog, backupDeletedItem } = store;
  const models = createModelService(store);
  const edit = change => mutateCatalog(catalog => { change(catalog); return catalog; });
  const removals = { items: deleteItem, looks: deleteLook, 'try-ons': deleteTryOn };
  return [
    route('GET', 'catalog', async () => catalogProgress(await readCatalog())),
    route('GET', 'assets/:name', ({ url }) => catalogAsset(store, url.pathname)),
    route('GET', 'import/wardrobe', async () => (await readCatalog()).items.filter(item => !item.archived)),
    route('POST', 'try-ons', async ({ input }) => {
      const job = await requestTryOn(input, mutateCatalog);
      startWorker();
      return { requestId: job.id, catalog: catalogProgress(await readCatalog()) };
    }),
    route('PATCH', 'items/:id', ({ id, input }) => edit(c => updateItem(c, id, input))),
    route('PUT', 'looks', ({ input }) => edit(c => saveLook(c, input))),
    ...Object.entries(removals).map(([name, remove]) =>
      route('DELETE', name + '/:id', async ({ id, input }) =>
        catalogProgress(await mutateCatalog(c => remove(c, id, input, backupDeletedItem))))),
    route('POST', 'models', async ({ input, url, headers }) => {
      const raw = headers['x-model-label'];
      const label = raw === undefined ? undefined : decodeURIComponent(raw);
      const photo = await models.addModelPhotoBytes(input, label, null, url.searchParams.get('activate') !== 'false');
      return { photo, catalog: await readCatalog() };
    }, readBinaryBody),
    route('PUT', 'models/active', ({ input }) => models.activateModelPhoto(input.modelId ?? input.id, input.revision)),
    route('PATCH', 'models/:id', ({ id, input }) => models.renameModelPhoto(id, input.label, input.revision)),
    route('DELETE', 'models/:id', ({ id, input }) => models.deleteModelPhoto(id, input.revision)),
  ];
}

function temporaryRoutes(temp, fetcher) {
  return [
    route('POST', 'temporary/session', () => temp.createTemporarySession()),
    route('DELETE', 'temporary/session', ({ token }) => temp.clearTemporarySession(token)),
    route('POST', 'temporary/images', ({ token, input }) => temp.addTemporaryPiece(token, input), readBinaryBody),
    route('POST', 'temporary/links', async ({ token, input }) => {
      temp.getTemporaryState(token);
      const source = await fetcher(input.url);
      return temp.addTemporaryPiece(token, source.bytes, source);
    }),
    route('PATCH', 'temporary/pieces/:id', ({ token, id, input }) => temp.updateTemporaryPiece(token, id, input)),
    route('DELETE', 'temporary/pieces/:id', ({ token, id }) => temp.dismissTemporaryPiece(token, id)),
    route('POST', 'temporary/try-ons', ({ token, input }) => temp.queueTemporaryTryOn(token, input)),
    route('GET', 'temporary/state', ({ token }) => temp.getTemporaryState(token)),
    route('GET', 'temporary/assets/:assetId', async ({ token, assetId }) =>
      binary(await temp.readTemporaryAsset(token, assetId), assetId)),
    route('POST', 'temporary/pieces/:id/save', ({ token, id, input }) =>
      temp.promoteTemporaryPiece(token, id, input.metadata ?? input)),
  ];
}

function extractionRoutes(service) {
  return [
    route('POST', 'extractions', () => service.createSession()),
    route('POST', 'extractions/current/photos', ({ token, input }) => service.addPhoto(token, input), readBinaryBody),
    route('POST', 'extractions/current/run', ({ token }) => service.startExtraction(token)),
    route('GET', 'extractions/current', ({ token }) => service.getSession(token)),
    route('GET', 'extractions/assets/:assetId', async ({ token, assetId }) =>
      binary(await service.readExtractionAsset(token, assetId), assetId)),
    // Six photos can yield up to 120 edited cutouts, including escaped names.
    route('POST', 'extractions/current/commit', ({ token, input }) => service.commitSession(token, input.selectedItems),
      req => readJson(req, 128 * 1024)),
    route('DELETE', 'extractions/current', ({ token }) => service.discardSession(token)),
  ];
}

function sendError(res, error, method) {
  if (error.code?.startsWith('ONLINE_')) {
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(422);
    return res.end(JSON.stringify({ code: error.code, error: error.message }));
  }
  const status = {
    ITEM_NOT_FOUND: 404, INVALID_ITEM_NAME: 400, INVALID_IMAGE: 400,
    TRY_ON_ACTIVE: 409, CATALOG_BUSY: 409, CATALOG_CHANGED: 409,
  }[error.code] || error.status;
  if (status && Number.isInteger(status)) {
    res.writeHead(status);
    return res.end(error.message);
  }
  if (error.code || method === 'GET' || method === 'DELETE') {
    res.writeHead(503);
    return res.end('Wardrobe storage is unavailable. Reload to check the catalog.');
  }
  res.writeHead(409);
  res.end('Could not complete this request. Check the selection and refresh.');
}

let uploads = 0;
async function dispatch(routes, req, url) {
  const match = routes.find(route => route.method === req.method && route.pattern.test(url.pathname));
  if (!match) throw httpError(routes.some(route => route.pattern.test(url.pathname)) ? 405 : 404, 'Not found');
  const params = match.pattern.exec(url.pathname).groups ?? {};
  try {
    for (const key of Object.keys(params)) params[key] = decodeURIComponent(params[key]);
  } catch { throw httpError(400, 'Invalid record ID.'); }
  const headers = req.headers;
  const token = headers['x-session-token'];
  const upload = match.parse === readBinaryBody || url.pathname === '/api/temporary/links';
  if (upload && uploads >= 4) throw httpError(429, 'Too many uploads');
  if (upload) uploads++;
  try {
    const input = await match.parse?.(req);
    return await match.run({ input, token, headers, url, ...params });
  } finally { if (upload) uploads--; }
}

export function wardrobeApi(remoteOrigin, store = wardrobeStore, startWorker = store === wardrobeStore ? startFittingWorker : () => {}, options = {}) {
  const temp = createTemporaryStore({ ...options, store });
  const extractions = createExtractionService({ ...options, store });
  const routes = [
    ...catalogRoutes(store, startWorker),
    ...temporaryRoutes(temp, options.fetcher ?? fetchOnlineGarmentSource),
    ...extractionRoutes(extractions),
  ];
  async function attach(server) {
    await mkdir(store.root, { recursive: true, mode: 0o700 });
    const lock = await acquire(path.join(store.root, 'service.lock'));
    if (!lock) throw new Error('Another Wardrobe service owns this data directory');
    try {
      await store.readCatalog();
      await Promise.all([temp.wipeEphemeralRoot(), extractions.initialize()]);
      startWorker();
    } catch (error) {
      await lock.release();
      throw error;
    }
    server.httpServer?.once('close', () => lock.release().catch(() => {}));
    server.middlewares.use(async (req, res, next) => {
      let url;
      try { url = new URL(req.url, 'http://localhost'); }
      catch { res.writeHead(400); return res.end('Invalid URL'); }
      if (!url.pathname.startsWith('/api/')) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      try {
        const origin = requestOrigin(req.headers, remoteOrigin, req.socket?.remoteAddress);
        if (!origin || (req.method !== 'GET' && req.headers.origin !== origin)) throw httpError(403, 'Private access only');
        const result = await dispatch(routes, req, url);
        if (Buffer.isBuffer(result?.bytes)) {
          res.setHeader('Content-Type', result.type);
          return res.end(result.bytes);
        }
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(result ?? { ok: true }));
      } catch (error) { return sendError(res, error, req.method); }
    });
  }
  return { name: 'wardrobe-api', configureServer: attach, configurePreviewServer: attach };
}

export default wardrobeApi;
