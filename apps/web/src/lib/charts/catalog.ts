// Shared by the writer and the in-app chart picker. Keep example numbers
// out of the search context so they cannot be mistaken for financial data.
export const chartCatalog = [
  {
    id: 'candlestick',
    name: 'K 线与成交量',
    description:
      '查看交易日内的价格区间，上方显示日 K，下方显示成交量。红涨绿跌。',
    rule: 'candlestick: daily prices, data [[open,close,low,high], ...] in this EXACT order. Optional aligned volume bar with yAxisIndex:1, second yAxis named with volume unit. Require complete prices. If only closes are available use line.',
    question:
      '查询苹果公司（AAPL）最近 10 个交易日的日 K 线和成交量，标明币种、日期和来源，分析量价变化。',
    example: {
      title: { text: '示例股票 · 日 K 与成交量' },
      xAxis: {
        type: 'category',
        data: [
          '03-02',
          '03-03',
          '03-04',
          '03-05',
          '03-06',
          '03-09',
          '03-10',
          '03-11',
          '03-12',
          '03-13',
        ],
      },
      yAxis: [
        { name: '价格（元）', type: 'value' },
        { name: '成交量（万股）', type: 'value' },
      ],
      series: [
        {
          name: '日 K',
          type: 'candlestick',
          data: [
            [42, 43, 41, 44],
            [43, 46, 42, 47],
            [46, 45, 43, 48],
            [44, 42, 40, 45],
            [42, 44, 41, 45],
            [44, 47, 43, 48],
            [47, 49, 46, 51],
            [49, 46, 45, 50],
            [47, 50, 46, 51],
            [50, 53, 49, 54],
          ],
        },
        {
          name: '成交量',
          type: 'bar',
          yAxisIndex: 1,
          data: [82, 116, 78, 107, 81, 136, 145, 103, 121, 160],
        },
      ],
    },
  },
  {
    id: 'combo',
    name: '双轴柱线图',
    description: '同时比较金额与增速。柱形对应左轴，折线对应右轴。',
    rule: 'bar + line: financial amount vs growth or margin. yAxis:[{type:"value",name:"currency and scale"},{type:"value",name:"%"}]. Bar yAxisIndex:0, line yAxisIndex:1. Never mix units on one axis.',
    question:
      '查询贵州茅台最近四个完整财年的营业收入及披露的同比增长率，用双轴柱线图展示，并标明年报来源。',
    example: {
      title: { text: '示例公司 · 营收与同比增速' },
      xAxis: {
        type: 'category',
        data: ['2021', '2022', '2023', '2024', '2025'],
      },
      yAxis: [
        { name: '营收（亿元）', type: 'value' },
        { name: '同比增速（%）', type: 'value' },
      ],
      series: [
        { name: '营业收入', type: 'bar', data: [80, 100, 110, 132, 138.6] },
        {
          name: '同比增速',
          type: 'line',
          yAxisIndex: 1,
          data: [12, 25, 10, 20, 5],
        },
      ],
    },
  },
  {
    id: 'line',
    name: '走势折线图',
    description: '观察收盘价、净值或收益率的变化，多条线使用相同时间与单位。',
    rule: 'line: ordered prices, NAV, yields or ratios. Align dates, currency and adjustment basis. For price or NAV use yAxis.scale:true. Compare performance using reported returns on the same horizon.',
    question:
      '查询最近六个月中国国债 10 年期和 1 年期的月末收益率，按月对齐，用双折线图比较走势。',
    example: {
      title: { text: '示例基金 · 单位净值走势' },
      xAxis: {
        type: 'category',
        data: ['1 月', '2 月', '3 月', '4 月', '5 月', '6 月'],
      },
      yAxis: { type: 'value', name: '净值（元）', scale: true },
      series: [
        {
          name: '基金 A',
          type: 'line',
          data: [1.02, 1.06, 1.03, 1.11, 1.15, 1.18],
        },
        {
          name: '基金 B',
          type: 'line',
          data: [1, 1.02, 1.05, 1.04, 1.1, 1.12],
        },
      ],
    },
  },
  {
    id: 'area',
    name: '回撤面积图',
    description: '展示相对历史高点的回撤，填充区域显示低于高点的幅度。',
    rule: 'line with areaStyle:{}: reported drawdown over time, nonpositive percentages measured from the running peak. Keep the zero baseline.',
    question:
      '搜索沪深 300 指数近一年的月末回撤率，使用有来源的回撤序列绘制面积图，说明回撤最深的月份。',
    example: {
      title: { text: '示例组合 · 月末回撤' },
      xAxis: {
        type: 'category',
        data: ['1 月', '2 月', '3 月', '4 月', '5 月', '6 月'],
      },
      yAxis: { type: 'value', name: '回撤率（%）' },
      series: [
        {
          name: '回撤',
          type: 'line',
          areaStyle: {},
          data: [0, -3.1, -7.6, -4.3, -1.2, 0],
        },
      ],
    },
  },
  {
    id: 'bar',
    name: '分组柱状图',
    description: '比较同一口径的金额、估值倍数或盈利指标，保留负值。',
    rule: 'bar: compare companies or periods on common units, valuation date and accounting basis. Use named grouped bars for multiple periods.',
    question:
      '对比招商银行、工商银行、建设银行最近两个完整财年的净资产收益率，用分组柱状图展示年报数据。',
    example: {
      title: { text: '示例公司 · 净资产收益率' },
      xAxis: { type: 'category', data: ['公司 A', '公司 B', '公司 C'] },
      yAxis: { type: 'value', name: 'ROE（%）' },
      series: [
        { name: '2024', type: 'bar', data: [12.4, 8.2, 15.3] },
        { name: '2025', type: 'bar', data: [14.6, 12.2, 13.4] },
      ],
    },
  },
  {
    id: 'stack',
    name: '堆叠柱状图',
    description: '拆解不同报告期的收入或持仓结构。各部分必须互斥且可加总。',
    rule: 'bar with the same stack:"total" on each series: mutually exclusive, additive segments by period, never totals plus components.',
    question:
      '查询苹果公司最近三个完整财年的分产品收入，用堆叠柱状图展示收入结构的变化，注明金额单位。',
    example: {
      title: { text: '示例公司 · 分业务营收' },
      xAxis: { type: 'category', data: ['2022', '2023', '2024', '2025'] },
      yAxis: { type: 'value', name: '营收（亿元）' },
      series: [
        { name: '产品', type: 'bar', stack: 'total', data: [60, 78, 92, 101] },
        { name: '服务', type: 'bar', stack: 'total', data: [40, 32, 40, 37.6] },
      ],
    },
  },
  {
    id: 'pie',
    name: '配置环形图',
    description: '查看同一时点的资产配置或持仓权重。百分比合计应为 100%。',
    rule: 'pie: one series data [{"name":"asset","value":42},...], no axes. Only a complete nonnegative breakdown at one date, shares in % must total 100. Use bar for partial top holdings.',
    question:
      '查找易方达沪深 300 ETF 最近季报的资产组合，使用环形图展示各类资产占总资产的比例，并注明报告期。',
    example: {
      title: { text: '示例组合 · 资产配置（%）' },
      series: [
        {
          name: '资产占比',
          type: 'pie',
          data: [
            { name: '股票', value: 48 },
            { name: '债券', value: 32 },
            { name: '现金', value: 12 },
            { name: '其他', value: 8 },
          ],
        },
      ],
    },
  },
  {
    id: 'scatter',
    name: '风险收益散点图',
    description: '观察波动率与收益率的关系，所有观测值使用相同区间和年化口径。',
    rule: 'scatter: paired observations such as volatility vs return, two named value axes. data [[x,y],...] or [{"name":"asset","value":[x,y]},...]. Match periods and annualization.',
    question:
      '搜索沪深 300、中证 500 和上证 50 同一区间的年化波动率和年化收益率，用散点图比较风险与收益。',
    example: {
      title: { text: '示例基金 · 风险与收益' },
      xAxis: { type: 'value', name: '年化波动率（%）' },
      yAxis: { type: 'value', name: '年化收益率（%）' },
      series: [
        {
          name: '基金',
          type: 'scatter',
          data: [
            { name: '基金 A', value: [6, 4] },
            { name: '基金 B', value: [18, 10] },
            { name: '基金 C', value: [12, 7] },
            { name: '基金 D', value: [22, 5] },
          ],
        },
      ],
    },
  },
] as const;
