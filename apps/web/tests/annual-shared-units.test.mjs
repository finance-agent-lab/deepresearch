import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const source = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
const phrase =
  '顺丰2024年、2025年合并营业收入分别为284,420,059和308,226,647人民币千元，归母净利润分别为10,170,427和11,117,216人民币千元，扣非归母净利润分别为9,145,506和9,263,786人民币千元';
const values = [
  '284420059千元',
  '308226647千元',
  '10170427千元',
  '11117216千元',
  '9145506千元',
  '9263786千元',
];
const filing = source(
  [
    '[PDF 第 8 页]',
    '顺丰控股股份有限公司2025年年度报告',
    '单位：千元 币种：人民币',
    '项目   2025年   2024年',
    '营业收入   308,226,647   284,420,059',
    '归属于上市公司股东的净利润   11,117,216   10,170,427',
    '归属于上市公司股东的扣除非经常性损益的净利润   9,263,786   9,145,506',
  ].join('\n'),
);
const check = createNumberAudit([filing], '快递', true);
const cited = phrase + '[1]（PDF 第 8 页）。';

test('a denomination at the start of the paragraph does not exempt bare annual pairs from the audit', () => {
  const line =
    '下列数据以**人民币千元**列报：' + cited.replaceAll('人民币千元', '');
  assert.deepEqual(check(line), []);
  assert.deepEqual(check(line.replace('284,420,059', '284,420,058')), [
    '284420058千元',
  ]);
  assert.deepEqual(
    check(line.replace('千元', '万元')),
    values.map((v) => v.replace('千元', '万元')),
  );
  assert.ok(
    check(line.replace('列报：', '列报。\n\n')).some((v) =>
      v.includes('缺少可核验的单位'),
    ),
  );
});

test('a shared postposed RMB scale binds each operand to its own year and financial metric', () => {
  assert.deepEqual(check(cited), []);
  assert.deepEqual(check(cited.replaceAll('和', '人民币千元和')), []);
  assert.deepEqual(
    check(cited.replace('2024年、2025年', '2025年、2024年')),
    values,
  );
  assert.deepEqual(check(cited.replace('284,420,059', '284,420,058')), [
    '284420058千元',
  ]);
  assert.deepEqual(
    check(cited.replace('9,145,506和9,263,786', '9,263,786和9,145,506')),
    values.slice(4).reverse(),
  );
  assert.deepEqual(
    check(cited.replace('归母净利润', '扣非归母净利润')),
    values.slice(2, 4),
  );
  assert.deepEqual(check(cited.replace('人民币千元', '人民币万元')), [
    '284420059万元',
    '308226647万元',
  ]);
  assert.deepEqual(check(cited.replace('059和', '059人民币元和')), [
    '284420059元',
  ]);
  assert.deepEqual(
    check('顺丰2024年合并营业收入为284,420,059人民币千元[1]（PDF 第 8 页）。'),
    [],
  );
  assert.deepEqual(
    check('顺丰2024年合并营业收入为284,420,059人民币元[1]（PDF 第 8 页）。'),
    ['284420059元'],
  );
});

test('a flattened webpage cannot prove the six annual amounts by substring', () => {
  const flat = source(
    '[网页 第 39 段]\n单位：人民币千元2025年2024年本年比上年增减2023年营业收入308,226,647284,420,0598.37%258,409,403归属于上市公司股东的净利润11,117,21610,170,4279.31%8,234,493归属于上市公司股东的扣除非经常性损益的净利润9,263,7869,145,5061.29%7,133,730',
  );
  assert.deepEqual(
    createNumberAudit([flat], '快递', true)(phrase + '[1]。'),
    values,
  );
  assert.deepEqual(check(phrase + '。'), values);
});
