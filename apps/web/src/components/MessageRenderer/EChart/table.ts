import type { ChartData } from './parse';

const withUnit = (label: string, unit?: string) =>
  unit && unit !== label ? `${label} (${unit})` : label;

// The SVG can abbreviate axis labels and round its tick marks. Both the
// interactive table and the paginated PDF must retain the validated values.
export function chartTable(data: ChartData) {
  const first = data.series[0];
  const names = data.series.map((s, i) => s.name || `Series ${i + 1}`);
  let columns: string[];
  let rows: (string | number | null)[][];
  if (first.type === 'pie') {
    columns = ['Category', first.name || 'Value'];
    rows = first.data.map((d) => [d.name, d.value]);
  } else if (first.type === 'candlestick') {
    const volume = data.series[1];
    columns = [
      data.xAxis?.name || 'Date',
      ...['Open', 'Close', 'Low', 'High'].map((label) =>
        withUnit(label, data.yAxis?.name),
      ),
    ];
    if (volume)
      columns.push(withUnit(volume.name || 'Volume', data.secondaryAxis?.name));
    rows = first.data.map((point, i) => [
      data.xAxis!.data![i],
      ...point,
      ...(volume?.type === 'bar' ? [volume.data[i]] : []),
    ]);
  } else if (first.type === 'scatter') {
    const named = data.series.some(
      (s) => s.type === 'scatter' && s.data.some((p) => !Array.isArray(p)),
    );
    columns = [
      'Series',
      ...(named ? ['Point'] : []),
      data.xAxis?.name || 'X',
      data.yAxis?.name || 'Y',
    ];
    rows = data.series.flatMap((s, i) =>
      s.type === 'scatter'
        ? s.data.map((p) => [
            names[i],
            ...(named ? [Array.isArray(p) ? null : p.name] : []),
            ...(Array.isArray(p) ? p : p.value),
          ])
        : [],
    );
  } else {
    const [categories, value] = data.xAxis?.data
      ? [data.xAxis, data.yAxis]
      : [data.yAxis, data.xAxis];
    columns = [
      categories?.name || 'Category',
      ...names.map((name, i) => {
        const series = data.series[i];
        const unit =
          'yAxisIndex' in series && series.yAxisIndex === 1
            ? data.secondaryAxis?.name
            : value?.name;
        return withUnit(name, unit);
      }),
    ];
    rows = (categories?.data || []).map((category, i) => [
      category,
      ...data.series.map((s) =>
        s.type === 'line' || s.type === 'bar' ? s.data[i] : null,
      ),
    ]);
  }
  return { columns, rows };
}
