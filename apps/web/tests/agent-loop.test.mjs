import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import SessionManager from '../src/lib/session.ts';

const mocks = {
  '@/lib/uploads/store':
    'export default class { constructor(config){this.config=config} async originals(){ throw Error("Unexpected upload query") } }',
  '@/lib/scraper': 'export default {}',
  '@/lib/searxng':
    'export function searchSearxng(){throw Error("Unexpected network call")}',
  './widgets': 'export const WidgetExecutor={executeAll: async()=>[]}',
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(mocks, specifier))
      return next(
        'data:text/javascript,' + encodeURIComponent(mocks[specifier]),
        context,
      );
    if (specifier.startsWith('@/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('.') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/src/lib/agents/search/')
    )
      return next(
        specifier +
          (/\/(actions|researcher)$/.test(specifier) ? '/index.ts' : '.ts'),
        context,
      );
    return next(specifier, context);
  },
});
import { fixtureInput } from './research-fixtures.mjs';
const gatherEvidence = (session, input) =>
  gather(session, fixtureInput(input, { report: false }));
const { gatherEvidence: gather } =
  await import('../src/lib/agents/search/research.ts');
const { ActionRegistry } =
  await import('../src/lib/agents/search/researcher/actions/index.ts');
const { default: UploadStore } = await import('@/lib/uploads/store');
hooks.deregister();

const session = { emitBlock() {} };
const request = (generateText, overrides = {}) => ({
  chatHistory: [],
  followUp: '样本中的季节变化如何解释？',
  config: {
    mode: 'quality',
    sources: ['web'],
    fileIds: [],
    llm: {
      generateText,
      generateObject: async () => ({
        classification: {
          skipSearch: true,
          personalSearch: false,
          academicSearch: false,
          discussionSearch: false,
          showWeatherWidget: false,
          showStockWidget: false,
          showCalculationWidget: false,
        },
        standaloneFollowUp: '样本的季节变化',
      }),
    },
    ...overrides,
  },
});
const call = (id, name, args = {}) => ({ id, name, arguments: args });
const web = (id, q) => call(id, 'web_search', { queries: [q] });
const turn = (...toolCalls) => ({
  toolCalls,
  additionalInfo: { finishReason: 'tool_calls' },
});
const sample = '首轮材料提到了年度样本的季节校正。';
const excerpt = (
  url = 'https://example.org/1',
  content = sample,
  metadata = {},
) => ({
  type: 'search_results',
  results: [
    {
      content,
      metadata: {
        url,
        title: '研究记录',
        evidenceType: 'excerpt',
        ...metadata,
      },
    },
  ],
});
const patch = (t, name, execute) =>
  t.mock.method(ActionRegistry.get(name), 'execute', execute);

test('attachment search uses the selected model and never exposes stored passages to classification or query planning', async (t) => {
  const privateText = '附件中的独有内容仅在回答时读取';
  const input = request(
    async ({ messages, tools }) => {
      assert.ok(!JSON.stringify(messages).includes(privateText));
      if (tools.some((t) => t.name === 'done')) {
        assert.equal(
          JSON.parse(messages.find((m) => m.role === 'tool').content)
            .uploadedPassages,
          2,
        );
        return turn(call('done', 'done'));
      }
      return turn(call('a', 'uploads_search', { queries: ['季节样本'] }));
    },
    { fileIds: ['f'] },
  );
  input.decision = { policy: 'local', requireFiles: true };
  input.followUp = '仅基于附件，检查季节样本';
  input.chatHistory = [{ role: 'assistant', content: privateText }];
  const classify = input.config.llm.generateObject;
  input.config.llm.generateObject = async ({ messages }) => {
    assert.ok(!JSON.stringify(messages).includes(privateText));
    return classify();
  };
  const lookup = t.mock.method(
    UploadStore.prototype,
    'originals',
    async function () {
      assert.deepEqual(this.config, ['f']);
      return ['support', 'conflict'].map((role, index) => ({
        content: privateText + index,
        metadata: {
          url: 'file_id://f',
          fileId: 'f',
          page: index + 1,
          evidenceRole: role,
          evidenceType: 'excerpt',
          retrievalMethod: 'original',
        },
      }));
    },
  );
  const activeSession = new SessionManager();
  const { searchResults } = await gatherEvidence(activeSession, input);
  const steps = activeSession.getAllBlocks()[0].data.subSteps;
  assert.deepEqual(
    steps.map((step) => step.type),
    ['upload_searching', 'upload_search_results'],
  );
  assert.ok(steps[1].elapsedMs >= steps[0].elapsedMs);
  assert.equal(lookup.mock.callCount(), 1);
  assert.deepEqual(
    searchResults.searchFindings.map((s) => s.metadata.evidenceRole),
    ['support', 'conflict'],
  );
  assert.ok(searchResults.searchFindings[1].content.includes(privateText));
});

