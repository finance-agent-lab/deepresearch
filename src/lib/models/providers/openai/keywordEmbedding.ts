import BaseEmbedding from '../../base/embedding';
import type { Chunk } from '@/lib/types';

// A deterministic sparse bag of words for files and snippets when the chat
// service has no /embeddings endpoint. It requires no model download.
export const keywordModel = {
  key: 'vane:keywords',
  name: '关键词匹配（无需向量服务）',
};

export default class KeywordEmbedding extends BaseEmbedding<null> {
  async embedText(texts: string[]) {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
    return texts.map((text) => {
      const vector = new Array<number>(2048).fill(0);
      for (const { segment, isWordLike } of segmenter.segment(
        text.toLowerCase(),
      )) {
        if (!isWordLike) continue;
        let hash = 0;
        for (let i = 0; i < segment.length; i++)
          hash = (Math.imul(31, hash) + segment.charCodeAt(i)) | 0;
        const index = hash & (vector.length - 1);
        vector[index] = Math.min(3, vector[index] + 1);
      }
      return vector;
    });
  }

  embedChunks(chunks: Chunk[]) {
    return this.embedText(chunks.map((chunk) => chunk.content));
  }
}
