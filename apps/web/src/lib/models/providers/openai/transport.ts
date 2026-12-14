import { Agent, EnvHttpProxyAgent, type Dispatcher } from 'undici';

// Extend the underlying header and idle-body limits too. An SDK timer alone
// cannot lengthen a shorter socket deadline during a long reasoning step.
// This dispatcher applies only to the OpenAI SDK, never to downloaded sources.
const pools = new Map<string, Dispatcher>();
export function officialTransport(timeout: number) {
  const proxy =
    process.env.NODE_USE_ENV_PROXY === '1' ||
    process.execArgv.includes('--use-env-proxy');
  const key = String(timeout) + ':' + proxy;
  let dispatcher = pools.get(key);
  if (!dispatcher) {
    const options = {
      connectTimeout: Math.min(60000, timeout),
      headersTimeout: timeout,
      bodyTimeout: timeout,
    };
    dispatcher = proxy ? new EnvHttpProxyAgent(options) : new Agent(options);
    pools.set(key, dispatcher);
  }
  return {
    timeout,
    maxRetries: 0,
    logLevel: 'off' as const,
    fetchOptions: { redirect: 'error' as const, dispatcher },
  };
}
