import { z } from 'zod';
import { VIDEO_CAMERA_MOVES, VIDEO_SHOT_TYPES } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const opt = (max: number) => z.preprocess(blank, text(max).optional());
const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use hex colours such as #1A73E8');

export const videoSopCreateSchema = z.object({ template: z.enum(['DEFAULT', 'IVYHUTS']), brandName: text(80).min(1, 'Enter the brand name') }).strict();
export const videoSopUpdateSchema = z
  .object({
    name: text(120).min(1).optional(),
    isDefault: z.boolean().optional(),
    format: z.object({ width: z.number().int().min(240).max(3840), height: z.number().int().min(240).max(3840), fps: z.number().int().min(12).max(60) }).strict().optional(),
    durationRange: z.object({ min: z.number().int().min(5).max(600), max: z.number().int().min(5).max(600) }).strict().refine((r) => r.min <= r.max, 'min must not exceed max').optional(),
    structure: z.array(text(60).min(1)).min(1).max(10).optional(),
    rules: z.array(text(400).min(1)).max(30).optional(),
    bannedElements: z.array(text(80).min(1)).max(30).optional(),
    captionMaxCharsPerLine: z.number().int().min(12).max(80).optional(),
    safeArea: z.object({ top: z.number().int().min(0).max(800), bottom: z.number().int().min(0).max(800), sides: z.number().int().min(0).max(600) }).strict().optional(),
    brand: z.object({ name: text(80).min(1), primary: hex, secondary: hex, text: hex, background: hex, fontFamily: text(120).min(1) }).strict().optional(),
    version: z.number().int().min(0),
  })
  .strict();
export const videoProjectCreateSchema = z
  .object({ title: text(200).min(1, 'Name the video'), topic: text(500).min(3, 'Describe the topic'), objective: text(500).min(3, 'State the marketing objective'), audience: opt(500), sopId: objectIdSchema, briefId: objectIdSchema.optional(), strategyId: objectIdSchema.optional() })
  .strict();
export const videoPlanUpdateSchema = z
  .object({
    scenes: z
      .array(
        z
          .object({
            id: z.string().regex(/^s\d{1,3}$/),
            heading: text(120).optional(),
            body: text(400).optional(),
            caption: text(200).optional(),
            narration: text(600).optional(),
            visual: text(600).optional(),
            items: z.array(text(160)).max(6).optional(),
            durationSec: z.number().min(1).max(20).optional(),
            framing: z.enum(VIDEO_SHOT_TYPES).optional(),
            camera: z.enum(VIDEO_CAMERA_MOVES).optional(),
            background: text(300).optional(),
            grade: text(300).optional(),
            graphic: text(300).optional(),
            sound: text(300).optional(),
            transition: text(200).optional(),
            claim: text(500).optional(),
          })
          .strict(),
      )
      .max(24),
    assets: z
      .array(z.object({ index: z.number().int().min(0).max(19), status: z.enum(['NEEDED', 'AVAILABLE']).optional(), license: text(300).optional() }).strict())
      .max(20)
      .optional(),
    version: z.number().int().min(0),
  })
  .strict();
export const videoReviewSchema = z
  .object({ action: z.enum(['submit', 'approve', 'request_changes']), note: opt(2000), checklist: z.array(text(200)).max(60).default([]), version: z.number().int().min(0) })
  .strict();

export type VideoSopUpdateInput = z.output<typeof videoSopUpdateSchema>;
export type VideoProjectCreateInput = z.output<typeof videoProjectCreateSchema>;
export type VideoPlanUpdateInput = z.output<typeof videoPlanUpdateSchema>;
export type VideoReviewInput = z.output<typeof videoReviewSchema>;
