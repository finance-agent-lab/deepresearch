import { test } from 'node:test';
import assert from 'node:assert/strict';
const source = (content, extra = {}) => ({
  metadata: {
    evidenceType: 'excerpt',
    url: 'https://example.org/data',
    ...extra,
  },
  content,
});
function filing(year) {
  const old = year === 2025;
  const page = (p, lines) =>
    [
      '[PDF 第 ' + p + ' 页]',
      '样本运输股份有限公司' + year + '年半年度报告',
      ...lines,
    ].join('\n');
  const content = [
    page(8, [
      year +
        '年上半年公司快递业务完成量 ' +
        (old ? '148.63 亿件，同比增长 21.79%' : '162.78 亿件，同比增长 9.52%'),
    ]),
    page(16, [
      '主营业务分行业、分产品、分地区情况',
      '单位：万元   币种：人民币',
      '主营业务分产品情况',
      '分产品  营业收入  营业成本  毛利率（%）  营业收入比上年增减（%）  营业成本比上年增减（%）',
      '国内时效产品   ' +
        (old
          ? '3,226,928.82   /   /   15.84   /   /'
          : '3,489,371.63   3,050,548.47   12.58   8.13   2.62   增加'),
      '国际快递及包裹服务   ' +
        (old
          ? '29,960.64   /   /   -60.39   /   /'
          : '40,437.25   39,748.18   1.70   34.97   37.57   减少'),
      '增值服务   9.00',
    ]),
    ...(old
      ? []
      : [
          page(17, [
            '成本分析表',
            '单位：万元   币种：人民币',
            '成本构成项目  本期金额  本期占总成本比例(%)  上年同期金额  上年同期占总成本比例(%)  本期金额较上年同期变动比例(%)  情况说明',
            '快递行业',
            '揽收及派送服务成本   2,012,028.00   58.81   1,994,324.87   60.81   0.89',
            '运输成本   592,756.83   17.33   554,573.51   16.91   6.89',
            '中心操作成本   425,888.73   12.45   402,846.50   12.28   5.72',
            '面单成本   19,874.92   0.58   20,814.02   0.63   -4.51',
            '国际快递及包裹服务   39,748.18   1.16   28,892.73   0.88   37.57',
          ]),
          page(18, [
            '单票变动分析',
            '单位：元   币种：人民币',
            '项目   本期金额   上期金额   变动比例（%）',
            '单票快递产品收入：   2.17   2.19   -1.04',
            '单票快递产品成本：   1.90   2.02   -5.99',
            '单票揽收及派送服务成本   1.24   1.34   -7.88',
            '单票毛利   0.27   0.17   57.11',
          ]),
        ]),
    page(19, ['注：快递产品包含国内时效产品和国际快递及包裹服务。']),
  ].join('\n\n');
  return source(content, { url: 'https://example.org/' + year + '.pdf' });
}
const a = filing(2025),
  b = filing(2026);
test('independent H1 evaluation requires both periods, true physical pages and the signed stress result', async () => {
  const { evaluateCase } = await import('../../../scripts/evaluate-depth.mjs');
  const papers = [a, b].map((s, i) => ({
    ...s,
    metadata: {
      ...s.metadata,
      url: 'https://static.cninfo.com.cn/finalpage/' + (2025 + i) + '.PDF',
    },
  }));
  const computed = {
    text: '样本运输股份有限公司2025年至2026年上半年同期比较，仅计国内时效产品和国际快递及包裹服务。两项收入与五项成本分别除以件量（万元除以亿件再除以一万），单票收入、成本、揽派成本同比变动依次为-1.04%、-5.99%、-7.88%。单票毛利由约0.1719元变为0.2700元，按未舍入值同比变动57.11%。单票揽派节省占单票净降本的87.44%，分母为全部单票成本降幅对应的金额。若只把本期单票揽派成本固定在上年同期水平，其他本期值不变，单票毛利约为0.1642元，同比变动-4.43%。这是静态情景，无法区分运营效率、加盟结算和产品结构的影响。五项成本与分产品合计相差0.01万元，在披露舍入范围内 [1]（PDF 第 8 页）[1]（PDF 第 16 页）[2]（PDF 第 8 页）[2]（PDF 第 16 页）[2]（PDF 第 17 页）[2]（PDF 第 18 页）[1]（PDF 第 19 页）[2]（PDF 第 19 页）。',
  };
  const prose =
    computed.text + '\n只有取得同区域的加盟商结算条款，才能检验降本能否持续。';
  const check = (text, sources = papers) =>
    evaluateCase('parcel-h1', text, sources).checks;
  assert.ok(Object.values(check(prose)).every((c) => c.passed));
  assert.equal(check(prose, [papers[0], papers[0]]).original.passed, false);
  assert.equal(
    check(prose.replaceAll('PDF 第 8 页', 'PDF 第 1 页')).derivation.passed,
    false,
  );
  assert.equal(check(prose.replace('-4.43%', '+4.43%')).counter.passed, false);
  assert.equal(
    check(prose.replace('87.44%', '87.45%')).derivation.passed,
    false,
  );
  assert.equal(check(prose + '\n证明运营效率提升。').insight.passed, false);
});
