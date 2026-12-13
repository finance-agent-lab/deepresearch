import OpenAI from 'openai';
import BaseEmbedding from '../../base/embedding';
import { Chunk } from '@/lib/types';

type OpenAIConfig = {
  apiKey: string;
  model: string;
  baseURL?: string;
};

class OpenAIEmbedding extends BaseEmbedding<OpenAIConfig> {
  openAIClient: OpenAI;

  constructor(protected config: OpenAIConfig) {
    super(config);

    this.openAIClient = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      timeout: 15000,
      maxRetries: 0,
    });
  }

  async embedText(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    // Some compatible APIs accept at most ten texts per request.
    for (let index = 0; index < texts.length; index += 10) {
      const response = await this.openAIClient.embeddings.create({
        model: this.config.model,
        input: texts.slice(index, index + 10),
        encoding_format: 'float',
      });
      vectors.push(
        ...response.data
          .sort((a, b) => a.index - b.index)
          .map((e) => e.embedding),
      );
    }
    return vectors;
  }

  async embedChunks(chunks: Chunk[]): Promise<number[][]> {
    return this.embedText(chunks.map((c) => c.content));
  }
}

export default OpenAIEmbedding;
