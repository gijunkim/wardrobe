import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { progressLines } from './fitting-progress.mjs';
import { MAX_BYTES, validatePng } from './image-ingest.mjs';

export const imageSchema = {
  type: 'object', additionalProperties: false, required: ['imagePath', 'error'],
  properties: { imagePath: { type: 'string' }, error: { type: ['string', 'null'] } },
};

const codexHome = () => process.env.CODEX_HOME || path.join(homedir(), '.codex');
const validThread = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

async function generatedPath(filename, { threadId, home = codexHome() }) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename) ||
      !validThread(threadId)) throw new Error('Unexpected image path');
  const suppliedRoot = path.join(home, 'generated_images', threadId);
  const root = path.join(await realpath(home), 'generated_images', threadId);
  if (![suppliedRoot, root].includes(path.dirname(filename)) || !/\.png$/i.test(filename)) {
    throw new Error('Unexpected image path');
  }
  const resolved = await realpath(filename);
  if (resolved !== path.join(root, path.basename(filename))) throw new Error('Unexpected image path');
  return resolved;
}

export async function validateGeneratedPath(filename, options = {}) {
  if (!Number.isFinite(options.since) || options.since <= 0) throw new Error('Missing generation boundary');
  const imagePath = await generatedPath(filename, options);
  const file = await open(imagePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!Number.isFinite(info.birthtimeMs) || info.birthtimeMs < options.since || info.nlink !== 1) throw new Error('Stale generation result');
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Invalid generated file');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error('Generated file changed');
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('Generated file changed');
    await validatePng(bytes, options);
    return { bytes, imagePath };
  } finally {
    await file.close();
  }
}

// Only remove new PNGs from this run. Other threads and older files are user data.
async function cleanArtifacts({ threadId, since }) {
  if (!validThread(threadId) || !Number.isFinite(since) || since <= 0) return;
  const dir = path.join(await realpath(codexHome()), 'generated_images', threadId);
  if (await realpath(dir).catch(() => null) !== dir) return;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.png$/i.test(entry.name)) continue;
    const resolved = await generatedPath(path.join(dir, entry.name), { threadId }).catch(() => null);
    if (!resolved) continue;
    const info = await stat(resolved).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info?.isFile() && info.nlink === 1 && info.birthtimeMs >= since) await rm(resolved, { force: true });
  }
}

async function checkLogin(executable, env, signal) {
  const { stdout, stderr } = await promisify(execFile)(executable, ['login', 'status'], { env, signal, timeout: 10000 });
  if (!(stdout + stderr).includes('Logged in using ChatGPT')) throw new Error('ChatGPT login required');
}

function execute(executable, args, { env, prompt, timeoutMs, onProcess, onEvent, signal }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, args, { env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let failure;
    function stop(error) {
      failure ??= error;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
    }
    const abort = () => stop(new Error('Generation cancelled'));
    const timer = setTimeout(() => stop(new Error('Generation timed out')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', error => { failure = error; });
    child.stdin.on('error', stop);
    child.stdout.setEncoding('utf8');
    const receive = progressLines(event => {
      try { onEvent(event); } catch (error) { stop(error); }
    });
    child.stdout.on('data', receive);
    child.stdout.once('end', () => receive('\n'));
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure || code !== 0) reject(failure || new Error('Generation failed'));
      else resolve();
    });
    Promise.resolve().then(() => onProcess?.(child)).then(() => child.stdin.end(prompt)).catch(stop);
  });
}

export async function runCodexGeneration({
  workDir, prompt, references = [], reasoning = 'high', outputSchema = imageSchema, expectImage = true,
  transparent = false, minDimension = 512, timeoutMs = 10 * 60 * 1000, onProgress, onProcess, signal,
  ephemeral = false,
}) {
  if (references.length > 5) throw new Error('Too many image references');
  const executable = process.env.WARDROBE_CODEX_BIN || path.join(homedir(), '.local/bin/codex');
  const allowed = ['HOME', 'PATH', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'CODEX_HOME'];
  const env = Object.fromEntries(allowed.filter(key => process.env[key]).map(key => [key, process.env[key]]));
  await checkLogin(executable, env, signal);
  signal?.throwIfAborted();
  if (!ephemeral) await mkdir(workDir, { recursive: true, mode: 0o700 });
  const schema = path.join(workDir, 'result.schema.json');
  const output = path.join(workDir, 'result.json');
  await writeFile(schema, JSON.stringify(outputSchema), { mode: 0o600, flag: 'wx' });
  const args = ['exec', '-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort=' + reasoning,
    '--json', '--ephemeral', '--skip-git-repo-check', '-C', workDir, '-s', 'read-only',
    '--output-schema', schema, '-o', output, ...references.flatMap(file => ['-i', file]), '-'];
  const since = (await stat(schema)).birthtimeMs;
  if (!Number.isFinite(since) || since <= 0) throw new Error('Missing generation boundary');
  let threadId = null, invalidThread = false;
  function onEvent(event) {
    if (event.type === 'thread.started') {
      if (invalidThread || !validThread(event.thread_id) || (threadId && threadId !== event.thread_id)) {
        invalidThread = true;
        threadId = null;
        throw new Error('Invalid generation thread');
      }
      threadId = event.thread_id;
    }
    onProgress?.(event, since);
  }
  try {
    await execute(executable, args, { env, prompt, timeoutMs, onProcess, onEvent, signal });
    const data = JSON.parse(await readFile(output, 'utf8'));
    if (!expectImage) return { data, threadId };
    if (!validThread(threadId)) throw new Error('Missing generation thread');
    if (data.error || !data.imagePath) throw new Error('No generated image returned');
    const verified = await validateGeneratedPath(data.imagePath, { threadId, transparent, minDimension, since });
    return { ...verified, threadId, data };
  } finally {
    if (ephemeral) await cleanArtifacts({ threadId, since });
  }
}
