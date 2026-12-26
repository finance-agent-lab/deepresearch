import type OpenAI from 'openai';
import { z } from 'zod';
import { traceModel } from '../../../trace.ts';
import { assertModelContext, researchEffort } from '../../context.ts';
import type { GenerateTextInput, GenerateTextOutput, Tool } from '../../types';
import type { Message } from '../../../types';

export function toolDefinition(tool: Tool) {
  return {
    name: tool.name,
    description: tool.description,
    parameters: z.toJSONSchema(tool.schema),
  };
}

function history(messages: Message[]) {
  const input: OpenAI.Responses.ResponseInput = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.id,
        output: message.content,
      });
      continue;
    }
    if (message.content)
      input.push({ role: message.role, content: message.content });
    if (message.role === 'assistant')
      for (const call of message.tool_calls ?? [])
        input.push({
          type: 'function_call',
          name: call.name,
          call_id: call.id,
          arguments: JSON.stringify(call.arguments),
        });
  }
  return input;
}

// These models require Responses for function tools with reasoning enabled.
// Commit a complete, validated action list, never an incomplete streamed argument.
export async function researchTools(
  client: OpenAI,
  model: string,
  { messages, tools = [], options, signal }: GenerateTextInput,
): Promise<GenerateTextOutput> {
  const effort = researchEffort(model);
  const request = {
    model,
    ...(effort && { reasoning: { effort } }),
    store: false,
    tool_choice: 'required',
    input: history(messages),
    tools: tools.map((tool) => ({
      type: 'function',
      ...toolDefinition(tool),
      strict: true,
    })),
    max_output_tokens: options?.maxTokens,
  } satisfies OpenAI.Responses.ResponseCreateParamsNonStreaming;
  assertModelContext(request);
  const record = traceModel('research_tools', request);
  let usage;
  let result: OpenAI.Responses.Response | undefined;
  try {
    result = await client.responses.create(request, { signal });
    if (result.usage)
      usage = {
        prompt_tokens: result.usage.input_tokens,
        completion_tokens: result.usage.output_tokens,
      };
    if (result.status !== 'completed')
      throw Object.assign(new Error('Incomplete research tool response'), {
        finishReason: result.incomplete_details?.reason ?? null,
      });
    const ids = new Set<string>();
    const toolCalls = result.output.flatMap((item) => {
      if (
        item.type === 'message' &&
        item.content.some((c) => c.type === 'refusal')
      )
        throw new Error('OpenAI refusal');
      if (item.type !== 'function_call') return [];
      const tool = tools.find((t) => t.name === item.name);
      if (
        !tool ||
        !item.call_id?.trim() ||
        ids.has(item.call_id) ||
        (item.status && item.status !== 'completed')
      )
        throw new Error('Invalid research action');
      ids.add(item.call_id);
      return [
        {
          id: item.call_id,
          name: item.name,
          arguments: tool.schema.strict().parse(JSON.parse(item.arguments)),
        },
      ];
    });
    if (!toolCalls.length) throw new Error('Invalid research action');
    const answer = {
      content: result.output_text || '',
      toolCalls,
      additionalInfo: {
        finishReason: toolCalls.length ? 'tool_calls' : 'stop',
      },
    };
    record?.({ id: result.id, model: result.model, ...answer }, usage);
    return answer;
  } catch (error) {
    record?.(
      result
        ? {
            id: result.id,
            model: result.model,
            status: result.status,
            finishReason: result.incomplete_details?.reason ?? null,
          }
        : null,
      usage,
      error,
    );
    throw error;
  }
}
