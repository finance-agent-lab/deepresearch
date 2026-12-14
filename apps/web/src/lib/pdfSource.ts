import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList } from 'node:net';
import { hasPdfHeader } from '@vane/pdf';

const maxBytes = 20 * 1024 * 1024;
// Pin each connection to the address checked, including redirect destinations.
const local = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
  ['::', 96],
  ['64:ff9b::', 96],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  local.addSubnet(address, prefix, address.includes(':') ? 'ipv6' : 'ipv4');

export type DownloadedSource = {
  bytes: Buffer;
  contentType: string;
  url: URL;
  pdf: boolean;
};

// Use the same destination checks for pages, PDFs, opaque download URLs
// and every redirect. Browser rendering must never bypass these checks.
export async function downloadSource(
  url: URL,
  signal: AbortSignal,
  maxSize = maxBytes,
  requiredOrigin?: string,
  redirects = 0,
): Promise<DownloadedSource> {
  signal.throwIfAborted();
  if (
    redirects > 5 ||
    (requiredOrigin && requiredOrigin !== url.origin) ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error('Invalid source URL or redirect');
  const { address, family } = await lookup(
    url.hostname.replace(/^\[|\]$/g, ''),
  );
  if (local.check(address, family === 6 ? 'ipv6' : 'ipv4'))
    throw new Error('Private destination');
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        family,
        lookup: (_host, _options, done) => done(null, address, family),
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'text/html,application/pdf,*/*',
          'Accept-Encoding': 'identity',
        },
      },
      resolve,
    ).on('error', reject);
  });
  try {
    if (
      [301, 302, 303, 307, 308].includes(res.statusCode ?? 0) &&
      res.headers.location
    )
      return downloadSource(
        new URL(res.headers.location, url),
        signal,
        maxSize,
        requiredOrigin,
        redirects + 1,
      );
    if (res.statusCode !== 200)
      throw new Error('Source HTTP ' + res.statusCode);
    const contentType = res.headers['content-type'] ?? '';
    const limit = /^text\//i.test(contentType)
      ? Math.min(maxSize, 4 * 1024 * 1024)
      : maxSize;
    let size = 0;
    const parts: Buffer[] = [];
    if (Number(res.headers['content-length']) > limit)
      throw new Error('Source too large');
    for await (const part of res) {
      size += part.length;
      if (size > limit) throw new Error('Source too large');
      parts.push(part);
    }
    const bytes = Buffer.concat(parts);
    const pdf = hasPdfHeader(bytes);
    return { bytes, contentType, url, pdf };
  } finally {
    res.destroy();
  }
}
