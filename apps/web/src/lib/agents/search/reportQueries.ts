import { traceEvent } from '../../trace.ts';

// These checks constrain what can leave the process, never the question's
// subject or meaning. Validate the complete string before deduplication.
export const unsafeQuery =
  /:\/\/|@|\bsk-[\w-]{8,}|(?:key|token|secret|password)\s*[:=]|\b1[3-9]\d{9}\b|[<>]/i;

export function queryProblem(value: string) {
  if (unsafeQuery.test(value.normalize('NFKC'))) return 'sensitive_or_link';
  if (!value.trim()) return 'empty';
  if (/[\r\n\u2028\u2029]/.test(value)) return 'multiline';
  if (value.trim().length > 120) return 'too_long';
}

// Word order may carry direction, negation or attribution in any language.
// Normalize formatting for duplicate detection only. Keep the actual query.
export function queryKey(value: string) {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

export function queryFeedback(values: string[]) {
  const index = values.findIndex((value) => queryProblem(value));
  if (index === -1) return;
  return (
    'Invalid search entry ' +
    (index + 1) +
    ' (' +
    queryProblem(values[index]) +
    '). Return complete, nonempty, single-line public queries of at most 120 characters. Preserve the comparison, direction, scope and period. Exclude URLs and private data.'
  );
}

export function cleanQueries(
  values: string[],
  seen = new Set<string>(),
  limit = 3,
) {
  const queries: string[] = [];
  const keys = new Set([...seen].map(queryKey));
  for (const value of values) {
    if (queries.length >= limit) break;
    const reason = queryProblem(value);
    if (reason) {
      traceEvent('report.query.rejected', { reason, characters: value.length });
      continue;
    }
    const key = queryKey(value);
    if (keys.has(key)) continue;
    keys.add(key);
    seen.add(value.trim());
    queries.push(value.trim());
  }
  return queries;
}

// Freeze the vocabulary before writing. The author can ask for a cached
// passage in their own words, but cannot introduce new public search terms.
// Never remove a disallowed modifier and dispatch the remaining fragment.
export function publicFollowup(searched: Set<string>) {
  const terms = new Set([...searched].flatMap((q) => q.split(/\s+/)));
  return (
    anchor: string,
    requested: string,
  ): { reason: string } | { query: string } => {
    const reason = queryProblem(anchor) ?? queryProblem(requested);
    if (reason) return { reason };
    const topic = anchor.trim();
    const query = requested.trim();
    const anchored = query === topic || query.startsWith(topic + ' ');
    const extra = anchored ? query.slice(topic.length).trim() : query;
    if (extra && extra.split(/\s+/).some((word) => !terms.has(word)))
      return { reason: 'outside_public_vocabulary' };
    const complete = anchored ? query : topic + ' ' + query;
    const issue = queryProblem(complete);
    return issue ? { reason: issue } : { query: complete };
  };
}
