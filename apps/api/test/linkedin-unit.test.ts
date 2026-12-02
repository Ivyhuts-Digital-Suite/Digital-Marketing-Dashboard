import { describe, expect, it } from 'vitest';
import {
  composeLinkedInText,
  defaultSlideDesigns,
  findWorkflow,
  LINKEDIN_LIMITS,
  LINKEDIN_THEMES,
  latestWorkflow,
  validateLinkedInPost,
  validateWorkflowDefinition,
  type LinkedInPostFields,
} from '@mp/shared';
import { linkedinAiEditSchema, linkedinDesignSchema, linkedinMeasurementEntrySchema, linkedinStrategySchema, linkedinTargetSchema } from '@mp/validators';
import { buildPdf, buildZip, jpegInfo } from '../src/modules/linkedin/carousel';

/** A minimal valid JPEG header (start of frame only): enough for the PDF assembler, clearly synthetic. */
const jpeg = (w = 1080, h = 1080, comps = 3) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, comps]), ...Array.from({ length: comps }, (_, i) => Buffer.from([i + 1, 0x11, 0])), Buffer.from([0xff, 0xd9])]);

const post = (over: Partial<LinkedInPostFields> = {}): LinkedInPostFields => ({ format: 'TEXT_POST', hook: 'Booking student housing in Berlin?', caption: 'Start early. Check the contract, the deposit rules and who the landlord is before you pay anything at all.', cta: 'Browse rooms.', hashtags: ['#berlin'], slides: [], ...over });
const failed = (checks: ReturnType<typeof validateLinkedInPost>) => checks.filter((c) => !c.ok).map((c) => c.id);

describe('LinkedIn workflow definition', () => {
  it('adds version 2 with the eight steps and keeps version 1', () => {
    const v2 = latestWorkflow('LINKEDIN_CONTENT');
    expect(v2.version).toBe(2);
    expect(v2.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'design', 'review', 'publishing', 'measurement']);
    expect(v2.steps.find((s) => s.id === 'design')!.required).toBe(false);
    expect(v2.steps.find((s) => s.id === 'measurement')!.required).toBe(false);
    expect(validateWorkflowDefinition(v2)).toEqual([]);
    const v1 = findWorkflow('linkedin-content', 1)!;
    expect(v1.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'review', 'publishing', 'measurement']);
  });

  it('has post templates for every audience without claiming any result', () => {
    expect(LINKEDIN_THEMES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(LINKEDIN_THEMES.map((t) => t.id)).size).toBe(LINKEDIN_THEMES.length);
    expect(LINKEDIN_THEMES.some((t) => t.format === 'CAROUSEL')).toBe(true);
    expect(LINKEDIN_THEMES.some((t) => t.format === 'TEXT_POST')).toBe(true);
    expect(JSON.stringify(LINKEDIN_THEMES)).not.toMatch(/viral|trending|engagement rate|\d+%|will reach|guarantee/i);
  });
});

