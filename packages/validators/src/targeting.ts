import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const places = (items: number, each: number) => z.array(text(each).min(1)).max(items).default([]);

/** The fields of opportunity discovery: where the output runs, and what it is about (none means all Ivyhuts listings). */
export const discoveryFields = (limits: { targetItems: number; contextChars: number }) => ({
  runLocations: places(limits.targetItems, 80),
  aboutLocations: places(limits.targetItems, 160),
  intake: z.preprocess(blank, text(60).optional()),
  context: z.preprocess(blank, text(limits.contextChars).optional()),
});

export const hasRunLocation = (t: { runLocations: string[] }) => t.runLocations.length > 0;
export const NEEDS_RUN_LOCATION = { path: ['runLocations'], message: 'Name at least one location where the output will run' };
