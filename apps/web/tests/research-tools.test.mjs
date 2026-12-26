import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { researchTools } from '../src/lib/models/providers/openai/researchTools.ts';
const model = 'gpt-6.2-sol';
const tools = [
  {
    name: 'uploads_search',
    description: 'Search selected files',
    schema: z.object({ queries: z.array(z.string()) }),
  },
];
const call = {
  id: 'opaque-id',
  name: 'uploads_search',
  arguments: { queries: ['North'] },
};
const messages = [
  { role: 'system', content: 'Use cited evidence' },
  { role: 'user', content: 'chart' },
  { role: 'assistant', content: '', tool_calls: [call] },
  { role: 'tool', id: call.id, name: call.name, content: 'North Q1' },
];
const item = {
  type: 'function_call',
  call_id: 'fresh-id',
  name: call.name,
  arguments: JSON.stringify(call.arguments),
};

test('Responses research history preserves function and output IDs, validates arguments and excludes hidden content', async () => {
  const client = {
    responses: {
      async create(body) {
        assert.equal(body.model, model);
        assert.equal(body.store, false);
        assert.deepEqual(body.reasoning, { effort: 'high' });
        assert.equal(body.tools[0].strict, true);
        assert.deepEqual(body.input.slice(2), [
          { ...item, call_id: call.id },
          {
            type: 'function_call_output',
            call_id: call.id,
            output: 'North Q1',
          },
        ]);
        return { status: 'completed', output: [{ type: 'reasoning' }, item] };
      },
    },
  };
  const next = await researchTools(client, model, { messages, tools });
  assert.deepEqual(next.toolCalls, [{ ...call, id: 'fresh-id' }]);
});

test('tool requests never execute a partial or unknown action', async () => {
  for (const result of [
    { status: 'incomplete', output: [item] },
    { status: 'completed', output: [{ ...item, name: 'unknown' }] },
    { status: 'completed', output: [{ ...item, arguments: '{}' }] },
  ])
    await assert.rejects(
      researchTools({ responses: { create: async () => result } }, model, {
        messages,
        tools,
      }),
    );
});
