export function studioInput(source, internalDrag, origin) {
  if (internalDrag || !source) return null;

  // A browser may attach a file alongside the image's source URL.
  const urls = source.getData('text/uri-list').split(/\r?\n/)
    .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const text = source.getData('text/plain').trim();
  for (const value of [...urls, text]) {
    if (value.startsWith('/api/')) return null;
    const base = value.startsWith('//') ? origin : undefined;
    if (URL.canParse(value, base) && new URL(value, base).origin === origin) return null;
  }
  if (source.files.length) return Array.from(source.files);
  const url = urls[0] || text;
  return urls.length <= 1 && /^https:\/\/\S+$/i.test(url) && URL.canParse(url) ? url : null;
}
