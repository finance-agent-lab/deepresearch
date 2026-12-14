// Loaded ONLY by the separate test process. Production has no endpoint override.
import assert from 'node:assert/strict';
const server = new URL(process.env.SEARXNG_API_URL);
assert.equal(server.hostname, '127.0.0.1');
assert.equal(process.env.OPENAI_API_KEY, 'fixture-only');
const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === server.origin) return original(input, init);
  if (
    url.origin !== 'https://api.openai.com' ||
    !['/v1/chat/completions', '/v1/responses'].includes(url.pathname)
  )
    throw new Error('External request blocked in isolated test');
  const request = new Request(input, init);
  assert.equal(request.headers.get('authorization'), 'Bearer fixture-only');
  return original(new URL(url.pathname, server), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: request.body,
    duplex: 'half',
    redirect: 'error',
    signal: request.signal,
  });
};
