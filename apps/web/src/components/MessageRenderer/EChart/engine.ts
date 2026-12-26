import {
  init,
  use as registerCharts,
  type EChartsCoreOption,
} from 'echarts/core';
import {
  BarChart,
  CandlestickChart,
  LineChart,
  PieChart,
  ScatterChart,
} from 'echarts/charts';
import {
  GridComponent,
  DataZoomComponent,
  LegendComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { isTwoPeriodChart, type ChartData } from './parse.ts';

registerCharts([
  BarChart,
  CandlestickChart,
  LineChart,
  PieChart,
  ScatterChart,
  GridComponent,
  DataZoomComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export function options(
  data: ChartData,
  dark: boolean,
  compact: boolean,
  print = false,
): EChartsCoreOption {
  const text = dark ? '#c7d1de' : '#42526a';
  const border = dark ? '#2c3644' : '#e5eaf1';
  const background = dark ? '#161b22' : '#ffffff';
  const first = data.series[0];
  const pie = first.type === 'pie';
  const scatter = first.type === 'scatter';
  const candles = first.type === 'candlestick';
  const volume = candles && data.series.length > 1;
  if (
    isTwoPeriodChart(data) &&
    first.type === 'bar' &&
    first.data.every((v) => v !== null && v >= 0)
  ) {
    // Small disclosed samples: use a compact, aligned zero-baseline comparison.
    return {
      animation: false,
      grid: {
        top: 12,
        bottom: 8,
        left: compact ? 72 : 110,
        right: compact ? 80 : 155,
      },
      tooltip: { trigger: 'item', renderMode: 'richText', confine: true },
      xAxis: { type: 'value', show: false, min: 0 },
      yAxis: {
        type: 'category',
        inverse: true,
        data: data.xAxis!.data,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: text,
          width: compact ? 65 : 100,
          overflow: 'truncate',
          fontSize: compact ? 10 : 13,
        },
      },
      series: [
        {
          type: 'bar',
          name: first.name,
          barMaxWidth: 26,
          label: {
            show: true,
            position: 'right',
            color: text,
            fontWeight: 600,
            fontSize: compact ? 10 : 13,
            formatter: ({ value }: { value: number }) =>
              compact && value > 1e8
                ? (value / 1e8).toFixed(2) + '亿'
                : value.toLocaleString('zh-CN', { maximumFractionDigits: 4 }),
          },
          data: first.data.map((value, i) => ({
            value,
            itemStyle: {
              borderRadius: [0, 5, 5, 0],
              color: i
                ? dark
                  ? '#36d6b4'
                  : '#08877b'
                : dark
                  ? '#7195bb'
                  : '#7091ac',
            },
          })),
        },
      ],
    };
  }
  const legend = pie || (!candles && data.series.length > 1);
  const zoom = !print && (data.xAxis?.data?.length ?? 0) > (compact ? 12 : 18);
  const up = dark ? '#ff6b79' : '#dc3445';
  const down = dark ? '#30caa1' : '#00866a';
  const labels =
    !legend && !data.yAxis?.data && first.data.length <= (compact ? 5 : 9);
  // Printed charts have no hover state. Keep all categories in small
  // comparisons and wrap longer names inside their share of the SVG grid.
  const categories = data.xAxis?.data?.length ?? 0;
  const printCategories =
    print && !candles && categories > 0 && categories <= 8;
  const printLine =
    print && labels && first.type === 'line' && !first.areaStyle;
  const axis = (spec: ChartData['xAxis'], vertical: boolean) => ({
    type: spec?.data ? 'category' : 'value',
    name: spec?.name === '人民币元' ? '人民币（元）' : spec?.name,
    scale: spec?.scale,
    nameLocation: vertical ? 'end' : 'middle',
    nameGap: vertical ? 14 : 32,
    nameTextStyle: {
      color: text,
      width: compact ? 100 : 180,
      overflow: 'truncate',
      align: vertical ? 'left' : 'center',
    },
    data: spec?.data?.map(String),
    axisLabel: {
      ...(!spec?.data && spec?.name === '人民币元'
        ? {
            formatter: (n: number) =>
              n === 0
                ? '0'
                : (n / 1e8).toLocaleString('zh-CN', {
                    maximumFractionDigits: 4,
                  }) + '亿',
          }
        : {}),
      color: text,
      hideOverlap: true,
      overflow: 'truncate',
      width: compact ? 66 : 112,
      ...(printCategories && !vertical
        ? {
            interval: 0,
            hideOverlap: false,
            margin: printLine ? 34 : 8,
            overflow: 'breakAll',
            width: Math.floor(550 / categories),
            lineHeight: 15,
          }
        : {}),
    },
    axisTick: { show: false },
    axisLine: { show: !!spec?.data, lineStyle: { color: border } },
    splitLine: {
      show: !spec?.data,
      lineStyle: { color: border, type: 'dashed' },
    },
  });

  const xAxis = axis(data.xAxis, false);
  const yAxis = axis(data.yAxis, true);
  const grid = {
    left: 6,
    right: 10,
    top: 30,
    bottom:
      (legend ? 40 : printLine ? 26 : 6) +
      (zoom ? 32 : 0) +
      (data.xAxis?.name ? 24 : 0),
    outerBoundsMode: 'same',
    outerBoundsContain: 'axisLabel',
  };
  const secondary = axis(data.secondaryAxis, true);
  const axes = volume
    ? {
        grid: [
          { ...grid, left: 60, bottom: '43%', outerBoundsMode: 'none' },
          {
            ...grid,
            left: 60,
            top: '68%',
            bottom: zoom ? 56 : 26,
            outerBoundsMode: 'none',
          },
        ],
        xAxis: [
          { ...xAxis, axisLabel: { show: false } },
          { ...xAxis, gridIndex: 1 },
        ],
        yAxis: [
          { ...yAxis, scale: true, splitNumber: 4 },
          { ...secondary, gridIndex: 1, splitNumber: 2 },
        ],
        axisPointer: { link: [{ xAxisIndex: 'all' }] },
      }
    : {
        grid,
        xAxis,
        yAxis: candles
          ? { ...yAxis, scale: true }
          : data.secondaryAxis
            ? [
                yAxis,
                {
                  ...secondary,
                  position: 'right',
                  nameTextStyle: { ...secondary.nameTextStyle, align: 'right' },
                  splitLine: { show: false },
                },
              ]
            : yAxis,
      };

  return {
    animationDuration:
      print || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 350,
    color: dark
      ? ['#53b8ff', '#36d6b4', '#f6b95c', '#aa9aff', '#ff8596', '#91ce68']
      : ['#097bcc', '#008e79', '#d47b06', '#8260dd', '#d94e72', '#659a32'],
    textStyle: { color: text, fontFamily: 'system-ui, sans-serif' },
    tooltip: {
      trigger: pie || scatter ? 'item' : 'axis',
      confine: true,
      renderMode: 'richText',
      backgroundColor: background,
      borderColor: border,
      textStyle: { color: text, fontSize: 13 },
      axisPointer: { type: first.type === 'bar' ? 'shadow' : 'line' },
    },
    legend: {
      type: print ? 'plain' : 'scroll',
      show: legend,
      bottom: zoom ? 32 : 0,
      icon: 'circle',
      itemHeight: 9,
      itemWidth: 9,
      textStyle: {
        color: text,
        overflow: 'truncate',
        width: compact ? 90 : 160,
      },
      pageTextStyle: { color: text },
      pageIconColor: text,
    },
    ...(!pie && axes),
    ...(zoom && {
      dataZoom: [
        {
          type: 'slider',
          xAxisIndex: volume ? [0, 1] : [0],
          height: 18,
          bottom: 2,
          showDetail: false,
          minValueSpan: 2,
          borderColor: border,
          brushSelect: false,
        },
      ],
    }),
    series: data.series.map((s, index) => {
      const name =
        s.name || (data.series.length > 1 ? `Series ${index + 1}` : '');
      const common = {
        name,
        type: s.type,
        data: s.data,
        emphasis: { focus: 'series' },
      };
      switch (s.type) {
        case 'candlestick':
          return {
            ...common,
            itemStyle: {
              color: up,
              color0: down,
              borderColor: up,
              borderColor0: down,
            },
          };
        case 'pie':
          return {
            ...common,
            center: ['50%', '44%'],
            radius: ['39%', '72%'],
            itemStyle: {
              borderColor: background,
              borderWidth: 2,
              borderRadius: 4,
            },
            label: {
              show: !compact && s.data.length <= 8,
              color: text,
              formatter: '{b}  {d}%',
              overflow: 'truncate',
              width: 112,
            },
          };
        case 'bar':
          if (first.type === 'candlestick') {
            return {
              ...common,
              xAxisIndex: 1,
              yAxisIndex: 1,
              data: s.data.map((value, i) => ({
                value,
                itemStyle: {
                  color: first.data[i][1] >= first.data[i][0] ? up : down,
                  opacity: 0.8,
                },
              })),
            };
          }
          return {
            ...common,
            yAxisIndex: s.yAxisIndex,
            stack: s.stack,
            label: {
              show: labels,
              position: 'top',
              color: text,
              formatter: ({ value }: { value: number }) =>
                Number(value).toLocaleString('zh-CN', {
                  maximumFractionDigits: 4,
                }),
            },
            barMaxWidth: 52,
            itemStyle: {
              borderRadius: 3,
              ...(!legend && s.data.some((v) => v !== null && v < 0)
                ? {
                    color: ({ value }: { value: number }) =>
                      value < 0 ? '#db7158' : '#159c90',
                  }
                : {}),
            },
          };
        case 'line':
          return {
            ...common,
            ...(printLine && {
              data: s.data.map((value, i) => {
                if (value === null) return null;
                const left = s.data[i - 1];
                const right = s.data[i + 1];
                const trough =
                  left != null &&
                  right != null &&
                  value < left &&
                  value < right;
                return {
                  value,
                  label: { position: trough ? 'bottom' : 'top' },
                };
              }),
            }),
            stack: s.stack,
            yAxisIndex: s.yAxisIndex,
            label: {
              show: labels && !s.areaStyle,
              position: 'top',
              color: text,
              ...(printLine && {
                backgroundColor: '#f8fbfc',
                padding: [1, 3],
                formatter: ({ value }: { value: number }) =>
                  value.toLocaleString('zh-CN', { maximumFractionDigits: 4 }),
              }),
            },
            areaStyle: s.areaStyle ? { opacity: 0.18 } : undefined,
            smooth: s.smooth,
            symbol: 'circle',
            symbolSize: 7,
            lineStyle: { width: 2.5 },
          };
        case 'scatter':
          return {
            ...common,
            symbolSize: 10,
            label: {
              show: s.data.length <= 8 && !compact,
              formatter: '{b}',
              position: 'top',
              color: text,
            },
          };
      }
    }),
  };
}

export function mountChart(
  container: HTMLDivElement,
  data: ChartData,
  dark: boolean,
) {
  const chart = init(container, undefined, { renderer: 'canvas' });
  let compact = container.clientWidth < 460;
  try {
    chart.setOption(options(data, dark, compact));
  } catch (error) {
    chart.dispose();
    throw error;
  }
  const observer = new ResizeObserver(() => {
    if (!container.clientWidth || chart.isDisposed()) return;
    chart.resize();
    const next = container.clientWidth < 460;
    if (compact !== next) {
      compact = next;
      chart.setOption(options(data, dark, compact));
    }
  });
  observer.observe(container);
  return {
    download() {
      const link = document.createElement('a');
      link.href = chart.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: dark ? '#161b22' : '#ffffff',
      });
      link.download = (data.title?.text || 'chart') + '.png';
      link.click();
    },
    dispose() {
      observer.disconnect();
      chart.dispose();
    },
  };
}
