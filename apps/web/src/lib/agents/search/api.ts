import { SearchAgentInput } from './types';
import SessionManager from '@/lib/session';
import { gatherEvidence } from './research';
import { prepareAnswer } from './answer';

class APISearchAgent {
  async searchAsync(session: SessionManager, input: SearchAgentInput) {
    const { widgetOutputs, searchResults } = await gatherEvidence(
      session,
      input,
    );
    const { sources, answerStream } = prepareAnswer(
      input,
      searchResults,
      widgetOutputs,
    );
    if (searchResults || sources.length) {
      session.emit('data', { type: 'searchResults', data: sources });
    }
    session.emit('data', { type: 'researchComplete' });

    let answered = false;
    for await (const chunk of answerStream) {
      if (!chunk.contentChunk) continue;
      if (chunk.contentChunk.trim()) answered = true;
      session.emit('data', {
        type: 'response',
        data: chunk.contentChunk,
      });
    }

    if (!answered) throw new Error('Empty model response');
    session.emit('end', {});
  }
}

export default APISearchAgent;