test('quality mode requires an independent query, shows real excerpts, and corrects repeated searches', async (t) => {
  const calls = [];
  patch(t, 'web_search', async ({ queries }) => {
    calls.push(queries);
    return excerpt(
      'https://example.org/' + calls.length,
      calls.length === 1 ? sample : '年度校正的独立复核结果。',
    );
  });
  let step = 0;
  const input = request(async ({ messages, tools }) => {
    step++;
    assert.equal(
      tools.some((t) => t.name === 'done'),
      step === 4,
    );
    if (step === 1) return turn(web('a', '样本 季节变化'));
    const evidence = messages.find((m) => m.role === 'tool');
    assert.equal(evidence.id, 'a');
    assert.ok(evidence.content.includes(sample));
    if (step === 2) return turn(web('b', '样本 季节变化'));
    if (step === 3) {
      assert.match(JSON.parse(messages.at(-1).content).correction, /repeated/);
      return turn(web('c', '年度校正 对照实验'));
    }
    return turn(call('d', 'done'));
  });
  const { searchResults } = await gatherEvidence(session, input);
  assert.equal(step, 4);
  assert.deepEqual(calls, [['样本 季节变化'], ['年度校正 对照实验']]);
  assert.equal(searchResults.searchFindings.length, 2);
});

test('premature done, empty tool calls and incomplete responses never produce guessed searches', async (t) => {
  const action = patch(t, 'web_search', async () => assert.fail());
  let n = 0;
  await assert.rejects(
    gatherEvidence(
      session,
      request(async () => (++n === 1 ? turn(call('a', 'done')) : turn())),
    ),
    /Invalid research action/,
  );
  assert.equal(n, 2);
  await assert.rejects(
    gatherEvidence(
      session,
      request(async () => ({
        toolCalls: [web('cut', 'sample')],
        additionalInfo: { finishReason: 'length' },
      })),
    ),
    /Incomplete research tool response/,
  );
  assert.equal(action.mock.callCount(), 0);
});

test('snippets alone do not satisfy the evidence requirement or enable done', async (t) => {
  patch(t, 'web_search', async () =>
    excerpt(undefined, 'title only', { evidenceType: 'snippet' }),
  );
  let n = 0;
  const input = request(async ({ tools }) => {
    assert.ok(!tools.some((t) => t.name === 'done'));
    return turn(web(String(++n), '样本 资料 ' + n));
  });
  await assert.rejects(
    gatherEvidence(session, input),
    /No readable research evidence/,
  );
  assert.equal(n, 2);
});

test('a failed tool in a parallel batch propagates even with a valid sibling', async (t) => {
  patch(t, 'web_search', async () => excerpt());
  patch(t, 'uploads_search', async () => {
    throw Error('Attachment lookup unavailable');
  });
  const input = request(
    async () =>
      turn(
        web('a', '样本'),
        call('b', 'uploads_search', { queries: ['本地'] }),
      ),
    { fileIds: ['f'] },
  );
  await assert.rejects(
    gatherEvidence(session, input),
    /Attachment lookup unavailable/,
  );
});

