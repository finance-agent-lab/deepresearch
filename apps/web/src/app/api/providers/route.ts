import { z } from 'zod';
import { publicProvider } from '@/lib/config';
import ModelRegistry from '@/lib/models/registry';
import { connectionBody, providerError } from './validation';

export async function GET() {
  try {
    const providers = await new ModelRegistry().getActiveProviders();
    return Response.json(
      { providers },
      {
        headers: {
          'Cache-Control': 'no-store',
          'X-Vane-Trace-Enabled': process.env.VANE_TRACE === '1' ? '1' : '0',
        },
      },
    );
  } catch (error) {
    return providerError(error);
  }
}

export async function POST(req: Request) {
  try {
    const { type, name, config } = connectionBody
      .extend({ type: z.literal('openai') })
      .parse(await req.json());
    const provider = await new ModelRegistry().addProvider(type, name, config);
    return Response.json({ provider: publicProvider(provider) });
  } catch (error) {
    return providerError(error);
  }
}
