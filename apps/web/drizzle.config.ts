import path from 'path';

export default {
  dialect: 'sqlite',
  schema: './src/lib/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: path.resolve('../..', process.env.DATA_DIR || '.', 'data', 'db.sqlite'),
  },
};
