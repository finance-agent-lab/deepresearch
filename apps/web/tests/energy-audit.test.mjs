import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/src/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
hooks.deregister();

test('when requested, citations must cover every assigned report chapter', async () => {
  const { outlineIssues } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const titles = ['全年口径', '产业口径'];
  const review = (s) => outlineIssues(s, titles, titles, undefined, true);
  const report = '## 全年口径\n全年统计[1]。\n## 产业口径\n分产业统计';
  assert.deepEqual(review(report), ['Missing section citation: 产业口径']);
  assert.deepEqual(review(report + '[2]。'), []);
});
