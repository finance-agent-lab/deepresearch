// Submit one prompt to a local Vane instance using the environment provider.
// The CLI never selects another model and never needs the provider key.
import { requestVane } from '../apps/web/tests/client-http.mjs';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readChatStream } from '../apps/web/src/lib/hooks/chatStream.ts';

const model = process.env.OPENAI_CHAT_MODEL;
const base = new URL(process.env.VANE_TEST_URL || 'http://127.0.0.1:3000');
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
  base.username ||
  base.password
)
  throw new Error('Run the trace client on the same host as Vane.');
if (!model || !process.argv[2])
  throw new Error(
    'Set OPENAI_CHAT_MODEL and provide a prompt-only Markdown file.',
  );
const prompt = (await readFile(process.argv[2], 'utf8')).trim();
if (!prompt || /\bsk-[\w-]{8,}|\bBearer\s+\S+|OPENAI_API_KEY\s*=/i.test(prompt))
  throw new Error('Use a nonempty prompt without credentials.');
const options = {
  redirect: 'error',
};
const providers = await requestVane(new URL('/api/providers', base), options);
if (!providers.ok) throw new Error('Local provider list unavailable');
if (providers.headers.get('x-vane-trace-enabled') !== '1')
  throw new Error(
    'Enable VANE_TRACE=1 on the server before starting a logged report.',
  );
const available = (await providers.json()).providers.find(
  (p) => p.id === 'env-openai',
);
if (!available?.chatModels.some((m) => m.key === model))
  throw new Error('Requested OpenAI chat model unavailable.');
const message = {
  chatId: crypto.randomUUID(),
  messageId: crypto.randomUUID(),
  content: prompt,
};
const post = (path, body) =>
  requestVane(new URL(path, base), {
    ...options,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const response = await post('/api/chat', {
  message,
  sources: ['web'],
  optimizationMode: 'quality',
  chatModel: { providerId: available.id, key: model },
  deepResearch: true,
});
const traceId = response.headers.get('x-vane-trace-id');
if (!traceId || !/^[a-f0-9-]{36}$/i.test(traceId)) {
  await response.body?.cancel();
  throw new Error(
    'Missing trace ID. Check VANE_TRACE=1 and the trace directory permissions. HTTP ' +
      response.status,
  );
}
const dir = join(
  process.env.DATA_DIR || process.cwd(),
  'data',
  'traces',
  traceId,
);
console.log('Run directory', dir);
await stat(dir);
const start = Date.now();
const client = {
  model,
  traceId,
  chatId: message.chatId,
  messageId: message.messageId,
  http: response.status,
  events: 0,
};
try {
  await readChatStream(
    response,
    [],
    () => {
      client.events++;
    },
    () => {
      client.researchMs = Date.now() - start;
    },
  );
  const summary = JSON.parse(await readFile(join(dir, 'run.json'), 'utf8'));
  if (summary.status !== 'completed' || summary.writeErrors > 0)
    throw new Error('Trace incomplete. Inspect run.json.');
  console.log('Generation complete', summary);
  const review = spawnSync(
    process.execPath,
    ['scripts/inspect-report.mjs', dir],
    { stdio: 'inherit' },
  );
  client.reviewStatus = review.status;
  const pdf = await post('/api/report', {
    chatId: message.chatId,
    messageId: message.messageId,
  });
  client.pdfStatus = pdf.status;
  if (!pdf.ok) throw new Error('PDF export failed with HTTP ' + pdf.status);
  const bytes = Buffer.from(await pdf.arrayBuffer());
  if (bytes.toString('ascii', 0, 5) !== '%PDF-')
    throw new Error('Unexpected PDF response');
  await writeFile(join(dir, 'report.pdf'), bytes, { mode: 0o600 });
  client.pdfBytes = bytes.length;
  if (review.status !== 0) throw new Error('Review failed.');
} catch (error) {
  client.error = error instanceof Error ? error.message : 'Request failed';
  process.exitCode = 1;
  console.error(client.error);
} finally {
  await writeFile(
    join(dir, 'client.json'),
    JSON.stringify({ ...client, durationMs: Date.now() - start }, null, 2),
    { mode: 0o600 },
  );
}
