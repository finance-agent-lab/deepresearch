import { z } from 'zod';
import type { ChartData } from '../../../components/MessageRenderer/EChart/parse.ts';

const pointSchema = z.strictObject({
  label: z.string(),
  value: z.number(),
  sourceIndex: z.number(),
  passageIndex: z.number(),
});
const figureSchema = z.strictObject({
  groupIndex: z.number(),
  title: z.string(),
  metric: z.string(),
  unit: z.string(),
  type: z.enum(['bar', 'line']),
  points: z.array(pointSchema),
});
export const figurePlanSchema = z.strictObject({
  figures: z.array(figureSchema),
});
export type FigurePlan = z.infer<typeof figurePlanSchema>;
type Candidate = FigurePlan['figures'][number];
type Point = Candidate['points'][number];
type Evidence = Point & { quote: string; page?: number };
export type ReportFigure = Omit<Candidate, 'points'> & {
  points: Evidence[];
  data: ChartData;
  sourceIndices: number[];
  caption: string;
  markdown: string;
};
