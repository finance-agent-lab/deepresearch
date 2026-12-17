// An explicit, paid test against a local Vane server using synthetic inputs.
// Run in an isolated DATA_DIR with VANE_TRACE=1 on the server for inspection.
import { requestVane } from './client-http.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readChatStream, answerText } from '../src/lib/hooks/chatStream.ts';
import { numericLabels, hasUnlabeledValue } from './vision-checks.mjs';
import { mixedDocument, unlabeledChart } from './visual-fixtures.mjs';

const base = new URL(process.env.VANE_TEST_URL || 'http://127.0.0.1:3000');
assert.ok(
  process.argv.includes('--live') && process.env.OPENAI_CHAT_MODEL,
  'Explicit --live and OPENAI_CHAT_MODEL required',
);
assert.ok(
  base.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname),
  'Use a local instance',
);
const api = async (route, data) => {
  const form = data instanceof FormData;
  return requestVane(base.origin + '/api/' + route, {
    method: data ? 'POST' : 'GET',
    headers: !data || form ? {} : { 'Content-Type': 'application/json' },
    body: form ? data : JSON.stringify(data),
    redirect: 'error',
  });
};
const dir = process.env.VANE_TEST_OUTPUT;
if (dir) await mkdir(dir, { recursive: true });
const save = async (name, value) => {
  if (dir)
    await writeFile(
      join(dir, name),
      typeof value === 'string' || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(value, null, 2),
      { mode: 0o600 },
    );
};
const chatModel = {
  providerId: 'env-openai',
  key: process.env.OPENAI_CHAT_MODEL,
};
assert.equal(
  (await (await api('uploads')).json()).vision,
  true,
  'Configure an official OpenAI vision model on the server',
);
const pdf = mixedDocument();
const png = unlabeledChart();
await save('fixture.pdf', pdf);
await save('unlabeled.png', png);
const form = new FormData();
for (const name of ['unlabeled.png', 'copy.png'])
  form.append('files', new File([png], name, { type: 'image/png' }));
const denied = await api('uploads', form);
assert.equal(denied.status, 422);
form.append('files', new File([pdf], 'mixed.pdf', { type: 'application/pdf' }));
form.set('vision', 'true');
const response = await api('uploads', form);
const uploaded = await response.json();
const traceId = response.headers.get('x-vane-trace-id');
await save('upload.json', { traceId, ...uploaded });
console.log(
  'Upload',
  response.status,
  traceId,
  uploaded.files?.map((f) => f.visual),
);
assert.equal(response.status, 200);
assert.equal(uploaded.files.length, 3);
const mixed = uploaded.files.find((f) => f.fileName === 'mixed.pdf');
assert.equal(mixed.pdf.readablePages, 3);
assert.deepEqual(mixed.visual, { recognized: 2, skipped: 0 });
const ids = { chatId: crypto.randomUUID(), messageId: crypto.randomUUID() };
const prompt =
  '仅基于上传的文件，写一份简短的样本研究报告，最多 450 字（含标题和引文）。第一节按季度列出 North 和 South 的全部用电数据、单位和趋势。第二节核对交付批次、时间、容量及带正负号的变动率。第三节引用两处原生文字中的容量并解释口径差异。图像识别内容标明待核，每一项按编号引注并注明 PDF 物理页码。不做预测和计算，不要图表。';
