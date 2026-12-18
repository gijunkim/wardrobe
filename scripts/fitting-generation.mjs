import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { buildPrompt } from './fitting-prompt.mjs';
import { prepareTryOnReferences } from './image-ingest.mjs';
import { assetPattern } from './fitting-domain.mjs';

export function readAsset(image, readEncrypted) {
  if (!assetPattern.test(image)) throw new Error('Invalid image reference');
  return readEncrypted(path.basename(image, path.extname(image)) + '.enc');
}

export async function cleanReferences(directory) {
  const files = await readdir(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  for (const file of files) {
    if (/\.(?:png|jpe?g|webp)$/i.test(file)) await rm(path.join(directory, file), { force: true });
  }
}

export async function generateTryOn(job, workDir, read, runner, options = {}) {
  try {
    const { items, references, compositeSheet } = await prepareTryOnReferences(job, workDir, read);
    const prompt = buildPrompt({ ...job, items }, references, compositeSheet);
    return await runner({ workDir, references, prompt, ...options });
  } finally {
    await cleanReferences(workDir);
  }
}