test('local-only file requests need an attachment, offline rewriting does not', async (t) => {
  const input = request(async () => assert.fail());
  input.decision = { policy: 'local', requireFiles: true };
  input.followUp = '仅基于附件，列出季节变化。';
  await assert.rejects(
    gatherEvidence(session, input),
    /No enabled research source/,
  );
  input.decision = { policy: 'local' };
  input.followUp = '不要联网，改写我下面的段落。春天来了。';
  assert.equal((await gatherEvidence(session, input)).searchResults, null);
  input.config.fileIds = ['f'];
  input.decision = { policy: 'local', requireFiles: true };
  input.followUp = '仅基于附件，列出季节变化。';
  patch(t, 'uploads_search', async () =>
    excerpt('file_id://f', sample, { fileId: 'f' }),
  );
  input.config.llm.generateText = async ({ tools }) => {
    const names = tools.map((t) => t.name);
    assert.ok(!names.includes('web_search'));
    return names.includes('done')
      ? turn(call('b', 'done'))
      : turn(call('a', 'uploads_search', { queries: ['季节变化'] }));
  };
  const { searchResults } = await gatherEvidence(session, input);
  assert.equal(searchResults.searchFindings[0].metadata.fileId, 'f');
});

test('a link-only request cannot be silently redirected to another URL', async (t) => {
  const action = patch(t, 'scrape_url', async () => assert.fail());
  const input = request(async ({ tools }) => {
    assert.deepEqual(
      tools.map((t) => t.name),
      ['scrape_url'],
    );
    return turn(
      call('a', 'scrape_url', { urls: ['https://another.example.org'] }),
    );
  });
  input.decision = {
    policy: 'links',
    approvedLinks: ['https://example.org/a'],
  };
  input.followUp = '仅参考以下链接 https://example.org/a';
  await assert.rejects(
    gatherEvidence(session, input),
    /Invalid research action/,
  );
  assert.equal(action.mock.callCount(), 0);
});

const objectives = ['季节变化', '历史均值', '抽样差异', '复核条件'];
const plan = {
  design: {
    question: '季节变化是否源于抽样？',
    scope: '同一组样本',
    method: 'empirical',
    chapters: objectives.map((question) => ({
      question,
      comparison: '前期样本',
      alternative: '抽样偏差',
      evidence: question + '的原始记录',
      query: '样本 校正',
    })),
  },
  topic: '季节变化',
  market: '样本 校正',
  industry: '季节变化 独立对照',
  filings: [],
  checks: [],
  sections: objectives,
  forecastRequested: false,
};
const audit = (quote = sample) => ({
  revisions: [],
  coverage: objectives.map((_, i) => ({
    sectionIndex: i + 1,
    sourceIndex: 1,
    quote,
    gap: '',
  })),
  queries: [],
});

test('explicit deep research uses the planner without relying on a keyword or the classifier', async (t) => {
  patch(t, 'web_search', async () => excerpt());
  const llm = {
    generateObject: async ({ schema }) => {
      assert.ok(!schema.shape.classification);
      return schema.shape.coverage ? audit() : plan;
    },
  };
  const input = request(undefined, { deepResearch: true, llm });
  const { searchResults } = await gatherEvidence(session, input);
  assert.deepEqual(searchResults.report.sections, plan.sections);
});

test('coverage requires a verbatim excerpt and fails after one unsuccessful correction', async (t) => {
  patch(t, 'web_search', async () => excerpt());
  let attempts = 0;
  const llm = {
    generateObject: async ({ schema, messages }) => {
      if (!schema.shape.coverage) return plan;
      if (++attempts === 2) assert.match(messages.at(-1).content, /verifiable/);
      return audit('材料中不存在的另一段引文。');
    },
  };
  await assert.rejects(
    gatherEvidence(session, request(undefined, { deepResearch: true, llm })),
    /Invalid research plan/,
  );
  assert.equal(attempts, 2);
});

test('link-only requests attempt every supplied link before stopping', async (t) => {
  const urls = ['https://example.org/a', 'https://example.org/b'];
  const action = patch(t, 'scrape_url', async ({ urls: [url] }) =>
    excerpt(url),
  );
  let step = 0;
  const input = request(async ({ tools }) => {
    assert.deepEqual(
      tools.map((t) => t.name),
      ['scrape_url'],
    );
    return turn(call(String(step), 'scrape_url', { urls: [urls[step++]] }));
  });
  input.decision = { policy: 'links', approvedLinks: urls };
  input.followUp = '仅参考以下链接 ' + urls.join(' ');
  const { searchResults } = await gatherEvidence(session, input);
  assert.equal(action.mock.callCount(), 2);
  assert.deepEqual(
    searchResults.searchFindings.map((s) => s.metadata.url),
    urls,
  );
});

