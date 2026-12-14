// Node fetch can stop after five minutes without headers or a body chunk,
// even when its AbortSignal allows much longer. Use one absolute deadline
// per Vane API request, including the entire response stream.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { timeouts } from '../src/lib/config/timeouts.ts';

export function timeoutEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) =>
      /^VANE_(PAGE|RENDER|SEARCH|MODEL|VISION|WEB_PDF|UPLOAD_PDF|REPORT)_TIMEOUT_MS$/.test(
        name,
      ),
    ),
  );
}

export function requestTimeout(path, method, env = process.env) {
  const limits = timeouts(env);
  if (/^\/api\/(?:chat|search|report)$/.test(path)) return limits.report;
  if (path === '/api/uploads' && method === 'POST')
    return Math.max(limits.uploadPdf, limits.vision);
  return limits.search;
}

export async function requestVane(input, options = {}) {
  const url = new URL(input);
  const request = new Request(url, options);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const deadline = AbortSignal.timeout(
    requestTimeout(url.pathname, request.method),
  );
  const signal = options.signal
    ? AbortSignal.any([deadline, options.signal])
    : deadline;
  // Let Request encode the multipart boundary together with the form bytes.
  const data = request.body
    ? Buffer.from(await request.arrayBuffer())
    : undefined;
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method: request.method,
        headers: {
          'accept-encoding': 'identity',
          ...Object.fromEntries(request.headers),
        },
        signal,
        agent: false,
      },
      (incoming) => {
        const status = incoming.statusCode;
        if ([301, 302, 303, 307, 308].includes(status)) {
          incoming.destroy();
          reject(new Error('Unexpected redirect from Vane API'));
          return;
        }
        const empty =
          [204, 205, 304].includes(status) || request.method === 'HEAD';
        if (empty) incoming.resume();
        resolve(
          new Response(empty ? null : Readable.toWeb(incoming), {
            status,
            headers: incoming.headers,
          }),
        );
      },
    );
    req.once('error', reject);
    req.end(data);
  });
}
