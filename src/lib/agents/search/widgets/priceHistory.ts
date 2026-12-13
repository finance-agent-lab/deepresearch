import type { Chunk } from '@/lib/types';

type DailyQuote = {
  date: Date;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number | null;
  volume?: number | null;
};

// Reuse the stock widget's daily history. The writer and citation UI must
// receive the same rows, in ECharts' open/close/low/high order.
export function priceHistorySource(
  symbol: string,
  currency: string,
  timezone: string,
  quotes: DailyQuote[],
): Chunk | undefined {
  if (!timezone || !currency) return;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone });
  } catch {
    return;
  }
  const rows = quotes
    .slice(-60)
    .filter(
      (q) => Number.isFinite(q.date.getTime()) && Number.isFinite(q.close),
    )
    .map((q) => ({
      date: format.format(q.date),
      values: [q.open, q.close, q.low, q.high, q.volume].map((value) =>
        Number.isFinite(value) ? value : null,
      ),
    }));
  if (rows.length < 2) return;
  return {
    metadata: {
      dailyPrices: rows,
      title: `${symbol} · Yahoo Finance historical prices`,
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/history/`,
    },
    content: [
      `${symbol} daily quotes in ${currency}, ${timezone}. Latest session may be incomplete.`,
      'Trading date | Open | Close | Low | High | Volume (shares)',
      ...rows.map(({ date, values }) =>
        [date, ...values.map((value) => value ?? 'N/A')].join(' | '),
      ),
    ].join('\n'),
  };
}
