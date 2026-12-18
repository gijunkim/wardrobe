export function requestOrigin(headers, remoteOrigin, address) {
  if (address && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return null;
  if (!remoteOrigin && (headers.forwarded || headers['x-forwarded-host'] || headers['x-forwarded-for'])) return null;
  const local = /^(127\.0\.0\.1|localhost):5187$/.test(headers.host || '');
  const remote = remoteOrigin && headers.host === new URL(remoteOrigin).host;
  const expected = remote ? remoteOrigin : local ? `http://${headers.host}` : null;
  return expected && (!headers.origin || headers.origin === expected) ? expected : null;
}
