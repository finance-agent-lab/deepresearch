import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const source = (text, metadata = {}) => ({
  content: '[网页 第 2 段]\n' + text,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const trial =
  'Analysis of pre- and post-trial data from 2,896 employees across 141 organizations in six countries shows improvements in well-being—a pattern not observed in 12 control companies.';
const claim =
  '该研究分析了六国141家组织中2,896名员工在六个月不减薪试点前后的数据；12家比较企业没有出现同样的变化模式[1]。';
const audit = (...sources) => createNumberAudit(sources, '每周工作四天', true);
const check = audit(
  source(trial),
  source(
    'The largest study included 141 companies. The researchers launched a study of 2,896 individuals at 141 companies.',
  ),
);

test('a cited study distinguishes employees, organizations and control companies across languages', () => {
  assert.deepEqual(check(claim), []);
  assert.deepEqual(
    check(
      claim
        .replace('2,896名员工', '2896位职工')
        .replace('141家组织', '141家机构')
        .replace('12家比较企业', '对照组有12家公司'),
    ),
    [],
  );
  assert.deepEqual(check('2,896名员工[1]。'), []);
  assert.deepEqual(check('试验覆盖141家公司[2]。'), []);
  assert.deepEqual(check('2,897名员工[1]。'), ['2897名']);
  assert.deepEqual(check('员工样本为2,896名员工[2]。'), ['2896名']);
  for (const bad of [
    claim.replace('2,896名员工', '141名员工'),
    claim.replace('2,896名员工', '12位员工'),
    claim.replace('141家组织', '2,896家组织'),
    claim.replace('141家组织', '141家对照组织'),
    claim.replace('141家组织', '141家企业'),
    claim.replace('12家比较企业', '12家参试企业'),
    claim.replace('12家比较企业', '12家企业'),
    claim.replace('12家比较企业', '12家比较组织'),
    claim.replace('12家比较企业', '12名对照组员工'),
    claim.replace('[1]', '[2]'),
    claim.replace('[1]', ''),
  ])
    assert.ok(check(bad).length, bad);
});

test('directly marked control and participating samples cannot exchange the same count unit', () => {
  const sample = audit(
    source(
      'The trial enrolled 70 participating companies and included 12 control companies.',
    ),
  );
  const text = '试验纳入70家参与企业和12家对照公司[1]。';
  assert.deepEqual(sample(text), []);
  assert.ok(sample(text.replace('70家', '12家')).length);
  assert.ok(sample(text.replace('12家', '70家')).length);
  const pilot = audit(
    source(
      'The pilot, which will last for six months, involves 3,300 workers spanning 70 companies.',
    ),
  );
  assert.deepEqual(pilot('试点涉及3,300名员工和70家企业[1]。'), []);
  assert.ok(pilot('试点涉及70名员工和3,300家企业[1]。').length);
  const native = audit(
    source('试点覆盖61家公司和300名员工，另有12家对照企业。'),
  );
  assert.deepEqual(
    native('试点覆盖61家企业和300名员工，另有12家比较公司[1]。'),
    [],
  );
  assert.ok(
    native('试点覆盖12家公司和300名员工，另有61家比较企业[1]。').length,
  );
});

test('ordinary numbers, unrelated documents, approximate counts and planned cohorts are not study evidence', () => {
  for (const text of [
    '141 organizations, 2,896 employees, 12 control companies.',
    'A study recorded 141, 2,896 and 12.',
    'The company employs 2,896 employees.',
    'A study of about 2,896 employees was conducted.',
    'The planned study included 2,896 employees.',
    'In a pilot, 9 out of 2,896 employees responded.',
    '该项研究覆盖逾2,896名员工。',
    'References: a trial. 2,896 employees were mentioned in another article.',
  ])
    assert.ok(audit(source(text))('研究覆盖2,896名员工[1]。').length, text);
  for (const meta of [
    { evidenceType: 'snippet' },
    { unverified: true },
    { method: 'ocr' },
    { method: 'vision' },
  ])
    assert.ok(audit(source(trial, meta))(claim).length);
  assert.ok(check('集团持有141家企业[1]。').length);
  assert.ok(check('本地销售141台设备，另有12家公司[1]。').length);
});

test('trial participation retains the country qualifier printed with the employer count', () => {
  const evidence =
    '去年6月，61家英国公司的约2900名员工参加了一场四天工作制试验。';
  const line = '英国报道列出61家参试企业，但这是参试总数[1]。';
  const trialAudit = audit(source(evidence));
  assert.deepEqual(trialAudit(line), []);
  for (const bad of [
    line.replace('英国', '美国'),
    line.replace('英国', ''),
    line.replace('参试', '对照'),
    line.replace('61', '62'),
  ])
    assert.ok(trialAudit(bad).length, bad);
  for (const bad of [
    evidence.replace('英国', '上市'),
    evidence.replace('61', '约61'),
    evidence.replace('参加', '计划参加'),
    evidence.replace('试验', '会议'),
  ])
    assert.ok(audit(source(bad))(line).length, bad);
});
