import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { wardrobeStore } from './store.mjs';
import { sessionVault } from './session-vault.mjs';
import { runCodexGeneration } from './generation-runner.mjs';
import { prepareModelReference, validateAndNormalizeUpload, validatePng } from './image-ingest.mjs';
import { identifiedGarments, identifySchema, importGarment, selectedGarments } from './extraction-domain.mjs';
import { buildExtractPrompt, buildIdentifyPrompt } from './extraction-prompt.mjs';

export function createExtractionService({ store = wardrobeStore, runner = runCodexGeneration, ttlMs } = {}) {
  const vault = sessionVault(store.root, 'extractions', ttlMs);
  const image = assetId => '/api/extractions/assets/' + assetId;

  function getSession(id) {
    const { status, photos, items, expiresAt } = vault.get(id);
    return structuredClone({ id, status, photos, items, expiresAt });
  }

  async function createSession() {
    const session = await vault.create({ status: 'draft', photos: [], items: [] });
    return getSession(session.id);
  }

  async function addPhoto(id, bytes) {
    const session = vault.get(id);
    if (session.status !== 'draft') throw new Error('Extraction already started');
    const upload = await validateAndNormalizeUpload(bytes);
    const assetId = await vault.put(session, upload.bytes, upload.ext);
    if (session.status !== 'draft' || session.photos.some(p => p.id === upload.hash)) {
      await vault.drop(session, assetId);
      if (session.status !== 'draft') throw new Error('Extraction already started');
    } else if (session.photos.length >= 6) {
      await vault.drop(session, assetId);
      throw Object.assign(new Error('Choose up to six photos.'), { status: 400 });
    } else session.photos.push({ id: upload.hash, assetId, image: image(assetId) });
    return getSession(id);
  }

  function generate(session, photo, options) {
    return vault.step(session, async context => {
      const bytes = await vault.read(session.id, photo.assetId);
      const reference = await prepareModelReference(bytes, path.join(context.workDir, 'photo.jpg'));
      return runner({ ...context, references: [reference], ...options });
    });
  }

  async function extract(session, photo, item) {
    item.status = 'running';
    try {
      const options = { prompt: buildExtractPrompt(item), transparent: true, minDimension: 384 };
      const { bytes } = await generate(session, photo, options);
      await validatePng(bytes, options);
      const assetId = await vault.put(session, bytes, 'png');
      Object.assign(item, { status: 'complete', assetId, image: image(assetId) });
    } catch {
      session.controller.signal.throwIfAborted();
      item.status = 'failed';
    }
  }

  async function run(session) {
    for (const photo of session.photos) {
      const { data } = await generate(session, photo, {
        prompt: buildIdentifyPrompt(), expectImage: false, outputSchema: identifySchema,
      });
      const items = identifiedGarments(data).map(metadata => ({
        ...metadata, id: randomUUID(), photoId: photo.id, status: 'queued',
      }));
      session.items.push(...items);
      for (const item of items) await extract(session, photo, item);
    }
    session.status = 'complete';
  }

  function startExtraction(id) {
    const session = vault.get(id);
    if (session.status !== 'draft' || !session.photos.length) throw new Error('Add photos before extraction');
    session.status = 'running';
    void run(session).catch(() => { session.status = 'failed'; });
    return getSession(id);
  }

  async function commitSession(id, selectedItems, mutateCatalog = store.mutateCatalog) {
    const session = vault.get(id);
    if (!['complete', 'failed'].includes(session.status)) throw new Error('Extraction is busy');
    const selected = selectedGarments(session.items, selectedItems);
    const status = session.status;
    session.status = 'committing';
    try {
      const result = await mutateCatalog(async (catalog, save) => {
        const imported = new Map();
        for (const { item, metadata } of selected) {
          const photo = session.photos.find(p => p.id === item.photoId);
          const original = await vault.read(id, photo.assetId);
          const cutout = await vault.read(id, item.assetId);
          const piece = await importGarment(catalog, save, metadata, original, cutout);
          imported.set(piece.id, piece);
        }
        return { items: [...imported.values()], catalog };
      });
      await vault.discard(id);
      return result;
    } catch (error) {
      session.status = status;
      throw error;
    }
  }

  async function discardSession(id) {
    if (vault.get(id).status === 'committing') throw new Error('Commit in progress');
    await vault.discard(id);
  }

  return { initialize: vault.initialize, createSession, addPhoto, startExtraction, getSession,
    discardSession, commitSession, readExtractionAsset: vault.read };
}

export const { createSession, addPhoto, startExtraction, getSession, discardSession, commitSession,
  readExtractionAsset } = createExtractionService();
