import { validateExplore } from './explore-domain.mjs';
import { validateFitting } from './fitting-domain.mjs';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { constants, copyFile, link, mkdir, mkdtemp, readFile, open, rename, rm } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { dataRoot, keychainIdentity } from './config.mjs';
import { acquire } from './lock.mjs';
import path from 'node:path';
export { dataRoot };

export function hasEncryptedCatalog(root) {
  try { return readdirSync(root).some(name => name.endsWith('.enc') || name === 'deletion-backups'); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export function createKeyProvider(root, execute = execFileSync, env = process.env) {
  let cached;
  return function storageKey() {
    const { service, account } = keychainIdentity(env);
    if (cached?.service === service && cached.account === account) return cached.key;
    const find = () => execute('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    let value;
    try { value = find(); }
    catch (error) {
      if (error.status !== 44 || hasEncryptedCatalog(root)) throw new Error('Wardrobe Keychain access is unavailable');
      value = randomBytes(32).toString('hex');
      execute('/usr/bin/security', ['-i'], {
        input: `add-generic-password -s ${service} -a ${account} -w ${value}\n`,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      if (find() !== value) throw new Error('Could not initialize Wardrobe storage');
    }
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid storage key');
    cached = { service, account, key: Buffer.from(value, 'hex') };
    return cached.key;
  };
}
export const storageKey = createKeyProvider(dataRoot);
const header = Buffer.from('WDRB1');
const legacy = Buffer.from([73, 82, 73, 83, 49]);

export function seal(bytes, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([header, nonce, cipher.getAuthTag(), ciphertext]);
}
export function unseal(bytes, key) {
  if (bytes.length < 33 || ![header, legacy].some(marker => bytes.subarray(0,5).equals(marker))) throw new Error('Unsupported encrypted file');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(5,17));
  cipher.setAuthTag(bytes.subarray(17,33));
  return Buffer.concat([cipher.update(bytes.subarray(33)), cipher.final()]);
}
export function validateStorageName(name) {
  if (typeof name !== 'string' || !/^(?:[a-f0-9]{64}|catalog|catalog\.previous|review-plan)\.enc$/.test(name)) throw new Error('Invalid storage filename');
}

export function validateCatalog(catalog) {
  if (!catalog || ![1, 2, 3, 4].includes(catalog.schemaVersion) || !Number.isSafeInteger(catalog.revision) || catalog.revision < 0 || !['items', 'sources', 'looks'].every(key => Array.isArray(catalog[key]))) throw new Error('Unsupported or invalid wardrobe schema');
  for (const key of ['items', 'sources', 'looks']) {
    if (catalog[key].some(item => !item || typeof item.id !== 'string') || new Set(catalog[key].map(item => item.id)).size !== catalog[key].length) throw new Error('Invalid catalog identifiers');
  }
  for (const item of catalog.items) if (!catalog.sources.some(source => source.id === item.sourceId)) throw new Error('Missing source reference');
  for (const look of catalog.looks) if (!Array.isArray(look.itemIds) || look.itemIds.some(id => !catalog.items.some(item => item.id === id))) throw new Error('Missing outfit reference');
  if (catalog.schemaVersion >= 3) validateExplore(catalog);
  if (catalog.schemaVersion >= 2) validateFitting(catalog);
  return catalog;
}

async function syncPath(filename) {
  const file = await open(filename, 'r');
  try { await file.sync(); } finally { await file.close(); }
}

export function createCatalogStore(root, keyProvider) {
  async function persist(name, bytes, exclusive = false) {
    validateStorageName(name);
    const asset = /^[a-f0-9]{64}\.enc$/.test(name);
    function verify(data) {
      if (createHash('sha256').update(data).digest('hex') + '.enc' !== name) throw new Error('Asset integrity check failed');
    }
    if (asset) verify(bytes);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const target = path.join(root, name);
    const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(seal(bytes, keyProvider())); await file.sync(); }
      finally { await file.close(); }
      if (asset || exclusive) {
        // Publish a fully flushed inode without replacing a concurrent writer.
        try { await link(temporary, target); }
        catch (error) {
          if (!asset || error.code !== 'EEXIST') throw error;
          verify(await readEncrypted(name));
        }
      } else await rename(temporary, target);
      await syncPath(root);
    } finally { await rm(temporary, { force: true }); }
  }
  async function readEncrypted(name) {
    validateStorageName(name);
    return unseal(await readFile(path.join(root, name)), keyProvider());
  }
  async function readCatalog() {
    try {
      const catalog = JSON.parse((await readEncrypted('catalog.enc')).toString());
      validateCatalog(catalog);
      return catalog;
    } catch(error) {
      if (error.code === 'ENOENT' && hasEncryptedCatalog(root)) {
        throw Object.assign(new Error('Missing primary catalog. Recover the store before continuing.'), { code: 'RECOVERY_REQUIRED' });
      }
      if (error.code === 'ENOENT') return { schemaVersion: 1, revision: 0, items: [], sources: [], looks: [] };
      throw error;
    }
  }

  async function withCatalogLock(task) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const lock = await acquire(path.join(root, 'catalog.lock'));
    if (!lock) throw Object.assign(new Error('Catalog is busy. Retry later.'), { code: 'CATALOG_BUSY' });
    try { return await task(); }
    finally { await lock.release(); }
  }

  function mutateCatalog(change) {
    return withCatalogLock(async () => {
      const catalog = await readCatalog();
      const previous = Buffer.from(JSON.stringify(catalog));
      // Establish a recoverable baseline on first write, after input validation.
      let baseline;
      const initialize = () => baseline ??= hasEncryptedCatalog(root)
        ? Promise.resolve() : persist('catalog.enc', previous, true);
      const result = await change(catalog, async (name, bytes) => {
        await initialize();
        await persist(name, bytes);
      });
      validateCatalog(catalog);
      await initialize();
      await persist('catalog.previous.enc', previous);
      catalog.revision += 1;
      await persist('catalog.enc', Buffer.from(JSON.stringify(catalog)));
      return result;
    });
  }

  // Standalone writes also authenticate under the same exclusive lock.
  function saveEncrypted(name, bytes) {
    return withCatalogLock(async () => {
      validateStorageName(name);
      const catalog = await readCatalog();
      if (name !== 'catalog.enc' && !hasEncryptedCatalog(root)) {
        await persist('catalog.enc', Buffer.from(JSON.stringify(catalog)), true);
      }
      await persist(name, bytes);
    });
  }

  function recoverMissing(verify) {
    return withCatalogLock(async () => {
      const previous = await readEncrypted('catalog.previous.enc');
      const catalog = validateCatalog(JSON.parse(previous));
      await verify(catalog, readEncrypted);
      await persist('catalog.enc', previous, true);
      return { restoredFromRevision: catalog.revision };
    });
  }

  // Called under the catalog lock, after checking the item and revision.
  async function backupDeletedItem(revision, images) {
    const files = new Set();
    for (const image of images) {
      const asset = /^\/api\/assets\/([a-f0-9]{64})\.(?:png|jpg|webp)$/.exec(image);
      if (!asset) throw new Error('Invalid wardrobe image reference');
      files.add(asset[1] + '.enc');
    }
    const backups = path.join(root, 'deletion-backups');
    await mkdir(backups, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const directory = await mkdtemp(path.join(backups, stamp + '-r' + revision + '-'));
    try {
      // Publish catalog.enc only after every encrypted copy has been flushed.
      for (const name of [...files, 'catalog.enc']) {
        const target = path.join(directory, name === 'catalog.enc' ? 'catalog.pending' : name);
        await copyFile(path.join(root, name), target, constants.COPYFILE_EXCL);
        await syncPath(target);
      }
      await rename(path.join(directory, 'catalog.pending'), path.join(directory, 'catalog.enc'));
      await syncPath(directory);
      await syncPath(backups);
      await syncPath(root);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  return { root, readEncrypted, saveEncrypted, readCatalog, mutateCatalog, recoverMissing, backupDeletedItem };
}

export const wardrobeStore = createCatalogStore(dataRoot, storageKey);
export const { readEncrypted, saveEncrypted, readCatalog, mutateCatalog } = wardrobeStore;
