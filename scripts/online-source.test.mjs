import test from 'node:test';
import assert from 'node:assert/strict';
import { png } from './test-fixtures.mjs';
import { fetchOnlineGarmentSource as fetchSource, isPublicIp, parseProductHtml } from './online-source.mjs';

const url = 'https://shop.example.com/item/42';
const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
const response = (bytes, type = 'text/html') => new Response(bytes, { headers: { 'content-type': type } });
const redirect = location => new Response(null, { status: 302, headers: { location } });

test('only public addresses are accepted, including both edges of CGNAT and mapped forms', () => {
  for (const ip of ['0.0.0.0', '10.0.0.1', '127.0.0.1', '169.254.169.254', '172.31.0.1', '192.168.1.2',
    '100.64.0.0', '100.127.255.255', '192.0.2.1', '198.19.0.2', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fc00::', 'fd7a:115c:a1e0::1', 'fe80::42', 'ff02::1', '2001:db8::1', '2002:7f00:1::',
    '::ffff:127.0.0.1', '::ffff:6440:0001', '64:ff9b::7f00:1', 'bad']) assert.equal(isPublicIp(ip), false, ip);
  for (const ip of ['8.8.8.8', '100.63.255.255', '100.128.0.0', '2606:4700:4700::1111']) assert.ok(isPublicIp(ip), ip);
});

test('unsafe inputs, mixed DNS answers, redirect targets and product images fail before connecting', async () => {
  const unsafe = { code: 'ONLINE_UNSAFE_URL' };
  for (const bad of ['file:///x', 'http://shop.com', 'https://127.1', 'https://[::1]', 'https://8.8.8.8',
    'https://a:b@test.com', 'https://test.com:8443', 'https://a.local', 'https://a.localhost', 'https://a.internal']) {
    await assert.rejects(fetchSource(bad, { lookup: () => assert.fail() }), unsafe);
  }
  const mixed = async () => [...await lookup(), { address: '100.99.0.1' }];
  await assert.rejects(fetchSource(url, { lookup: mixed, request: () => assert.fail() }), unsafe);
  for (const next of [redirect('https://localhost/x'), response('<meta property="og:image" content="https://a.local/p.jpg">')]) {
    await assert.rejects(fetchSource(url, { lookup, request: () => next }), unsafe);
  }
  let calls = 0;
  await assert.rejects(fetchSource(url, { lookup: () => ++calls === 1 ? lookup() : mixed(),
    request: () => redirect('/safe-looking') }), unsafe);
  assert.equal(calls, 2);
});

test('static product parser handles entities, relative paths, JSON-LD graphs and ignores scripts', () => {
  for (const markup of [
    '<meta content="../shirt.png" property="og:image">',
    '<meta name="twitter:image" content="/shirt.png">',
    '<link rel="image_src" href="/shirt.png">',
    '<script type="application/ld+json">{"@graph":[{"@type":"Product","image":[{"url":"/shirt.png"}]}]}</script>',
  ]) {
    const result = parseProductHtml('<title>Blue &amp; Red</title><script>bad()</script>' + markup, url);
    assert.deepEqual(result, { title: 'Blue & Red', imageUrl: 'https://shop.example.com/shirt.png' });
  }
});

test('every hop pins an approved address with verified TLS and no credentials', async () => {
  const bytes = await png('red');
  const urls = [];
  const result = await fetchSource(url, { lookup, request: async (target, options) => {
    urls.push(target.href);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.servername, target.hostname);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.agent, false);
    assert.doesNotMatch(JSON.stringify(options.headers), /cookie|auth/i);
    options.lookup(target.hostname, {}, (error, address, family) => assert.deepEqual([error, address, family], [null, '8.8.8.8', 4]));
    if (urls.length === 1) return redirect('/product');
    if (urls.length === 2) return response('<script type="application/ld+json">{"@type":"Product","name":"Tee","image":"https://cdn.example.com/tee.png"}</script>');
    return response(bytes, 'image/png');
  } });
  assert.deepEqual(urls, [url, 'https://shop.example.com/product', 'https://cdn.example.com/tee.png']);
  assert.deepEqual(result, { bytes, sourceUrl: urls[1], title: 'Tee' });
});

test('enforces redirect, time, HTML and image limits and rejects invalid content', async () => {
  for (const [request, code] of [
    [() => redirect(url), 'ONLINE_FETCH_BLOCKED'],
    [() => response('x'.repeat(1024 * 1024 + 1)), 'ONLINE_TOO_LARGE'],
    [() => response(Buffer.alloc(12 * 1024 * 1024 + 1), 'image/png'), 'ONLINE_TOO_LARGE'],
    [() => response('bad', 'image/jpeg'), 'ONLINE_NO_IMAGE'],
    [() => response('no image'), 'ONLINE_NO_IMAGE'],
  ]) await assert.rejects(fetchSource(url, { request, lookup }), { code });
  await assert.rejects(fetchSource(url, { lookup: () => new Promise(() => {}), timeoutMs: 5 }), { code: 'ONLINE_TIMEOUT' });
});
