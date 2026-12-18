import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, rm, stat, rename } from 'node:fs/promises';
import path from 'node:path';

function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

const jsonFile = async file => JSON.parse(await readFile(file, 'utf8'));
const remove = directory => rm(directory, { recursive: true, force: true });

export async function acquire(lock) {
  const file = path.join(lock, 'owner.json');
  const token = randomUUID();
  const owner = () => jsonFile(file).catch(() => null);
  async function record(childPid) {
    const pending = path.join(lock, token + '.tmp');
    await writeFile(pending, JSON.stringify({ token, pid: process.pid, timestamp: Date.now(), childPid }), { mode: 0o600 });
    await rename(pending, file);
  }
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const current = await owner();
    if (alive(current?.pid) || alive(current?.childPid)) return;
    const info = await stat(lock).catch(() => null);
    if (!info || !current || !Number.isSafeInteger(current.pid) || current.pid < 1 ||
        !Number.isFinite(current.timestamp) || current.timestamp <= 0 || current.timestamp > Date.now() ||
        typeof current.token !== 'string' || !current.token) return;
    const claim = path.join(lock, 'reclaim');
    try { await writeFile(claim, token, { flag: 'wx', mode: 0o600 }); } catch { return; }
    const latest = await owner();
    const same = (await stat(lock).catch(() => null))?.ino === info.ino;
    if (!same || latest?.token !== current?.token || alive(latest?.pid) || alive(latest?.childPid)) {
      if (await readFile(claim, 'utf8').catch(() => null) === token) await remove(claim);
      return;
    }
    await remove(lock);
    try { await mkdir(lock, { mode: 0o700 }); } catch { return; }
  }
  try { await record(); }
  catch (error) { await remove(lock); throw error; }
  return {
    async track(child) {
      if ((await owner())?.token !== token) throw new Error('Worker lock changed');
      await record(child.pid);
    },
    async release() {
      if ((await owner())?.token === token) await remove(lock);
    },
  };
}

