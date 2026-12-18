import { importExplore, removeExplore } from './explore-service.mjs';
import { migrateModelPhotos } from './migrations/004-model-photos.mjs';
import { setModel, addModelPhotoBytes } from './fitting-service.mjs';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { addSource, addItem, replaceItemImage } from './catalog.mjs';
import { mutateCatalog, readCatalog, readEncrypted } from './store.mjs';
import { verifyRecovery, restorePrevious, recoverMissingCatalog } from './recovery.mjs';

const [command, arg, ...args] = process.argv.slice(2);
const [sourceId, label] = args;
try {
  if (command === 'import-explore') {
    console.log(JSON.stringify(await importExplore(arg)));
  } else if (command === 'rollback-explore') {
    console.log(JSON.stringify(await removeExplore(Number(arg))));
  } else if (command === 'migrate-v4') {
    const catalog = await mutateCatalog(migrateModelPhotos);
    console.log(JSON.stringify({ schemaVersion: catalog.schemaVersion, revision: catalog.revision }));
  } else if (command === 'add-model') {
    console.log(JSON.stringify(await addModelPhotoBytes(await readFile(arg), ...args.slice(0, 2))));
  } else if (command === 'set-model') {
    console.log(JSON.stringify(await setModel(arg, sourceId, label)));
  } else if (command === 'import-sources') {
    const files = (await readdir(arg, { withFileTypes: true })).filter(x => x.isFile() && /\.(png|jpe?g|webp)$/i.test(x.name));
    for (const file of files) await addSource(path.join(arg, file.name));
    console.log(JSON.stringify({ imported: files.length, sources: (await readCatalog()).sources.length }));
  } else if (command === 'add-item') {
    let input = '';
    for await (const chunk of process.stdin) { input += chunk; if (input.length > 10000) throw new Error('Metadata too large'); }
    const id = await addItem(arg, JSON.parse(input), sourceId);
    console.log(JSON.stringify({ id }));
  } else if (command === 'replace-image') {
    console.log(JSON.stringify({ id: await replaceItemImage(arg, sourceId) }));
  } else if (command === 'export-review') {
    const catalog = await readCatalog();
    await mkdir(arg, { recursive: true, mode: 0o700 });
    for (const source of catalog.sources) {
      const ext = source.image.split('.').pop();
      await writeFile(path.join(arg, `${source.id}.${ext}`), await readEncrypted(`${source.id}.enc`), { flag: 'wx', mode: 0o600 });
    }
    console.log(JSON.stringify({ exported: catalog.sources.length }));
  } else if (command === 'verify') {
    console.log(JSON.stringify(await verifyRecovery()));
  } else if (command === 'recover-missing') {
    console.log(JSON.stringify(await recoverMissingCatalog()));
  } else if (command === 'restore-previous') {
    console.log(JSON.stringify(await restorePrevious(Number(arg))));
  } else if (command === 'status') {
    const catalog = await readCatalog();
    console.log(JSON.stringify({ revision: catalog.revision, sources: catalog.sources.length, items: catalog.items.length, looks: catalog.looks.length }));
  } else throw new Error('Commands include migrate-v4, add-model IMAGE [LABEL] [SOURCE_ID], import-sources, add-item, export-review and status.');
} catch(error) { console.error(error.message); process.exitCode = 1; }
