// A deliberate live run evaluates semantic decisions, separately from the
// offline checks of source integrity, arithmetic and replay.
import { outputLimit } from '../apps/web/src/lib/agents/search/researcher/structured.ts';
import cases from '../apps/web/tests/fixtures/research-claims.json' with { type: 'json' };
import { verifyQuantities } from '../apps/web/src/lib/agents/search/semanticCalculations.ts';
import { environmentProvider } from '../apps/web/src/lib/config/openai.ts';
import OpenAILLM from '../apps/web/src/lib/models/providers/openai/openaiLLM.ts';

if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log(
    'Pass --live to evaluate ' +
      cases.length +
      ' pairs using the configured paid model. No requests sent.',
  );
} else {
  const config = environmentProvider(process.env)?.config;
  if (!config)
    throw new Error('Configure OPENAI_API_KEY before live verification');
  const llm = new OpenAILLM({ apiKey: config.apiKey, model: config.chatModel });
  const misses = [];
  const counts = {
    supported: 0,
    rejected: 0,
    falsePositive: 0,
    falseNegative: 0,
    inconclusive: 0,
  };
  for (const [
    i,
    { question, source, supported, rejected },
  ] of cases.entries()) {
    // One sentence per request. The model never sees the counterpart or label.
    for (const [claim, expected] of [
      [supported, true],
      [rejected, false],
    ]) {
      let receipt;
      let problems;
      try {
        problems = await verifyQuantities(
          llm,
          question,
          claim,
          [source],
          undefined,
          undefined,
          (r) => {
            receipt = r;
          },
        );
      } catch (error) {
        // Record an undecidable sample without treating an invalid audit
        // as rejection. Stop the suite on provider or transport failures.
        if (error.stage !== 'report.quantities' && !outputLimit(error))
          throw error;
        counts.inconclusive++;
        misses.push({
          pair: i + 1,
          claim,
          expected,
          reason: outputLimit(error) ? 'output_limit' : 'invalid_review',
        });
        continue;
      }
      const accepted =
        problems.length === 0 &&
        receipt.quantities.some((q) => q.origin === 'original');
      if (accepted) counts[expected ? 'supported' : 'falsePositive']++;
      else if (problems.length)
        counts[expected ? 'falseNegative' : 'rejected']++;
      else counts.inconclusive++;
      if (expected ? !accepted : !problems.length)
        misses.push({
          pair: i + 1,
          claim,
          expected,
          problems,
          findings: receipt.findings,
        });
    }
  }
  console.log(
    JSON.stringify(
      { model: config.chatModel, claims: cases.length * 2, counts, misses },
      null,
      2,
    ),
  );
  if (misses.length) process.exitCode = 1;
}
