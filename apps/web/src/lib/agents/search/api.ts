import type { SearchAgentInput } from './types';
import type SessionManager from '@/lib/session';
import { reportDigest } from '../../utils/reportIntegrity.ts';
import { reportMarkdown } from '../../utils/reportMarkdown.ts';
import { gatherEvidence } from './research';
import { prepareAnswer } from './answer';

class APISearchAgent {
  async searchAsync(session: SessionManager, input: SearchAgentInput) {
    const { widgetOutputs, searchResults, intent } = await gatherEvidence(
      session,
      input,
    );
    const { sources, answerStream } = prepareAnswer(
      {
        ...input,
        onReportSources(data) {
          session.emit('data', { type: 'searchResults', data: [...data] });
        },
      },
      searchResults,
      widgetOutputs,
      intent,
    );
    if (searchResults || sources.length) {
      session.emit('data', { type: 'searchResults', data: sources });
    }
    session.emit('data', { type: 'researchComplete' });

    let answered = false;
    let review: string | undefined;
    let digest: unknown;
    let report = '';
    for await (const chunk of answerStream) {
      const record = chunk.additionalInfo?.reportReview;
      if (review) throw new Error('Report verification failed');
      if (typeof record === 'string' && record.trim()) {
        review = record;
        digest = chunk.additionalInfo?.reportDigest;
      }
      if (!chunk.contentChunk) continue;
      if (chunk.contentChunk.trim()) answered = true;
      if (searchResults?.report) report += chunk.contentChunk;
      session.emit('data', {
        type: 'response',
        data: chunk.contentChunk,
      });
    }

    if (!answered) throw new Error('Empty model response');
    if (
      searchResults?.report &&
      (!review || !report || digest !== reportDigest(report, sources, review))
    )
      throw new Error('Report verification failed');
    if (review && report) {
      session.emit('data', {
        type: 'reportMarkdown',
        data: reportMarkdown(report, sources),
      });
      session.emit('data', { type: 'reportReview', data: review });
    }
    session.emit('end', {});
  }
}

export default APISearchAgent;
