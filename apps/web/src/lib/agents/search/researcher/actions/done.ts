import z from 'zod';
import type { ResearchAction } from '../../types';

const doneAction: ResearchAction<any> = {
  name: 'done',
  schema: z.object({}),
  getToolDescription: () =>
    'Finish research when further searches would not materially improve the answer.',
  enabled: (_) => true,
  execute: async (params, additionalConfig) => {
    return {
      type: 'done',
    };
  },
};

export default doneAction;
