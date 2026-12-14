import { z } from 'zod';
import ModelRegistry from '@/lib/models/registry';
import { modelBody, providerError } from '../../validation';

type Context = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Context) {
  try {
    const { id } = await params;
    const { type, key, name } = modelBody
      .extend({ name: z.string() })
      .parse(await req.json());
    const model = await new ModelRegistry().addProviderModel(id, type, {
      key,
      name,
    });
    return Response.json({ model });
  } catch (error) {
    return providerError(error);
  }
}

export async function DELETE(req: Request, { params }: Context) {
  try {
    const { id } = await params;
    const { type, key } = modelBody.parse(await req.json());
    await new ModelRegistry().removeProviderModel(id, type, key);
    return Response.json({ message: '已删除模型。' });
  } catch (error) {
    return providerError(error);
  }
}
