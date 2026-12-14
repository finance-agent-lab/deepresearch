import configManager from '@/lib/config';
import ModelRegistry from '@/lib/models/registry';
import { providerError } from '../providers/validation';

export async function GET() {
  try {
    const values = configManager.getCurrentConfig();
    const fields = configManager.getUIConfigSections();
    const active = await new ModelRegistry().getActiveProviders();
    values.modelProviders = values.modelProviders.map((provider) => {
      const model = active.find((p) => p.id === provider.id);
      if (!model) throw new Error('Inactive connection');
      return { ...provider, ...model };
    });
    return Response.json(
      { values, fields },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return providerError(error);
  }
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (
    body?.key !== 'search.searxngURL' ||
    Object.keys(body).some((key) => !['key', 'value'].includes(key))
  )
    return Response.json({ message: '请检查搜索服务地址。' }, { status: 400 });
  try {
    configManager.updateConfig('search.searxngURL', body.value);
    return Response.json({ message: '已更新设置。' });
  } catch (error) {
    return providerError(error);
  }
}