describe('LinkedIn post checks', () => {
  it('composes the text a reader sees and counts everything against the limit', () => {
    expect(composeLinkedInText({ hook: 'A', caption: 'B', cta: 'C', hashtags: ['x', '#y'] })).toBe('A\n\nB\n\nC\n\n#x #y');
    expect(failed(validateLinkedInPost(post()))).toEqual([]);
    const long = validateLinkedInPost(post({ caption: 'x'.repeat(3000) }));
    expect(long.find((c) => c.id === 'length')).toMatchObject({ ok: false, severity: 'BLOCKER' });
  });

  it('blocks a missing hook, a short body and too many hashtags, and only warns about the call to action and hook length', () => {
    const c = validateLinkedInPost(post({ hook: '', caption: 'short', cta: '', hashtags: ['a', 'b', 'c', 'd', 'e', 'f'] }));
    expect(failed(c).sort()).toEqual(['body', 'cta', 'hashtags', 'hook', 'hook-preview']);
    expect(c.find((x) => x.id === 'cta')!.severity).toBe('WARNING');
    expect(c.find((x) => x.id === 'hook-preview')!.severity).toBe('WARNING');
    expect(c.find((x) => x.id === 'hook')!.severity).toBe('BLOCKER');
    const longHook = validateLinkedInPost(post({ hook: 'h'.repeat(LINKEDIN_LIMITS.hookPreviewChars + 1) }));
    expect(failed(longHook)).toEqual(['hook-preview']);
  });

  it('checks carousel slides: count, titles and density', () => {
    const slides = (n: number, over: Partial<{ title: string; text: string }> = {}) => Array.from({ length: n }, (_, i) => ({ title: `Slide ${i + 1}`, text: 'Short text', ...over }));
    expect(failed(validateLinkedInPost(post({ format: 'CAROUSEL', slides: slides(5) })))).toEqual([]);
    expect(failed(validateLinkedInPost(post({ format: 'CAROUSEL', slides: slides(1) })))).toContain('slides');
    expect(failed(validateLinkedInPost(post({ format: 'CAROUSEL', slides: slides(LINKEDIN_LIMITS.slidesMax + 1) })))).toContain('slides');
    expect(failed(validateLinkedInPost(post({ format: 'CAROUSEL', slides: slides(3, { title: '' }) })))).toContain('slide-titles');
    const dense = validateLinkedInPost(post({ format: 'CAROUSEL', slides: slides(3, { text: 'x'.repeat(301) }) }));
    expect(dense.find((c) => c.id === 'slide-density')).toMatchObject({ ok: false, severity: 'WARNING' });
    // A text post is not judged by slide rules.
    expect(validateLinkedInPost(post()).some((c) => c.id.startsWith('slide'))).toBe(false);
  });

  it('blocks phrases the brand avoids, case-insensitively', () => {
    const c = validateLinkedInPost(post({ caption: 'This is a Guaranteed way to find a room, with the best prices around, always.', bannedPhrases: ['guaranteed'] }));
    expect(c.find((x) => x.id === 'banned')).toMatchObject({ ok: false, severity: 'BLOCKER' });
    expect(validateLinkedInPost(post({ bannedPhrases: [''] })).find((x) => x.id === 'banned')!.ok).toBe(true);
  });

  it('proposes a first design that opens and closes on dark pages', () => {
    const d = defaultSlideDesigns(5);
    expect(d[0]).toEqual({ layout: 'COVER', theme: 'BRAND_DARK' });
    expect(d[4]).toEqual({ layout: 'CLOSING', theme: 'BRAND_DARK' });
    expect(d.slice(1, 4).every((s) => s.layout === 'CONTENT')).toBe(true);
    expect(defaultSlideDesigns(2).map((s) => s.layout)).toEqual(['COVER', 'CONTENT']);
    expect(defaultSlideDesigns(0)).toEqual([]);
  });
});

