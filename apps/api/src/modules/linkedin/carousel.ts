import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

/** The page props the Remotion LinkedInSlide composition takes (apps/video/src/LinkedInSlide.tsx). */
export interface SlidePageProps {
  size: number;
  brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string };
  slide: { layout: string; theme: string; title: string; text: string; index: number; total: number };
}
export interface StillsResult {
  ok: boolean;
  images: Buffer[];
  error: string | null;
}
/** Renders each page to a JPEG. The default runs Remotion in an isolated child process; tests inject a fake. */
export type StillsRenderer = (pages: SlidePageProps[], options: { timeoutMs: number }) => Promise<StillsResult>;

export function createProcessStillsRenderer(dir: string): StillsRenderer {
  return async (pages, { timeoutMs }) => {
    const work = await mkdtemp(path.join(tmpdir(), 'mp-slides-'));
    try {
      const jobFile = path.join(work, 'job.json');
      await writeFile(jobFile, JSON.stringify({ props: {}, output: path.join(work, 'unused.mp4'), stills: pages, outputDir: work }));
      const tsxCli = createRequire(path.join(dir, 'package.json')).resolve('tsx/cli');
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, [tsxCli, path.join(dir, 'src', 'render.ts'), jobFile], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let out = '';
        child.stdout.on('data', (d: Buffer) => (out += d.toString()));
        child.stderr.on('data', () => undefined);
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`Rendering exceeded ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`));
        }, timeoutMs);
        child.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on('close', () => {
          clearTimeout(timer);
          resolve(out);
        });
      });
      const last = stdout.trim().split(String.fromCharCode(10)).map((l) => l.trim()).filter(Boolean).pop() ?? '{}';
      const result = JSON.parse(last) as { ok?: boolean; files?: string[]; error?: string };
      if (!result.ok || !result.files?.length) return { ok: false, images: [], error: result.error ?? 'The renderer produced no pages.' };
      const images: Buffer[] = [];
      for (const f of result.files) {
        if (!existsSync(f)) return { ok: false, images: [], error: 'A rendered page is missing.' };
        images.push(await readFile(f));
      }
      return { ok: true, images, error: null };
    } catch (error) {
      return { ok: false, images: [], error: error instanceof Error ? error.message.slice(0, 400) : 'Rendering failed' };
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

/** Width, height and color components of a baseline or progressive JPEG, read from its start-of-frame marker. Null when the bytes are not a JPEG. */
export function jpegInfo(b: Buffer): { width: number; height: number; components: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7), components: b[i + 9]! };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * A PDF with one JPEG page per image (the document format LinkedIn uses for carousels). JPEG data is embedded
 * as-is (DCTDecode), so no image library is needed. Page size is the image size in points.
 */
export function buildPdf(images: Buffer[]): Buffer {
  const infos = images.map((b) => jpegInfo(b));
  if (!images.length || infos.some((x) => !x || ![1, 3].includes(x.components))) throw new Error('The pages are not valid RGB or grayscale JPEG images.');
  const objects: Buffer[] = [];
  const add = (body: Buffer | string) => {
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
    return objects.length;
  };
  const catalog = add('');
  const pagesId = add('');
  const kids: number[] = [];
  images.forEach((img, i) => {
    const { width, height, components } = infos[i]!;
    const imageId = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${components === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`, 'latin1'), img, Buffer.from('\nendstream', 'latin1')]));
    const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
    const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`));
  });
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, 'latin1');
  objects[pagesId - 1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`, 'latin1');
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let pos = parts[0]!.length;
  objects.forEach((o, i) => {
    offsets.push(pos);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(chunk);
    pos += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${pos}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A ZIP archive with the files stored uncompressed (images are already compressed). File names must be plain ASCII. */
export function buildZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'latin1');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, f.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(0, 12);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(f.data.length, 20);
    c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
