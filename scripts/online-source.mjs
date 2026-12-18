import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import sax from 'sax';
import { publicLink } from './explore-domain.mjs';
import { validateAndNormalizeUpload } from './image-ingest.mjs';

const special = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24', '192.52.193.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20',
]) {
  const [address, prefix] = cidr.split('/');
  special.addSubnet(address, Number(prefix), 'ipv' + isIP(address));
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicIp(ip) {
  if (typeof ip !== 'string' || ip.includes('%')) return false;
  if (isIP(ip) === 4) return !special.check(ip, 'ipv4');
  // Only global unicast. This also excludes all mapped, translated and scoped addresses.
  return isIP(ip) === 6 && globalV6.check(ip, 'ipv6') && !special.check(ip, 'ipv6');
}

function failure(code = 'ONLINE_FETCH_BLOCKED') {
  return Object.assign(new Error('Unable to retrieve this product. Try uploading an image.'), { code });
}

function safeUrl(value, base) {
  try {
    if (typeof value !== 'string' || !value.trim()) throw failure();
    const url = new URL(publicLink(new URL(value, base).href));
    if (isIP(url.hostname) || /\.(?:home\.arpa|onion)$/.test(url.hostname)) throw failure();
    url.hash = '';
    return url;
  } catch { throw failure('ONLINE_UNSAFE_URL'); }
}

function productFromJson(text) {
  let root;
  try { root = JSON.parse(text); } catch { return; }
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if ([value['@type']].flat().some(type => typeof type === 'string' && /(?:^|\/)Product$/i.test(type))) return value;
    for (const child of Object.values(value)) if (child && typeof child === 'object') pending.push(child);
  }
}

export function parseProductHtml(html, baseUrl) {
  const parser = sax.parser(false, { lowercase: true });
  const meta = new Map();
  let inTitle = false, inJson = false, title = '', json = '', product;
  parser.onopentag = ({ name, attributes: attrs }) => {
    if (parser.tags.length > 512) throw failure();
    if (name === 'title') inTitle = true;
    if (name === 'script') inJson = /^application\/ld\+json\b/i.test(attrs.type);
    if (name === 'link' && /\bimage_src\b/i.test(attrs.rel) && attrs.href) meta.set('link', attrs.href);
    if (name === 'meta' && attrs.content) {
      const key = (attrs.property || attrs.name || '').toLowerCase();
      if (!meta.has(key)) meta.set(key, attrs.content);
    }
  };
  parser.ontext = text => { if (inTitle) title += text; };
  parser.onscript = text => { if (inJson) json += text; };
  parser.onclosetag = name => {
    if (name === 'title') inTitle = false;
    if (name === 'script' && inJson) {
      product ??= productFromJson(json);
      inJson = false;
      json = '';
    }
  };
  parser.write('<document>').write(html).write('</document>').close();
  const image = [product?.image].flat()[0];
  const candidate = meta.get('og:image') || meta.get('og:image:secure_url') || meta.get('twitter:image') ||
    meta.get('twitter:image:src') || meta.get('link') || image?.url || image?.contentUrl || image;
  const name = meta.get('og:title') || product?.name || meta.get('twitter:title') || title;
  return {
    title: typeof name === 'string' ? name.trim().slice(0, 120) : '',
    imageUrl: candidate ? safeUrl(candidate, baseUrl).href : null,
  };
}

function request(url, options) {
  return new Promise((resolve, reject) => get(url, options, resolve).once('error', reject));
}

async function pinnedRequest(url, options, signal) {
  const answers = await (options.lookup || lookup)(url.hostname, { all: true, verbatim: true });
  if (!answers.length || answers.some(({ address }) => !isPublicIp(address))) throw failure('ONLINE_UNSAFE_URL');
  const { address } = answers[0];
  const family = isIP(address);
  signal.throwIfAborted();
  return (options.request || request)(url, {
    signal, redirect: 'manual', agent: false, servername: url.hostname, rejectUnauthorized: true,
    headers: { Accept: 'text/html,image/jpeg,image/png,image/webp', 'Accept-Encoding': 'identity' },
    family, autoSelectFamily: false,
    lookup(_host, opts, callback) {
      if (opts.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    },
  });
}

async function limitedBody(stream, limit, length) {
  if (Number(length) > limit) throw failure('ONLINE_TOO_LARGE');
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw failure('ONLINE_TOO_LARGE');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function download(url, options, signal) {
  let redirects = 0, sourceUrl, title = '';
  while (true) {
    const response = await pinnedRequest(url, options, signal);
    try {
      const header = key => response.headers.get?.(key) ?? response.headers[key];
      const status = response.statusCode ?? response.status;
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (++redirects > 3) throw failure();
        url = safeUrl(header('location'), url);
        continue;
      }
      if (status !== 200) throw failure();
      const type = header('content-type')?.split(';')[0].trim().toLowerCase();
      const html = !sourceUrl && type === 'text/html';
      if (!html && !['image/png', 'image/jpeg', 'image/webp'].includes(type)) throw failure('ONLINE_NO_IMAGE');
      const bytes = await limitedBody(response.body ?? response, (html ? 1 : 12) * 1024 * 1024, header('content-length'));
      if (!html) {
        await validateAndNormalizeUpload(bytes).catch(() => { throw failure('ONLINE_NO_IMAGE'); });
        return { bytes, title, sourceUrl: sourceUrl || url.href };
      }
      sourceUrl = url.href;
      const product = parseProductHtml(bytes.toString('utf8'), sourceUrl);
      if (!product.imageUrl) throw failure('ONLINE_NO_IMAGE');
      title = product.title;
      url = safeUrl(product.imageUrl);
    } finally {
      response.destroy?.();
      if (response.body && !response.body.locked) await response.body.cancel?.();
    }
  }
}

export async function fetchOnlineGarmentSource(rawUrl, options = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(failure('ONLINE_TIMEOUT')), options.timeoutMs ?? 15000);
  try {
    const timeout = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return await Promise.race([download(safeUrl(rawUrl), options, signal), timeout]);
  } catch (error) {
    if (error.code?.startsWith('ONLINE_')) throw error;
    throw failure();
  } finally { clearTimeout(timer); }
}