test('empty deep research retries with a new targeted query before accepting an excerpt', async (t) => {
  const batches = [];
  patch(t, 'web_search', async ({ queries }) => {
    batches.push(queries);
    return batches.length === 1
      ? { type: 'search_results', results: [] }
      : excerpt();
  });
  let reviews = 0;
  const llm = {
    generateObject: async ({ schema, messages }) => {
      if (!schema.shape.coverage) return plan;
      reviews++;
      if (reviews === 3) return audit();
      if (reviews === 2)
        assert.match(messages.at(-1).content, /different targeted query/);
      return {
        revisions: [],
        coverage: objectives.map((_, i) => ({
          sectionIndex: i + 1,
          sourceIndex: 0,
          quote: '',
          gap: '需要原始数据',
        })),
        queries: [reviews === 1 ? plan.market : '2025 季节变化 原始数据'],
      };
    },
  };
  const { searchResults } = await gatherEvidence(
    session,
    request(undefined, { deepResearch: true, llm }),
  );
  assert.deepEqual(batches, [
    [plan.market, plan.industry],
    ['2025 季节变化 原始数据'],
  ]);
  assert.equal(searchResults.searchFindings[0].content, sample);
});

test('a mixed report closes public retrieval before revealing uploaded passages to review', async (t) => {
  const privateText = '样本私有资料中有独立的校正系数。';
  patch(t, 'uploads_search', async () =>
    excerpt('file_id://f', privateText, { fileId: 'f' }),
  );
  const searched = [];
  patch(t, 'web_search', async ({ queries }) => {
    assert.ok(!queries.join(' ').includes(privateText));
    searched.push(queries);
    return excerpt('https://example.org/' + searched.length);
  });
  let reviews = 0;
  const llm = {
    generateObject: async ({ schema, messages }) => {
      if (!schema.shape.coverage) return plan;
      reviews++;
      const text = messages.at(-1).content;
      if (reviews < 3) {
        assert.ok(!text.includes(privateText));
        return { ...audit(), queries: reviews === 1 ? ['样本 实验复核'] : [] };
      }
      assert.ok(text.includes(privateText));
      assert.ok(!schema.shape.queries);
      return { ...audit(privateText), queries: [privateText] };
    },
  };
  const { searchResults } = await gatherEvidence(
    session,
    request(undefined, { deepResearch: true, llm, fileIds: ['f'] }),
  );
  assert.equal(searchResults.searchFindings.length, 3);
  assert.equal(reviews, 3);
  assert.equal(searched.length, 2);
});

test('a mixed agent cannot satisfy the explicit web requirement with attachments or publish their content as query context', async (t) => {
  const privateText = '私有样本的原始数据和专有编码';
  patch(t, 'uploads_search', async () =>
    excerpt('file_id://f', privateText, { fileId: 'f' }),
  );
  const action = patch(t, 'web_search', async () => ({
    type: 'search_results',
    results: [],
  }));
  let step = 0;
  const input = request(
    async ({ messages, tools }) => {
      assert.ok(!JSON.stringify(messages).includes(privateText));
      assert.ok(!tools.some((t) => t.name === 'done'));
      if (++step === 1)
        return turn(call('upload', 'uploads_search', { queries: ['样本'] }));
      return turn(web(String(step), '公开样本 第' + step + '期'));
    },
    { mode: 'speed', fileIds: ['f'] },
  );
  input.decision = { requirePublic: true, requireFiles: true };
  input.followUp = '核对附件并联网查找独立证据';
  await assert.rejects(
    gatherEvidence(session, input),
    /No readable research evidence/,
  );
  assert.equal(action.mock.callCount(), 1);
});

