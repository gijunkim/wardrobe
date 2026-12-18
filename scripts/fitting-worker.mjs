import { acquire } from './lock.mjs';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { wardrobeStore } from './store.mjs';
import { changeTryOn, finishTryOn } from './fitting-service.mjs';
import { setProgress, clearProgress, consumeProgress } from './fitting-progress.mjs';
import { reconcileInterrupted } from './fitting-recovery.mjs';
import { generateTryOn, cleanReferences, readAsset } from './fitting-generation.mjs';
import { runCodexGeneration, validateGeneratedPath } from './generation-runner.mjs';
import { scheduleGeneration } from './generation-queue.mjs';
export { buildPrompt } from './fitting-prompt.mjs';
export { validateGeneratedPath };

let active;
export function startFittingWorker() {
  if (!active) active = drain().catch(() => {}).finally(() => { active = null; });
  return active;
}

const jsonFile = async file => JSON.parse(await readFile(file, 'utf8'));
const remove = directory => rm(directory, { recursive: true, force: true });

async function retryBusy(task) {
  for (let retry = 0; ; retry++) {
    try { return await task(); }
    catch (error) {
      if (error.code !== 'CATALOG_BUSY' || retry >= 8) throw error;
      await delay(Math.min(1000, 50 * 2 ** retry));
    }
  }
}

async function readResult(directory) {
  const { threadId, since } = await jsonFile(path.join(directory, 'thread.json'));
  const result = await jsonFile(path.join(directory, 'result.json'));
  if (result.error) throw new Error('Generation failed');
  return (await validateGeneratedPath(result.imagePath, { threadId, since })).bytes;
}

async function runJob(job, workDir, lock, store, runner) {
  setProgress(job.id, 'preparing');
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const read = image => readAsset(image, store.readEncrypted);
  return scheduleGeneration(() => generateTryOn(job, workDir, read, runner, {
    onProcess(child) {
      setProgress(job.id, 'connecting');
      return lock.track(child);
    },
    onProgress(event, since) {
      if (event.type === 'thread.started') {
        writeFileSync(path.join(workDir, 'thread.json'), JSON.stringify({ threadId: event.thread_id, since }), { mode: 0o600 });
      }
      consumeProgress(job.id, event);
    },
  }));
}

export async function drain(store = wardrobeStore, runner = runCodexGeneration) {
  const work = path.join(store.root, 'work');
  await mkdir(work, { recursive: true, mode: 0o700 });
  const lock = await acquire(path.join(store.root, 'fitting-worker.lock'));
  if (!lock) return;
  const directory = job => path.join(work, 'tryon-' + job.id);
  const legacy = job => path.join(work, job.id);
  const change = (id, update) => retryBusy(() => changeTryOn(id, update, store.mutateCatalog));
  const complete = (id, bytes) => retryBusy(() => finishTryOn(id, bytes, store));
  const fail = id => change(id, job => {
    if (job.status === 'running') {
      job.status = 'failed';
      job.error = 'The try-on was interrupted. Check Codex sign-in and retry.';
    }
  });
  try {
    const jobs = (await store.readCatalog()).tryOns || [];
    await cleanRemovedWork(work, jobs);
    await reconcileInterrupted(jobs, {
      async readResult(job) {
        const dir = await stat(directory(job)).then(() => directory(job), () => legacy(job));
        await cleanReferences(dir);
        return readResult(dir);
      },
      complete, fail,
      cleanup: job => Promise.all([remove(directory(job)), remove(legacy(job))]),
    });
    while (true) {
      const next = (await store.readCatalog()).tryOns?.find(job => job.status === 'queued');
      if (!next) break;
      const claimed = await change(next.id, job => {
        if (job.status !== 'queued') throw new Error('Request changed');
        job.status = 'running';
        job.attempts++;
      });
      if (!claimed) continue;
      try {
        const { bytes } = await runJob(next, directory(next), lock, store, runner);
        setProgress(next.id, 'saving');
        await complete(next.id, bytes);
      } catch (error) {
        // Keep the scoped result receipt for recovery after prolonged contention.
        if (error.code === 'CATALOG_BUSY') throw error;
        await fail(next.id);
      } finally { clearProgress(next.id); }
      await remove(directory(next));
    }
  } finally { await lock.release(); }
}

export async function cleanRemovedWork(workRoot, jobs) {
  const entries = await readdir(workRoot, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const known = new Set(jobs.map(job => job.id));
  for (const entry of entries) {
    const match = /^(?:tryon-)?([a-f0-9]{64})$/.exec(entry.name);
    if (entry.isDirectory() && match && !known.has(match[1])) await remove(path.join(workRoot, entry.name));
  }
}
