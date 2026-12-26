import { timeouts } from '../../../config/timeouts.ts';
import { officialTransport } from './transport.ts';
import { ModelRecovery } from './recovery.ts';
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import { traceModel, tracing, traceEvent } from '../../../trace.ts';
import {
  assertChatModel,
  assertOpenAIBaseURL,
  OPENAI_BASE_URL,
} from '../../../config/openai.ts';
import { researchTools } from './researchTools.ts';
import {
  assertModelContext,
  modelCapacity,
  researchEffort,
} from '../../context.ts';
import BaseLLM from '../../base/llm.ts';
import type {
  GenerateObjectInput,
  GenerateOptions,
  GenerateTextInput,
  GenerateTextOutput,
  StreamTextOutput,
} from '../../types';
import type { Message } from '../../../types';

type OpenAIConfig = {
  apiKey: string;
  model: string;
  baseURL?: string;
  options?: GenerateOptions;
};

function messages(input: Message[]): OpenAI.Chat.ChatCompletionMessageParam[] {
  return input.map((msg) => {
    if (msg.role === 'tool')
      return { role: 'tool', tool_call_id: msg.id, content: msg.content };
    if (msg.role === 'assistant')
      return {
        role: 'assistant',
        content: msg.content,
        tool_calls: msg.tool_calls?.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        })),
      };
    return msg;
  });
}

export default class OpenAILLM extends BaseLLM<OpenAIConfig> {
  private readonly client: OpenAI;
  private readonly recovery = new ModelRecovery();

  override get modelId() {
    return this.config.model;
  }

