import { createHash } from 'node:crypto';
import { zodResponseFormat } from 'openai/helpers/zod';
import type { z } from 'zod';
import { countTokens, fitsModelContext, modelCapacity, researchEffort } from '../../models/context.ts';
import { traceEvent } from '../../trace.ts';
import {
  outputLimit,
  researchObject,
  type RetainedFinding,
} from './researcher/structured.ts';
import type { SearchAgentConfig } from './types';

// Observe only the payload selected for a completed batch. A rejected
// parent envelope or an unused local alternative is not another reading.
function sourceContext(body: unknown) {
  if (!body || typeof body !== 'object' ||
      !('passageLinks' in body) || !body.passageLinks || typeof body.passageLinks !== 'object' ||
      !('adjacentText' in body) || !body.adjacentText || typeof body.adjacentText !== 'object')
    return;
  const links: unknown[] = Object.values(body.passageLinks);
  return {
    passages: links.length,
    neighbors: Object.keys(body.adjacentText).length,
    open: links.filter((link) => link && typeof link === 'object' &&
      'missing' in link && Array.isArray(link.missing) && link.missing.length).length,
  };
}

// Batch only whole targets. Estimate the actual wire envelope, including
// schema, repeated context and shared passages. No character/token conversion.
export function reviewBatches<T extends { id: number }, S extends z.ZodType>(
  llm: SearchAgentConfig['llm'],
  stage: string,
  schema: S,
  instruction: string,
  validate: (batch: T[], value: z.output<S>) => string | undefined,
  retain?:
    | ((batch: T[], row: unknown) => RetainedFinding | undefined)
    | { rejectedQuantities: (batch: T[], draft: unknown) => void },
) {
  const cache = new Map<string, { result: z.output<S>; alternatives: RetainedFinding[] }>();
  // Remember input limits separately from verdicts. A local verdict is only
  // reusable against its own exact payload, never against the full key.
  const oversized = new Set<string>();
  const model = llm.modelId;
  const envelope = {
    model,
    reasoning_effort: researchEffort(model),
    store: false,
    response_format: zodResponseFormat(schema, 'object'),
  };
  return async (
    targets: T[],
    content: (batch: T[], local: boolean) => unknown,
    limit: number,
  ) => {
    type Leaf = {
      first: number;
      count: number;
      local: boolean;
      cached: boolean;
      context: ReturnType<typeof sourceContext>;
      alternatives: RetainedFinding[];
      key: string;
      write: boolean;
      result: z.output<S>;
    };
    const observedLimits = new Set<string>();
    const alternativeRows = new Map<number, Map<string, RetainedFinding>>();
    function alternative(row: RetainedFinding) {
      const values = alternativeRows.get(row.id) ?? new Map<string, RetainedFinding>();
      values.set(JSON.stringify(row), row);
      alternativeRows.set(row.id, values);
    }
    const exhausted = new Map<string, Error>();
    // Even a retry that hits the output limit may have a valid objection
    // from the preceding complete response. Children share these objections
    // only within this draft. A later revision gets a fresh map.
    async function visit(
      batch: T[],
      pending = new Map<number, RetainedFinding>(),
      canRepair = true,
      localOnly = false,
    ): Promise<Leaf[]> {
      const divide = async (cause: string, local: boolean) => {
        const mid = Math.ceil(batch.length / 2);
        traceEvent('report.review.split', {
          stage,
          cause,
          first: batch[0].id,
          count: batch.length,
        });
        // Children share the root's retry state and never fan out again.
        const repair = canRepair && cause !== 'protocol';
        const left = await visit(batch.slice(0, mid), pending, repair, local);
        return left.concat(await visit(batch.slice(mid), pending, repair, local));
      };
      const build = (body: unknown) => {
        return [
          { role: 'system' as const, content: instruction },
          {
            role: 'user' as const,
            content: typeof body === 'string' ? body : JSON.stringify(body),
          },
        ];
      };
      // The provider may reject an envelope that passed local accounting.
      // Keep all targets and their pending objections while switching only
      // the surrounding context. Some readers have no local variant.
      let rejected: string | undefined;
      let rejectedText: string | undefined;
      let useLocalForChildren = localOnly;
      for (const local of localOnly ? [true] : [false, true]) {
        const body = content(batch, local);
        const messages = build(body);
        const text = messages[1].content;
        const key = createHash('sha256')
          .update(text)
          .digest('hex');
        // An already completed split can skip an identical rejected parent.
        // Never reject a terminal local unit solely from an earlier run.
        if (oversized.has(key) && (!local || batch.length > 1)) {
          if (local) useLocalForChildren = true;
          else if (batch.length > 1) rejectedText = text;
          continue;
        }
        if (exhausted.has(key)) {
          rejected = key;
          continue;
        }
        // On very short manuscripts the line map and neighbor metadata
        // can be larger than the entire original. Avoid making a rejected
        // request even bigger merely because it is labeled local.
        if (local && rejectedText && Buffer.byteLength(text) >= Buffer.byteLength(rejectedText)) {
          const capacity = modelCapacity(model);
          if (countTokens(text, capacity) >= countTokens(rejectedText, capacity)) continue;
        }
        if (local) useLocalForChildren = true;
        if (!fitsModelContext({ ...envelope, messages })) continue;
        // A cached verdict did not see this parent batch's objections.
        // Recheck inheritance after every switch, including a failed retry.
        const inherited = pending.size && batch.some((t) => pending.has(t.id));
        const prior = inherited ? undefined : cache.get(key);
        let result = prior?.result;
        const cached = !!prior;
        if (!result) {
          try {
            result = await researchObject(
              llm,
              stage,
              schema,
              messages,
              (response) => validate(batch, response),
              typeof retain === 'function'
                ? { pending, retain: (row) => retain(batch, row), alternative }
                : retain
                  ? { rejectedQuantities: (draft) => retain.rejectedQuantities(batch, draft) }
                  : undefined,
            );
          } catch (e) {
            if (batch.length > 1 && outputLimit(e)) return divide('output', local);
            if (
              e instanceof Error &&
              (e.message === 'Report context exhausted' ||
                ('code' in e && e.code === 'context_length_exceeded'))
            ) {
              exhausted.set(key, e);
              rejected = key;
              rejectedText = text;
              traceEvent('report.review.capacity', {
                stage, first: batch[0].id, count: batch.length, local, inputDigest: key,
              });
              // If a protocol retry ran out of space after a real objection,
              // that decision belongs only to this pass and its descendants.
              if (!batch.some((t) => pending.has(t.id))) observedLimits.add(key);
              continue;
            }
            // Allow one narrower protocol repair. A later input or output
            // split must not reopen that opportunity for its children.
            if (
              canRepair &&
              stage !== 'report.quantities' &&
              batch.length > 1 &&
              e instanceof Error &&
              e.message === 'Invalid research plan' &&
              'stage' in e &&
              e.stage === stage
            )
              return divide('protocol', local);
            throw e;
          }
        }
        return [{
          first: batch[0].id,
          count: batch.length,
          local,
          cached,
          context: sourceContext(body),
          alternatives: prior?.alternatives ?? batch.flatMap(({ id }) =>
            [...(alternativeRows.get(id)?.values() ?? [])]),
          key,
          result,
          write: !cached && !inherited,
        }];
      }
      if (batch.length > 1) return divide('input', useLocalForChildren);
      if (rejected) throw exhausted.get(rejected);
      throw new Error('Report context exhausted');
    }
    const leaves: Leaf[] = [];
    for (let i = 0; i < targets.length; i += 2 * limit) {
      const pair = [visit(targets.slice(i, i + limit))];
      if (i + limit < targets.length)
        pair.push(visit(targets.slice(i + limit, i + 2 * limit)));
      // Drain a failing pair before returning. Commit only a complete review.
      for (const attempt of await Promise.allSettled(pair)) {
        if (attempt.status === 'rejected') throw attempt.reason;
        leaves.push(...attempt.value);
      }
    }
    const results: z.output<S>[] = [];
    let batches = 0;
    for (const key of observedLimits) oversized.add(key);
    for (const { first, count, local, cached, key, result, write, context, alternatives } of leaves) {
      if (write) cache.set(key, { result, alternatives });
      if (!cached) batches++;
      traceEvent('report.review.batch', {
        stage,
        first,
        count,
        local,
        cached,
        ...(context && { sourceContext: context }),
        ...(alternatives.length && { alternateRows: alternatives.length }),
        inputDigest: key,
      });
      results.push(result);
    }
    return { results, batches, alternatives: leaves.flatMap((leaf) => leaf.alternatives) };
  };
}
