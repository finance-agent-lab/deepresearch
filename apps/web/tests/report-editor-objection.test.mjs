import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';
import { descriptiveClauses } from './research-fixtures.mjs';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/lib/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { reviewManuscript } =
  await import('../src/lib/agents/search/reportEditor.ts');
hooks.deregister();

const reason = '两组可能同受天气变化影响';
const wrong = '可以单独归因于遮阴';
const corrected = '不能单独归因于遮阴';
const challenge = '需要同一风况下的配对观察';
const paragraph = (effect) => reason + '，' + effect + '。' + challenge + '。';

async function review(mode) {
  const sources = ['露天区域午后温度也下降', '遮阴区域午后温度下降'].map(
    (observation) => ({
      content: '现场记录，' + observation + '。',
      metadata: { evidenceType: 'excerpt' },
    }),
  );
  const topics = ['测点布局', '仪器校准', '时段选择', '风向记录', '样本范围', '复测安排'];
  const disputeEffect = mode === 'editable' || mode === 'immutable';
  // List text can carry a chapter's reasoning but is not independently editable.
  let text = [
    '## 降温效果',
    '报告显示两组午后温度均下降[1][2]。',
    (mode === 'editable' ? '' : '- ') +
      paragraph(disputeEffect ? wrong : corrected) +
      (mode === 'quantity' ? '气温相差四度。' : ''),
    ...topics.map((s) => s + '可以忽略。'),
  ].join('\n\n');
  const edits = topics.map((topic, i) => ({
    line: 7 + 2 * i, replacement: topic + '尚需核对。', reason: '保留待核事项',
  }));
  let editor = 0;
  let counters = 0;
  let amounts = 0;
  const saved = [];
  const llm = {
    modelId: 'gpt-4o',
    async generateObject({ schema, messages }) {
      const body = JSON.parse(messages[1].content);
      if (schema.shape.relations) return descriptiveClauses(body);
      if (body.objections) {
        counters++;
        // A later reading could mistakenly approve the same passage.
        const reject = disputeEffect && counters === 1;
        return { reviews: [{
          id: 1, verdict: reject ? 'unsupported' : 'supported',
          relation: 'contradicts', fault: reject ? 'effect' : 'none',
          basis: '露天区域同样降温，不能将降温单独归因于遮阴。',
        }] };
      }
      if (schema.shape.reviews)
        return { reviews: body.targets.map(({ id }) => ({
          id, verdict: 'bounded', evidence: [], basis: '两地均有观测',
          alternative: '共同天气变化', test: '同一时段配对',
        })) };
      if (body.disputedClauses) {
        assert.equal(mode, 'editable');
        assert.deepEqual(body.disputedClauses, [{ line: 5, claim: wrong }]);
        return { edits: [{
          line: 5, replacement: paragraph(corrected), reason: '纠正归因方向',
        }] };
      }
      editor++;
      // Fill the first batch. If open editing is allowed again, offer only
      // an unrelated sixth change while leaving the disputed effect intact.
      const proposed = editor === 1 ? edits.slice(0, 5)
        : editor === 3 && (mode === 'immutable' || mode === 'quantity')
          ? edits.slice(5) : [];
      const judgment = text.includes(wrong) ? wrong : corrected;
      return {
        notes: ['复核降温判断'], blockers: [], edits: proposed,
        evidenceChecks: proposed.length ? [] : sources.map(({ content }, i) => ({
          id: i + 1, line: 3, quote: content, claim: '@c',
        })),
        integration: null, contrast: null,
        chapterChecks: [{
          line: 3, interpretationLine: 5, treatment: 'analysis',
          finding: '两组都有变化', limitation: '缺少隔离试验',
          interpretation: '复核因果解释', argument: { reason, judgment, challenge },
          counterChecks: proposed.length ? [] : [{
            counterIndex: 1, line: 3, quote: sources[0].content,
            disposition: 'accepted', observation: '两组午后温度均下降', reason,
            effect: mode === 'protocol' && editor === 2 ? '错误的摘录位置' : judgment,
          }],
        }],
      };
    },
  };
  const result = await reviewManuscript(
    { config: { llm }, followUp: '能否归因于遮阴？', chatHistory: [] },
    {
      readReport: () => text,
      readGroup: () => text,
      revise(_, next) {
        saved.push(next);
        text = next;
      },
    },
    [['降温效果']], evidenceContext(sources), () => [], [],
    [{
      section: '降温效果', supporting: [], gap: '',
      counter: [{ sourceIndex: 1, quote: sources[0].content }],
    }],
    {}, undefined, sources, [], undefined, '', async () => {}, true,
    undefined, undefined, [], undefined,
    mode === 'quantity'
      ? async () => ++amounts === 1
        ? [{ line: 5, quote: '气温相差四度', reason: '缺少同一时刻的配对数据' }]
        : []
      : undefined,
  );
  return { ...result, editor, counters, amounts, saved };
}

test('an unrelated sixth edit cannot reopen an immutable disputed effect', async () => {
  const { issues, editor, counters, saved } = await review('immutable');
  assert.equal(issues.length, 1);
  assert.match(issues[0], /^第5行，反证原文/);
  assert.equal(editor, 2);
  assert.equal(counters, 1);
  assert.equal(saved.length, 1);
  assert.ok(saved[0].includes(wrong));
  assert.ok(saved[0].includes('复测安排可以忽略。'));
});

test('an immutable quantitative objection also survives an exhausted edit batch', async () => {
  const { issues, editor, amounts, saved } = await review('quantity');
  assert.equal(issues.length, 1);
  assert.match(issues[0], /^第 5 行的数量表述需要修订/);
  assert.equal(editor, 2);
  assert.equal(amounts, 1);
  assert.equal(saved.length, 1);
  assert.ok(saved[0].includes('气温相差四度。'));
});

test('a targeted change to the disputed effect still receives full confirmation', async () => {
  const { issues, editor, counters, saved } = await review('editable');
  assert.deepEqual(issues, []);
  assert.equal(editor, 3);
  assert.equal(counters, 2);
  assert.equal(saved.length, 2);
  assert.equal(saved[1], saved[0].replace(wrong, corrected));
});

test('an incorrect excerpt can be reselected before any substantive objection', async () => {
  const { issues, editor, counters, saved } = await review('protocol');
  assert.deepEqual(issues, []);
  assert.equal(editor, 3);
  assert.equal(counters, 1);
  assert.equal(saved.length, 1);
  assert.ok(saved[0].includes(corrected));
});