describe('LinkedIn request validation', () => {
  it('requires where opportunities run and rejects unknown fields', () => {
    expect(linkedinTargetSchema.safeParse({}).success).toBe(false);
    expect(linkedinTargetSchema.safeParse({ runLocations: ['India'] }).success).toBe(true);
    expect(linkedinTargetSchema.safeParse({ runLocations: ['India'], extra: 1 }).success).toBe(false);
    expect(linkedinTargetSchema.parse({ runLocations: ['India'] }).repurpose).toBe(true);
  });

  it('keeps AI edits to known parts and actions with the right inputs', () => {
    const ok = { action: 'rewrite', target: 'caption', version: 1 };
    expect(linkedinAiEditSchema.safeParse(ok).success).toBe(true);
    expect(linkedinAiEditSchema.safeParse({ ...ok, target: 'title' }).success).toBe(false);
    expect(linkedinAiEditSchema.safeParse({ ...ok, target: 'slide:3' }).success).toBe(true);
    expect(linkedinAiEditSchema.safeParse({ ...ok, target: 'slide:300' }).success).toBe(false);
    expect(linkedinAiEditSchema.safeParse({ ...ok, action: 'revise' }).success).toBe(false);
    expect(linkedinAiEditSchema.safeParse({ ...ok, action: 'tone' }).success).toBe(false);
    expect(linkedinAiEditSchema.safeParse({ ...ok, action: 'alt_hooks', target: 'caption' }).success).toBe(false);
    expect(linkedinAiEditSchema.safeParse({ ...ok, action: 'alt_hooks', target: 'hook' }).success).toBe(true);
    expect(linkedinAiEditSchema.safeParse({ ...ok, action: 'improve_cta', target: 'hook' }).success).toBe(false);
    expect(linkedinAiEditSchema.safeParse({ ...ok, action: 'delete' }).success).toBe(false);
  });

  it('validates strategy, design and measurement bodies', () => {
    expect(linkedinStrategySchema.parse({}).format).toBe('TEXT_POST');
    expect(linkedinStrategySchema.safeParse({ format: 'REEL' }).success).toBe(false);
    expect(linkedinDesignSchema.safeParse({ slides: [], version: 0 }).success).toBe(false);
    expect(linkedinDesignSchema.safeParse({ slides: [{ layout: 'COVER', theme: 'BRAND_DARK' }], version: 0 }).success).toBe(true);
    expect(linkedinDesignSchema.safeParse({ slides: [{ layout: 'HERO', theme: 'BRAND_DARK' }], version: 0 }).success).toBe(false);
    expect(linkedinMeasurementEntrySchema.safeParse({}).success).toBe(false);
    expect(linkedinMeasurementEntrySchema.safeParse({ metrics: { impressions: 100, reactions: 4 } }).success).toBe(true);
    expect(linkedinMeasurementEntrySchema.safeParse({ metrics: { impressions: -1 } }).success).toBe(false);
    expect(linkedinMeasurementEntrySchema.safeParse({ metrics: { views: 5 } }).success).toBe(false);
    expect(linkedinMeasurementEntrySchema.safeParse({ postUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(linkedinMeasurementEntrySchema.safeParse({ postUrl: 'https://www.linkedin.com/posts/example' }).success).toBe(true);
  });
});

describe('carousel documents', () => {
  it('reads the size of a JPEG and rejects anything else', () => {
    expect(jpegInfo(jpeg(1080, 1350))).toEqual({ width: 1080, height: 1350, components: 3 });
    expect(jpegInfo(jpeg(10, 20, 1))).toEqual({ width: 10, height: 20, components: 1 });
    expect(jpegInfo(Buffer.from('not an image'))).toBeNull();
    expect(jpegInfo(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });

  it('builds a PDF with one page per image and a valid cross-reference table', () => {
    const pdf = buildPdf([jpeg(), jpeg(1080, 1350), jpeg()]);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toMatch(/\/Type \/Pages \/Kids \[[^\]]+\] \/Count 3/);
    expect(text.match(/\/Type \/Page /g)).toHaveLength(3);
    expect(text).toContain('/MediaBox [0 0 1080 1350]');
    const start = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const entries = [...text.slice(start).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(entries.length).toBe(Number(/xref\n0 (\d+)\n/.exec(text.slice(start))![1]) - 1);
    entries.forEach((offset, i) => expect(text.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true));
    // The JPEG bytes are embedded unchanged.
    expect(pdf.includes(jpeg())).toBe(true);
  });

  it('refuses to build a PDF from no pages or from something that is not an RGB or grayscale JPEG', () => {
    expect(() => buildPdf([])).toThrow();
    expect(() => buildPdf([Buffer.from('nope')])).toThrow();
    expect(() => buildPdf([jpeg(100, 100, 4)])).toThrow();
  });

  it('builds a ZIP whose entries can be found and whose checksums match', () => {
    const a = Buffer.from('first file');
    const b = Buffer.from('second');
    const zip = buildZip([{ name: 'a.jpg', data: a }, { name: 'b.jpg', data: b }]);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const eocd = zip.length - 22;
    expect(zip.readUInt32LE(eocd)).toBe(0x06054b50);
    expect(zip.readUInt16LE(eocd + 10)).toBe(2);
    const cdOffset = zip.readUInt32LE(eocd + 16);
    expect(zip.readUInt32LE(cdOffset)).toBe(0x02014b50);
    const names: string[] = [];
    let p = cdOffset;
    for (let i = 0; i < 2; i += 1) {
      const nameLen = zip.readUInt16LE(p + 28);
      names.push(zip.subarray(p + 46, p + 46 + nameLen).toString('latin1'));
      const local = zip.readUInt32LE(p + 42);
      const size = zip.readUInt32LE(p + 20);
      const data = zip.subarray(local + 30 + zip.readUInt16LE(local + 26), local + 30 + zip.readUInt16LE(local + 26) + size);
      expect(data.equals(i === 0 ? a : b)).toBe(true);
      p += 46 + nameLen;
    }
    expect(names).toEqual(['a.jpg', 'b.jpg']);
    // CRC-32 of "123456789" is the standard check value.
    const check = buildZip([{ name: 'c', data: Buffer.from('123456789') }]);
    expect(check.readUInt32LE(14)).toBe(0xcbf43926);
  });
});
