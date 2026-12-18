import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { isOwnedPiece } from '../src/ownership.mjs';
import { settings } from '../src/try-on.mjs';
import { validateItem } from './catalog.mjs';
import { garmentSchema, importGarment } from './extraction-domain.mjs';
import { buildIdentifyPrompt } from './extraction-prompt.mjs';
import { resolveModel, snapshotItems } from './fitting-domain.mjs';
import { generateTryOn, readAsset } from './fitting-generation.mjs';
import { runCodexGeneration } from './generation-runner.mjs';
import { prepareGarmentReference, validateAndNormalizeUpload, validatePng } from './image-ingest.mjs';
import { missing, sessionVault } from './session-vault.mjs';
import { wardrobeStore } from './store.mjs';

export function createTemporaryStore({ store = wardrobeStore, runner = runCodexGeneration, ttlMs } = {}) {
  const vault = sessionVault(store.root, 'ephemeral', ttlMs);
  const image = assetId => '/api/temporary/assets/' + assetId;

  async function createTemporarySession() {
    const session = await vault.create({ pieces: [], jobs: [], active: new Map(), saving: new Set() });
    return { sessionToken: session.id, expiresAt: session.expiresAt };
  }

  function getTemporaryState(token) {
    const { pieces, jobs, expiresAt } = vault.get(token);
    return structuredClone({ pieces, tryOns: jobs, expiresAt });
  }

  function find(session, id) {
    const piece = session.pieces.find(piece => piece.id === id);
    if (!piece) throw missing();
    if (session.saving.has(id)) throw new Error('Save in progress');
    return piece;
  }

  async function identify(session, bytes, title) {
    try {
      const { data } = await vault.step(session, async context => {
        const file = await prepareGarmentReference(bytes, path.join(context.workDir, 'piece.png'));
        return runner({ ...context, references: [file], prompt: buildIdentifyPrompt(true),
          reasoning: 'low', outputSchema: garmentSchema, expectImage: false });
      }, 'interactive');
      return validateItem({ ...data, ownership: 'unconfirmed' });
    } catch {
      session.controller.signal.throwIfAborted();
      return validateItem({ name: title?.trim().slice(0, 120) || 'Online piece', part: 'upperbody' });
    }
  }

  async function addTemporaryPiece(token, bytes, { title, sourceUrl } = {}) {
    const session = vault.get(token);
    if (session.pieces.length + session.uploads >= 24) throw new Error('Remove temporary pieces before adding more');
    session.uploads++;
    try { return await addPiece(session, bytes, title, sourceUrl); }
    finally { session.uploads--; }
  }

  async function addPiece(session, bytes, title, sourceUrl) {
    const upload = await validateAndNormalizeUpload(bytes);
    const metadata = await identify(session, upload.bytes, title);
    const assetId = await vault.put(session, upload.bytes, upload.ext);
    const piece = { ...metadata, id: randomUUID(), assetId, image: image(assetId), sourceUrl, generated: true };
    session.pieces.push(piece);
    return structuredClone(piece);
  }

  function updateTemporaryPiece(token, id, changes) {
    const session = vault.get(token);
    const piece = find(session, id);
    const { name = piece.name, part = piece.part } = changes;
    Object.assign(piece, validateItem({ ...piece, name, part }));
    return structuredClone(piece);
  }

  async function render(session, job, controller) {
    const signal = AbortSignal.any([session.controller.signal, controller.signal]);
    const read = url => {
      const piece = session.pieces.find(piece => piece.image === url);
      return piece ? vault.read(session.id, piece.assetId) : readAsset(url, store.readEncrypted);
    };
    try {
      const { bytes } = await vault.step(session, context => {
        job.status = 'running';
        const active = session.active.get(job.id);
        active.workDir = context.workDir;
        return generateTryOn(job, context.workDir, read, runner, context);
      }, 'interactive', signal);
      await validatePng(bytes);
      signal.throwIfAborted();
      const assetId = await vault.put(session, bytes, 'png');
      if (signal.aborted) return await vault.drop(session, assetId);
      Object.assign(job, { status: 'complete', assetId, image: image(assetId) });
    } catch {
      job.status = 'failed';
      job.error = 'Try-on failed. Retry or choose a clearer product image.';
    } finally {
      session.active.delete(job.id);
    }
  }

  async function queueTemporaryTryOn(token, input) {
    const catalog = await loadCatalog(token);
    const session = vault.get(token);
    const closet = catalog.items.filter(piece => piece.generated && isOwnedPiece(piece));
    const items = snapshotItems([...closet, ...session.pieces], input);
    if (!items.some(item => session.pieces.some(piece => piece.id === item.id))) throw new Error('Choose an online piece');
    if (session.active.size >= 5 || session.jobs.length >= 40) throw new Error('Finish pending try-ons first');
    const job = { id: randomUUID(), ...settings(input), modelImage: resolveModel(catalog, input.modelId),
      items, status: 'queued', createdAt: new Date().toISOString() };
    const controller = new AbortController();
    session.jobs.push(job);
    session.active.set(job.id, { controller });
    void render(session, job, controller);
    return structuredClone(job);
  }

  function loadCatalog(token) {
    vault.get(token);
    return store.readCatalog();
  }

  async function removePiece(session, piece) {
    session.pieces = session.pieces.filter(other => piece !== other);
    const related = session.jobs.filter(job => job.items.some(item => item.id === piece.id));
    session.jobs = session.jobs.filter(job => !related.includes(job));
    const cleanup = [vault.drop(session, piece.assetId)];
    for (const job of related) {
      const active = session.active.get(job.id);
      active?.controller.abort();
      if (active?.workDir) cleanup.push(rm(active.workDir, { recursive: true, force: true, maxRetries: 3 }));
      if (job.assetId) cleanup.push(vault.drop(session, job.assetId));
    }
    await Promise.all(cleanup);
  }

  async function dismissTemporaryPiece(token, id) {
    const session = vault.get(token);
    await removePiece(session, find(session, id));
    return getTemporaryState(token);
  }

  async function clearTemporarySession(token) {
    if (vault.get(token).saving.size) throw new Error('Save in progress');
    await vault.discard(token);
  }

  async function promoteTemporaryPiece(token, id, metadata, mutateCatalog = store.mutateCatalog) {
    const session = vault.get(token);
    const piece = find(session, id);
    const item = validateItem({ ...piece, ...metadata, ownership: metadata?.ownership ?? 'owned' });
    session.saving.add(id);
    try {
      const result = await mutateCatalog(async (catalog, save) => {
        const bytes = await vault.read(token, piece.assetId);
        return { item: await importGarment(catalog, save, item, bytes), catalog };
      });
      await removePiece(session, piece);
      return result;
    } finally { session.saving.delete(id); }
  }

  return {
    wipeEphemeralRoot: vault.initialize, createTemporarySession, getTemporaryState, addTemporaryPiece,
    updateTemporaryPiece, queueTemporaryTryOn, readTemporaryAsset: vault.read, dismissTemporaryPiece,
    clearTemporarySession, promoteTemporaryPiece,
  };
}

export const {
  wipeEphemeralRoot, createTemporarySession, getTemporaryState, addTemporaryPiece, updateTemporaryPiece,
  queueTemporaryTryOn, readTemporaryAsset, dismissTemporaryPiece, clearTemporarySession, promoteTemporaryPiece,
} = createTemporaryStore();