test('wrong tool provenance or an unselected file never enters research', async (t) => {
  patch(t, 'web_search', async () =>
    excerpt('file_id://leak', sample, { fileId: 'leak' }),
  );
  const input = request(async () => turn(web('a', '样本')));
  await assert.rejects(
    gatherEvidence(session, input),
    /Invalid research action/,
  );
  patch(t, 'uploads_search', async () =>
    excerpt('file_id://unselected', sample, { fileId: 'unselected' }),
  );
  const local = request(
    async () => turn(call('a', 'uploads_search', { queries: ['样本'] })),
    { fileIds: ['f'] },
  );
  local.decision = { policy: 'local', requireFiles: true };
  local.followUp = '仅基于附件，研究样本';
  await assert.rejects(
    gatherEvidence(session, local),
    /Invalid research action/,
  );
});

test('a report cannot claim coverage after repeated empty searches or stale proposals', async (t) => {
  const searched = patch(t, 'web_search', async () => ({
    type: 'search_results',
    results: [],
  }));
  let reviews = 0;
  const llm = {
    generateObject: async ({ schema }) => {
      if (!schema.shape.coverage) return plan;
      reviews++;
      if (reviews === 3) assert.ok(!schema.shape.queries);
      return {
        revisions: [],
        coverage: objectives.map((_, i) => ({
          sectionIndex: i + 1,
          sourceIndex: 0,
          quote: '',
          gap: '未发现可核实的样本',
        })),
        queries: ['样本 来源 ' + reviews],
      };
    },
  };
  await assert.rejects(
    gatherEvidence(session, request(undefined, { deepResearch: true, llm })),
    /No readable research evidence/,
  );
  assert.equal(reviews, 3);
  assert.equal(searched.mock.callCount(), 3);
});

test('local report plans cannot use prior file quotes and the terminal audit cannot schedule new searches', async (t) => {
  const privateText = '存储的附件原文仅在最终审查可见。';
  const lookup = patch(t, 'uploads_search', async ({ queries }) => {
    assert.deepEqual(queries, [plan.market, plan.industry]);
    return excerpt('file_id://f', privateText, { fileId: 'f' });
  });
  const llm = {
    generateObject: async ({ messages, schema }) => {
      const text = JSON.stringify(messages);
      if (!schema.shape.coverage) {
        assert.ok(!text.includes(privateText));
        return plan;
      }
      assert.match(messages[0].content, /Never propose or generate searches/);
      assert.ok(!schema.shape.queries);
      assert.ok(text.includes(privateText));
      return { ...audit(privateText), queries: [privateText] };
    },
  };
  const input = request(undefined, { deepResearch: true, llm, fileIds: ['f'] });
  input.decision = { policy: 'local', requireFiles: true };
  input.followUp = '只看附件，分析季节变化。';
  input.chatHistory = [{ role: 'assistant', content: privateText }];
  const { searchResults } = await gatherEvidence(session, input);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(searchResults.searchFindings[0].content, privateText);
});

test('excluded files and a quoted URL stay out of available tools in an open search', async (t) => {
  const urls = [];
  patch(t, 'web_search', async () => {
    const url = 'https://example.org/' + (urls.length + 1);
    urls.push(url);
    return excerpt(url, '年度观测数据' + urls.length);
  });
  const input = request(
    async ({ tools }) => {
      const names = tools.map((t) => t.name);
      assert.ok(
        !names.includes('uploads_search') && !names.includes('scrape_url'),
      );
      return names.includes('done')
        ? turn(call('stop', 'done'))
        : turn(
            web(
              'a' + urls.length,
              urls.length ? '独立评估 观察记录' : '年度 样本数据',
            ),
          );
    },
    { fileIds: ['unrelated'] },
  );
  input.followUp =
    '请公开检索，不要参考附件，也不要打开 https://example.org/skip';
  input.decision = {
    excludeFiles: true,
    requirePublic: true,
    approvedLinks: [],
  };
  const output = await gatherEvidence(session, input);
  assert.ok(output.searchResults.searchFindings.length >= 2);
  assert.deepEqual(input.config.fileIds, ['unrelated']);
});

test('an approved literal link cannot become an unrelated academic search when web access is disabled', async () => {
  const url = 'https://example.org/report';
  const input = request(() => assert.fail('no tools'), {
    sources: ['academic'],
  });
  input.followUp = '阅读这份材料 ' + url;
  input.decision = { policy: 'open', approvedLinks: [url] };
  await assert.rejects(
    gatherEvidence(session, input),
    /No enabled research source/,
  );
});