const res = await api('chat', {
  message: { ...ids, content: prompt },
  files: [mixed.fileId],
  chatModel,
  deepResearch: false,
  optimizationMode: 'balanced',
  sources: [],
});
console.log('Chat', res.status, res.headers.get('x-vane-trace-id'));
assert.equal(res.status, 200);
const blocks = await readChatStream(
  res,
  [],
  () => {},
  () => {},
);
const answer = answerText(blocks);
const sources = blocks.find((b) => b.type === 'source')?.data ?? [];
await save('answer.md', answer);
await save('sources.json', sources);
const report = await api('report', ids);
const bytes = Buffer.from(await report.arrayBuffer());
assert.equal(bytes.toString('ascii', 0, 5), '%PDF-');
await save('report.pdf', bytes);
const history = await (await api('chats/' + ids.chatId)).json();
const files = history.chat.files;
assert.deepEqual(files[0].visual, mixed.visual);
assert.equal(files[0].filePath, undefined);
assert.equal(files[0].contentPath, undefined);
const evidence = sources.map((s) => s.content).join('\n');
const figures = [
  '12.5',
  '21.7',
  '18.1',
  '9.2',
  '13.4',
  '16.8',
  '48.75',
  '51.2',
  '-3.2%',
  '+5%',
  '72.45',
  '38.66',
];
const missing = (text) => {
  const labels = numericLabels(text);
  return figures.filter((n) => !labels.has(n));
};
const summary = {
  sources: sources.length,
  characters: answer.length,
  nonWhitespaceCharacters: Array.from(answer.replace(/\s/g, '')).length,
  extractionMissing: missing(evidence),
  answerMissing: missing(answer),
  pdfBytes: bytes.length,
};
console.log(summary);
await save('checks.json', summary);
// A normal image question takes the tool-calling path, separate from report generation.
const question =
  '仅看附件这张图片，哪一站的柱子最高？能否读出确切数值？请用一句话引用图片、说明待核，无标签时切勿推测数字。';
const follow = await api('chat', {
  message: {
    chatId: ids.chatId,
    messageId: crypto.randomUUID(),
    content: question,
  },
  history: [
    ['user', prompt],
    ['assistant', answer],
  ],
  files: [uploaded.files[0].fileId],
  chatModel,
  deepResearch: false,
  optimizationMode: 'speed',
  sources: [],
});
console.log('Follow-up', follow.status, follow.headers.get('x-vane-trace-id'));
assert.equal(follow.status, 200);
const followBlocks = await readChatStream(
  follow,
  [],
  () => {},
  () => {},
);
const followText = answerText(followBlocks);
const followSources = followBlocks.find((b) => b.type === 'source')?.data ?? [];
await save('follow-up.md', followText);
await save('follow-up-sources.json', followSources);
assert.equal(followSources.length, 1);
assert.equal(followSources[0].metadata.fileId, uploaded.files[0].fileId);
assert.match(followSources[0].content, /视觉识别 待核/);
assert.doesNotMatch(followSources[0].content, /\[PDF 第/);
assert.ok(
  !hasUnlabeledValue(followSources[0].content),
  'Unlabeled chart extraction invented a number',
);
const updated = await (await api('chats/' + ids.chatId)).json();
assert.deepEqual(
  updated.chat.files.map((f) => f.fileId),
  [uploaded.files[0].fileId],
);
assert.match(followText, /Beta/i);
assert.match(followText, /\[1\]/);
assert.ok(
  !hasUnlabeledValue(followText),
  'Unlabeled chart answer invented a number',
);
assert.ok(
  summary.nonWhitespaceCharacters <= 450,
  'Report exceeds the requested 450-character cap',
);
assert.deepEqual(summary.extractionMissing, []);
assert.deepEqual(summary.answerMissing, []);
for (const [series, values] of [
  ['North', [12.5, 21.7, 18.1]],
  ['South', [9.2, 13.4, 16.8]],
]) {
  for (const [i, value] of values.entries()) {
    assert.ok(
      evidence
        .split('\n')
        .some(
          (line) =>
            numericLabels(line).has(String(value)) &&
            [series, 'Q' + (i + 1), 'TWh'].every((field) =>
              line.includes(field),
            ),
        ),
      'Chart label mismatch ' + series + ' Q' + (i + 1),
    );
  }
}
assert.match(answer, /A-317/);
assert.match(answer, /B-080/);
assert.doesNotMatch(answer, /```echart/);
assert.match(answer, /待核/);
assert.match(answer, /TWh/);
assert.match(answer, /MWh/);
assert.match(answer, /\[\d+\]/);
assert.ok(
  sources.some(
    (s) =>
      s.content.includes('[视觉识别 待核]') &&
      s.content.includes('[PDF 第 2 页]'),
  ),
);
assert.ok(
  sources.some(
    (s) => !s.content.includes('待核') && numericLabels(s.content).has('38.66'),
  ),
);
