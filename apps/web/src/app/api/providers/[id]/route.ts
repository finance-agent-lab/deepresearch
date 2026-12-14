import { publicProvider } from '@/lib/config';
import ModelRegistry from '@/lib/models/registry';
import { connectionBody, providerError } from '../validation';

type Context = { params: Promise<{ id: string }> };

export async function DELETE(_req: Request, { params }: Context) {
  try {
    const { id } = await params;
    await new ModelRegistry().removeProvider(id);
    return Response.json({ message: '已删除连接。' });
  } catch (error) {
    return providerError(error);
  }
}

export async function PATCH(req: Request, { params }: Context) {
  try {
    const { name, config } = connectionBody.parse(await req.json());
    const { id } = await params;
    const provider = await new ModelRegistry().updateProvider(id, name, config);
    return Response.json({ provider: publicProvider(provider) });
  } catch (error) {
    return providerError(error);
  }
}