  constructor(config: OpenAIConfig) {
    super({ ...config, model: assertChatModel(config.model) });
    modelCapacity(this.config.model);
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: assertOpenAIBaseURL(config.baseURL ?? OPENAI_BASE_URL),
      ...officialTransport(timeouts().model),
      // The SDK otherwise converts even an independent fetch abort into a
      // retryable connection timeout. Leave its own signal handling intact.
      fetch: async (url, init) => {
        try {
          return await fetch(url, init);
        } catch (error) {
          if (
            error instanceof Error &&
            error.name === 'AbortError' &&
            !init?.signal?.aborted
          )
            throw new OpenAI.APIUserAbortError();
          throw error;
        }
      },
    });
  }

  private chatRequest(input: GenerateTextInput) {
    const options = { ...this.config.options, ...input.options };
    return {
      model: this.config.model,
      reasoning_effort: researchEffort(this.config.model),
      messages: messages(input.messages),
      store: false,
      temperature: options.temperature,
      top_p: options.topP,
      max_completion_tokens: options.maxTokens,
      stop: options.stopSequences,
      frequency_penalty: options.frequencyPenalty,
      presence_penalty: options.presencePenalty,
    };
  }

  private complete(
    request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
    signal?: AbortSignal,
  ) {
    assertModelContext(request);
    return this.recovery.run(
      request.response_format?.type === 'json_schema'
        ? 'structured'
        : 'completion',
      this.client.timeout,
      signal,
      (active) => this.requestCompletion(request, active),
    );
  }

  private async requestCompletion(
    request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
    signal: AbortSignal,
  ) {
    const record = traceModel('completion', request);
    let response: OpenAI.Chat.Completions.ChatCompletion | undefined;
    try {
      response = await this.client.chat.completions.create(request, { signal });
      const first = response.choices?.[0];
      if (first?.message?.refusal || first?.finish_reason === 'content_filter')
        throw new Error('OpenAI refusal');
      if (first?.finish_reason !== 'stop')
        throw Object.assign(new Error('Incomplete OpenAI response'), {
          finishReason: first?.finish_reason ?? null,
        });
      const content = first.message?.content;
      if (!content?.trim()) throw new Error('Empty model response');
      record?.(
        {
          id: response.id,
          model: response.model,
          finishReason: first.finish_reason,
          content,
        },
        response.usage,
      );
      return content;
    } catch (error) {
      // Distinguish a token limit from a missing response without retaining
      // a partial structured plan or review in the trace.
      record?.(
        response
          ? {
              id: response.id,
              model: response.model,
              finishReason: response.choices?.[0]?.finish_reason ?? null,
            }
          : null,
        response?.usage,
        error,
      );
      throw error;
    }
  }

  async generateText(input: GenerateTextInput): Promise<GenerateTextOutput> {
    if (input.tools?.length)
      return this.recovery.run(
        'research_tools',
        this.client.timeout,
        input.signal,
        (signal) =>
          researchTools(this.client, this.config.model, { ...input, signal }),
      );
    return {
      content: await this.complete(this.chatRequest(input), input.signal),
      toolCalls: [],
      additionalInfo: { finishReason: 'stop' },
    };
  }

  async *streamText(
    input: GenerateTextInput,
  ): AsyncGenerator<StreamTextOutput> {
    // Tools are atomic. No partial JSON arguments can escape to the executor.
    if (input.tools?.length) {
      const result = await this.generateText(input);
      yield {
        contentChunk: result.content,
        toolCallChunk: result.toolCalls,
        done: true,
        additionalInfo: result.additionalInfo,
      };
      return;
    }
    const request = {
      ...this.chatRequest(input),
      stream: true as const,
      ...(tracing() ? { stream_options: { include_usage: true } } : {}),
    };
    assertModelContext(request);
    // Ordinary chat publishes immediately, so replay could duplicate a prefix.
    if (!input.atomic) {
      yield* this.readStream(request, input.signal);
      return;
    }
    // Drafts are private. On a disconnect, throw away this attempt's bytes
    // and replay just the current group using exactly the same prompt.
    yield await this.recovery.run(
      'stream',
      this.client.timeout,
      input.signal,
      async (signal) => {
        let contentChunk = '';
        let last: StreamTextOutput | undefined;
        for await (const part of this.readStream(request, signal)) {
          contentChunk += part.contentChunk;
          last = part;
        }
        if (!last?.done) throw new Error('Incomplete OpenAI response');
        return { ...last, contentChunk };
      },
    );
  }

  private async *readStream(
    request: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
    signal?: AbortSignal,
  ): AsyncGenerator<StreamTextOutput> {
    signal?.throwIfAborted();
    const record = traceModel('stream', request);
    const started = Date.now();
    let usage: OpenAI.CompletionUsage | undefined;
    let failure: unknown;
    let hasText = false;
    const summary = {
      id: '',
      model: '',
      content: '',
      chunks: 0,
      firstChunkMs: -1,
      finishReason: '',
    };
    try {
      const stream = await this.client.chat.completions.create(request, {
        signal,
      });
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        const part = chunk.choices?.[0];
        usage = chunk.usage ?? usage;
        if (!part) continue; // Usage-only trailer.
        if (summary.finishReason || part.delta?.tool_calls?.length)
          throw new Error('Invalid OpenAI stream');
        if (part.delta?.refusal || part.finish_reason === 'content_filter')
          throw new Error('OpenAI refusal');
        const content = part.delta?.content ?? '';
        if (content.trim()) hasText = true;
        if (record) {
          if (!summary.chunks++) summary.firstChunkMs = Date.now() - started;
          summary.id = chunk.id;
          summary.model = chunk.model;
          summary.content += content;
        }
        if (part.finish_reason) {
          // Only private report drafts can resume after a length stop.
          if (
            !['stop', 'length', 'max_output_tokens'].includes(
              part.finish_reason,
            )
          )
            throw new Error('Incomplete OpenAI response');
          summary.finishReason = part.finish_reason;
        }
        yield {
          contentChunk: content,
          toolCallChunk: [],
          done: !!part.finish_reason,
          additionalInfo: { finishReason: part.finish_reason },
        };
      }
      signal?.throwIfAborted();
      if (!summary.finishReason) throw new Error('Incomplete OpenAI response');
      if (!hasText)
        throw Object.assign(new Error('Empty model response'), {
          finishReason: summary.finishReason,
        });
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      record?.(summary, usage, failure);
    }
  }

  async generateObject<T>(input: GenerateObjectInput): Promise<T> {
    const format = zodResponseFormat(input.schema, 'object');
    const raw = await this.complete(
      {
        ...this.chatRequest(input),
        response_format: format,
      },
      input.signal,
    );
    let object: unknown;
    try {
      object = JSON.parse(raw);
      // Some providers echo the request's JSON Schema dialect as instance data.
      // Only a verbatim root annotation outside the requested fields is metadata.
      const schema = format.json_schema.schema;
      if (
        object &&
        typeof object === 'object' &&
        '$schema' in object &&
        typeof schema?.$schema === 'string' &&
        object.$schema === schema.$schema &&
        schema.properties &&
        typeof schema.properties === 'object' &&
        !Object.hasOwn(schema.properties, '$schema')
      ) {
        Reflect.deleteProperty(object, '$schema');
      }
      return input.schema.parse(object) as T;
    } catch (error) {
      if (object !== undefined) input.onInvalidObject?.(object);
      traceEvent('model.parseError', { error });
      throw error;
    }
  }

  async *streamObject<T>(input: GenerateObjectInput): AsyncGenerator<T> {
    // Commit only validated structures, never publish speculative prefixes.
    yield await this.generateObject<T>(input);
  }
}
