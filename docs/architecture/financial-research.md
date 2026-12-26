# 金融研报如何从来源走到结论

> 本文保留当时的实验结果和实现说明。现行请求解读、原文取证、计算与验收流程见[深研取证、计算与分块验收](deep-research-depth.md)。

2026 年 12 月 18 日复核。基准是输入“中国半导体”后产出的[自动生成稿](../../output/pdf/中国半导体-深度研究实测-20261216.md)和[当时的验收记录](../../output/pdf/中国半导体-深度研究实测-20261216-验收记录.md)。[独立复核版](../../output/pdf/中国半导体-金融研究复核版-20261216.pdf)与[可编辑源稿](../../output/pdf/中国半导体-金融研究复核版-20261216.html)使用同一信息截止日。复核版另查了公开资料，不能拿它代替新版自动生成质量的实测。

## 审稿结论

**原稿在解释口径限制方面有价值，但证据不足以支持“当前全国走势及增长质量”的完整判断。** 原稿正确区分了产量和销量、交易中标和客户验收、公司结果和行业表现。主要问题出在从计划到检索、从原表到正文、从审稿意见到放行决定的三个环节。

| 原稿位置 | 风险与复核结果 | 改动 |
| --- | --- | --- |
| 第 5、7 行，行业总量 | 7 轮 21 条检索词没有针对 2026 年全国集成电路产量的查询。原稿说明材料不足，但[国家统计局 11 月原表](https://www.stats.gov.cn/sj/zxfbhjd/202612/t20261215_1966083.html)在 12 月 15 日已经发布。1-11 月产量 5,508 亿块，同比增长 22.2%。 | 当前行业研究把原计划中的公共总量查询扩展到最近完整月，并保留年度查询。发布日期晚于信息截止日的公开资料在选证前剔除。 |
| 第 5、9 行，统计基准 | 审稿材料有[全年 4,843 亿块、同比增长 10.9%](https://www.stats.gov.cn/sj/zxfb/202601/t20260119_1962329.html)，正文只剩方向。原文引用的二手 2024 年数据约 4,512.2 亿块，[公报](https://www.stats.gov.cn/sj/zxfb/202502/t20250228_1958817.html)为 4,514.2 亿块。规上企业范围有变化，应采用表列可比同比。 | 对已选、且能完整解析的官方统计行，分开检查全年和年内累计。写作、审稿改段和定稿均检查年份、期间、指标、数量、单位、同比方向和来源。 |
| 第 60、102 行，财务比较 | 同业对照和单季、累计比较只剩方向。[中芯国际三季报第 3 页](https://static.cninfo.com.cn/finalpage/2026-11-13/1225669092.PDF#page=3)披露单季营收和经营净现金同比分别为 28.1% 和 23.1%，累计则为 22.4% 和 133.0%。只看累计会高估当季改善。 | 只配对同一来源、同一张表、同页、相同主体和期间列的两项增长率。对已选现金流证据，在有相关引文的中文长稿里补充遗漏的相反关系。补充段须通过独立数字核验，并进入终审。 |
| 第 84 行，需求 | 第 14 号来源原文只有脚本提示和标题，不能佐证手机出货。可核对[中国信通院 2025 年资料](https://gma.caict.ac.cn/plat/news/caict-release-china-mobile-phone-market-analysis-report-december-2025)及[2026 年 10 月报告第 1 页](https://www.caict.ac.cn/kxyj/qwfb/qwsj/202612/P020261203330273713099.pdf#page=1)。 | 现有过滤器已能识别该历史样本。本次扩展到缺查询字段的网页和标题空格变体，定稿和离线复核再次检查全部正文引文。 |
| 第 94、108 行，外推与结论 | 单一企业、机构周报无法证明设备在指定工序形成规模化替代。原稿已披露部分限制，收尾仍偏重单家公司。 | 复核版将五家公司放在同一观察期，单列要核查的客户验收与复购。逐章要求原文定位、判断边界和能改变结论的证据。 |

**影响最大的财务纠偏来自比较基数。** [华虹宏力三季报第 3 页](https://static.cninfo.com.cn/finalpage/2026-11-06/1225659080.PDF#page=3)列出经营净现金上年同期调整前约 13.54 亿元、调整后约 41.99 亿元。[第 4 页](https://static.cninfo.com.cn/finalpage/2026-11-06/1225659080.PDF#page=4)说明发生同一控制下企业合并。用原始元数计算，选错可比数会得到约 445%，按调整后口径是 75.67%。这一例子由复核时人工复算。遇到未支持的多层调整表头，仍应回看原表，不能默认程序已识别所有重述。

## 哪些公开方法值得采用

按发布者身份、原文可查性、输入要求和对本案的适用性筛选。行业执业原则用于确立审阅标准，产品文档和公开工作流提供实现参考。没有可据以评定全球排名的跨平台同口径实测。

| 参考 | 对本项目最有用的做法 | 使用边界 |
| --- | --- | --- |
| [证监会关于研报监管的答复](https://www.csrc.gov.cn/csrc/c101800/c7161954/content.shtml) | 结论要有依据，发布前要有质量控制，分析过程需审慎。 | 用于说明审查思路，不能替代机构合规审查。 |
| [CFA Institute V(A)](https://www.cfainstitute.org/standards/professionals/code-ethics-standards/standards-of-practice-v-a) 和 [V(B)](https://www.cfainstitute.org/standards/professionals/code-ethics-standards/standards-of-practice-v-b) | 审查来源充分性和可信度，区分事实、推断、假设及重要限制。 | 选取一条关键证据不能保证全章语义正确。 |
| [OpenAI Public Equity Investing](https://github.com/openai/plugins/blob/main/plugins/public-equity-investing/README.md)、[证据标准](https://github.com/openai/plugins/blob/main/plugins/public-equity-investing/shared/equity-research-support-standard.md)及[报告审查](https://github.com/openai/plugins/blob/main/plugins/public-equity-investing/skills/deck-report-qc/SKILL.md) | 数据时点、财务口径和未解决的关键缺口影响能否发布。优先借鉴这一层，能直接防止本案中的退化。 | 只采用可在本地验证的规则，未引入投资组合建议和交易执行。 |
| [Anthropic Financial Services 的 Market Researcher 和 Equity Research](https://github.com/anthropics/financial-services)、[首次覆盖工作流](https://github.com/anthropics/financial-services/blob/main/plugins/vertical-plugins/equity-research/skills/initiating-coverage/SKILL.md) | 把研究材料、模型、估值、图表和成稿拆开检查。研究主题决定交付结构。 | 行业研究先核对行业总量与边界。公司首次覆盖才涉及更完整的估值输入。 |
| [LSEG Equity Research](https://github.com/anthropics/financial-services/blob/main/plugins/partner-built/lseg/skills/equity-research/SKILL.md) | 将公告实绩、卖方一致预期、历史价格和宏观变量分开。评价超预期要使用发布前同口径快照。 | 未安装第三方代理，未连接收费数据库。没有历史一致预期就不判断是否超预期。 |

## 新流程如何工作

1. [研究规划](../../apps/web/src/lib/agents/search/financialResearch.ts)按提问和深度研究设计区分行业、公司、业绩、估值与信用。行业优先查分母与供需，公司核对分部、合并和现金，业绩关注单季与累计，估值要求时间点和关键输入，信用关注到期债务与可动用资金。后两项提供取证与审稿指引，不会凭空生成 DCF 或评级。
2. [执行检索](../../apps/web/src/lib/agents/search/reportResearch.ts)从已通过公开查询筛查的关键词派生近期查询。附件限定和指定链接模式不对外扩搜。明确的中英文截止日期约束公开资料，单独提及历史财年仍允许使用次年披露的年报。已覆盖发布日期元数据、统计局和巨潮资讯的特定日期路径。未知日期仍可用于背景，不能证明时效。
3. [原表复核](../../apps/web/src/lib/agents/search/financialReview.ts)与[成稿](../../apps/web/src/lib/agents/search/reportWriter.ts)共享来源编号和物理页。统计基准检查仅支持选作支撑材料、来自统计局的完整配对网页表格。现金流对照要求可解析的原生表格。摘要、截图、无明确列头和缺少单位的表格不能补造数字。
4. [终审](../../apps/web/src/lib/agents/search/reportEditor.ts)要求每个实质章节给出关键行、引文和反证条件。有支持的判断要定位至同一条来源的连续原文和真实页码。缺口要在正文写明缺什么、如何影响判断。重大问题必须在对应行修订并复审，或阻止放行。审稿仍由配置的模型执行，程序只核实可判定的条件，不保证原文能逻辑推出全部结论。
5. [离线复核](../../scripts/inspect-research.mjs)重读定稿、记录与编号来源。历史稿缺少新字段会单列记录缺失，不据此推断当时没有人审过。定位结果写入 review.md 和 review.json，不会改写原稿。

## 验收记录

- 在原始归档副本运行 `node scripts/inspect-report.mjs <归档副本目录>`，旧稿按预期返回 1。检出 4 类问题，分别为原文核对记录缺失、已选年度基准缺失、当年总量检索缺失和第 84 行的空页引文。另有 1 处单季与累计方向对照建议。原稿及原验收记录均未改动。
- 从 32 个历史来源配出 6 组同表增速。中芯国际年报第 25 页、三季报第 3 页两组、半年报第 7 页、长电科技年报第 14 页、华虹年报第 8 页。该数量描述可核对的记录，不作为质量分数。
- 将历史第 7 章、原稿 32 条来源和第 11 号来源第 3 页送入本地写作流程。用模拟模型返回原稿段落及审稿决定。程序在原第 102 行后补入一段含单季与累计四个增速的说明，附物理页引文。断言该段只出现一次、终审不可改，去掉该段后与原章逐字一致。另将原表第 30 号来源的年度基准交由数字审计，复核通过。
- `pnpm verify` 全部通过。Web 319 项、PDF 32 项，另有类型检查、ESLint、生产构建、使用本地模拟服务的报告与 PDF 导出测试。专门覆盖错页、拼接、空模板、季度错配、同比符号、截止日、跨年检索、修改后丢数和历史回放。构建仍提示现有 React 18 依赖已弃用。
- 复核版 PDF 共 5 页，检查了每页渲染、正文提取和 26 个不同链接目标。出口金额和数量来自[财新转述海关统计](https://companies.caixin.com/2026-12-09/102513388.html)，只用于检验量价分化，尚缺分品类原表。没有使用新一轮付费模型调用，无法据此给出真实生成通过率、延时或成本变化。

可用 [financial-research.test.mjs](../../apps/web/tests/financial-research.test.mjs) 复查数值和来源边界，用 [report-chapters.test.mjs](../../apps/web/tests/report-chapters.test.mjs) 复查检索与写作链路，用 [inspect-report.test.mjs](../../apps/web/tests/inspect-report.test.mjs) 复查验收程序。再次使用真实检索时，重点检查不同主题能否通过原始出版物补齐当期数据、是否误删重要反例，以及引文是否真正支持其前一句。
