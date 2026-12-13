import { init, use, type EChartsCoreOption } from 'echarts/core';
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
import type { ChartData } from './parse';

use([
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

function options(
  data: ChartData,
  dark: boolean,
  compact: boolean,
): EChartsCoreOption {
  const text = dark ? '#c7d1de' : '#42526a';
  const border = dark ? '#2c3644' : '#e5eaf1';
  const background = dark ? '#161b22' : '#ffffff';
  const first = data.series[0];
  const pie = first.type === 'pie';
  const scatter = first.type === 'scatter';
  const candles = first.type === 'candlestick';
  const volume = candles && data.series.length > 1;
  const legend = pie || (!candles && data.series.length > 1);
  const zoom = (data.xAxis?.data?.length ?? 0) > 12;
  const up = dark ? '#ff6b79' : '#dc3445';
  const down = dark ? '#30caa1' : '#00866a';
  const labels =
    !legend && !data.yAxis?.data && first.data.length <= (compact ? 5 : 9);
  const axis = (spec: ChartData['xAxis'], vertical: boolean) => ({
    type: spec?.data ? 'category' : 'value',
    name: spec?.name,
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
      color: text,
      hideOverlap: true,
      overflow: 'truncate',
      width: compact ? 66 : 112,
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
    bottom: (legend ? 40 : 6) + (zoom ? 32 : 0) + (data.xAxis?.name ? 24 : 0),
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
    animationDuration: matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : 350,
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
      type: 'scroll',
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
            label: { show: labels, position: 'top', color: text },
            stack: s.stack,
            barMaxWidth: 52,
            itemStyle: { borderRadius: 3 },
          };
        case 'line':
          return {
            ...common,
            stack: s.stack,
            yAxisIndex: s.yAxisIndex,
            label: {
              show: labels && !s.areaStyle,
              position: 'top',
              color: text,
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
