import configManager from '@/lib/config';
import { providerError } from '../../providers/validation';

export async function POST() {
  try {
    configManager.markSetupComplete();
    return Response.json({ message: '已完成设置。' });
  } catch (error) {
    return providerError(error);
  }
}
