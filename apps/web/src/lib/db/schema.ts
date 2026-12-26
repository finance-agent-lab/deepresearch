import { sql } from 'drizzle-orm';
import { text, integer, sqliteTable } from 'drizzle-orm/sqlite-core';
import type { Block } from '../types';
import type { SearchSources } from '../agents/search/types';

export const messages = sqliteTable('messages', {
  id: integer('id').primaryKey(),
  messageId: text('messageId').notNull(),
  chatId: text('chatId').notNull(),
  backendId: text('backendId').notNull(),
  query: text('query').notNull(),
  optimizationMode: text('optimizationMode', {
    enum: ['speed', 'balanced', 'quality', 'deepResearch'],
  }),
  errorMessage: text('errorMessage'),
  replacement: text('replacement', { mode: 'json' }).$type<{
    selection: import('./saveChat').ChatSelection;
    backendId: string;
    query: string;
    createdAt: string;
    optimizationMode: import('../hooks/researchMode').ResearchMode;
  }>(),
  createdAt: text('createdAt').notNull(),
  responseBlocks: text('responseBlocks', { mode: 'json' })
    .$type<Block[]>()
    .default(sql`'[]'`),
  status: text({ enum: ['answering', 'completed', 'error'] }).default(
    'answering',
  ),
});

export interface DBFile {
  name: string;
  fileId: string;
  contentId: string;
  pdfNote?: string;
  visual?: { recognized: number; skipped: number };
}

export const chats = sqliteTable('chats', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  createdAt: text('createdAt').notNull(),
  sources: text('sources', {
    mode: 'json',
  })
    .$type<SearchSources[]>()
    .default(sql`'[]'`),
  files: text('files', { mode: 'json' })
    .$type<DBFile[]>()
    .default(sql`'[]'`),
});
