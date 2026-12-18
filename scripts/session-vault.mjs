import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seal, unseal } from './store.mjs';
import { scheduleGeneration } from './generation-queue.mjs';

const key = randomBytes(32);
const budgets = new Map();
const full = () => Object.assign(new Error('Temporary storage limit reached'), { status: 429 });
const remove = directory => rm(directory, { recursive: true, force: true, maxRetries: 3 });
export const missing = () => Object.assign(new Error('Session or image unavailable'), { code: 'ITEM_NOT_FOUND' });

export function sessionVault(root, namespace, ttlMs = 2 * 60 * 60 * 1000) {
  const sessions = new Map();
  const directory = root && path.join(root, 'work', namespace);

  if (!budgets.has(root)) budgets.set(root, { count: 0, bytes: 0 });
  const budget = budgets.get(root);
  let ready;
  function initialize() {
    if (!directory) return;
    return ready ??= remove(directory);
  }

  function get(id) {
    const session = sessions.get(id);
    if (!session || session.expiresAt <= Date.now()) throw missing();
    return session;
  }

  async function discard(id) {
    const session = sessions.get(id);
    if (!session) throw missing();
    sessions.delete(id);
    clearTimeout(session.timer);
    session.controller.abort();
    await remove(session.dir);
    budget.count--;
    for (const size of session.assets.values()) budget.bytes -= size;
    session.assets.clear();
  }

  async function create(initial) {
    if (!directory) throw new Error('Session storage unavailable');
    if (budget.count >= 16) throw full();
    budget.count++;
    try { return await allocate(initial); }
    catch (error) { budget.count--; throw error; }
  }

  async function allocate(initial) {
    await initialize();
    const id = randomBytes(32).toString('hex');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(path.join(directory, 'session-'));
    const timer = setTimeout(() => discard(id).catch(() => {}), ttlMs);
    timer.unref();
    const session = { ...initial, id, dir, timer, expiresAt: Date.now() + ttlMs,
      controller: new AbortController(), uploads: 0, assets: new Map() };
    sessions.set(id, session);
    return session;
  }

  async function put(session, bytes, ext) {
    get(session.id);
    const id = randomUUID() + '.' + ext;
    const size = bytes.length + 33;
    if (budget.bytes + size > 512 * 1024 * 1024) throw full();
    budget.bytes += size;
    try {
      await writeFile(path.join(session.dir, id + '.enc'), seal(bytes, key), { flag: 'wx', mode: 0o600 });
      get(session.id).assets.set(id, size);
      return id;
    } catch (error) { budget.bytes -= size; throw error; }
  }

  async function read(token, id) {
    const session = get(token);
    if (!session.assets.has(id)) throw missing();
    const encrypted = await readFile(path.join(session.dir, id + '.enc'));
    if (!get(token).assets.has(id)) throw missing();
    return unseal(encrypted, key);
  }

  async function drop(session, id) {
    const size = session.assets.get(id);
    if (!size) return;
    await rm(path.join(session.dir, id + '.enc'), { force: true });
    if (session.assets.delete(id)) budget.bytes -= size;
  }

  function step(session, task, priority = 'background', signal = session.controller.signal) {
    return scheduleGeneration(async () => {
      get(session.id);
      signal.throwIfAborted();
      const workDir = await mkdtemp(path.join(session.dir, 'step-'));
      try {
        signal.throwIfAborted();
        const result = await task({ workDir, signal, ephemeral: true });
        signal.throwIfAborted();
        return result;
      } finally { await remove(workDir); }
    }, priority);
  }

  return { initialize, create, get, put, read, drop, discard, step };
}
