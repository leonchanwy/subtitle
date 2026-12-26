// File size ratchet test: new source files under web/src/ must stay <= 500 lines;
// existing large files are frozen at their current line counts so they only shrink over time.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SRC = path.join(ROOT, 'web/src');
const DEFAULT_MAX_LINES = 500;

const FROZEN_LIMITS: Record<string, number> = {
  "web/src/cli/runCli.ts": 1022,
  "web/src/components.tsx": 624,
  "web/src/lib/cutscan.ts": 684,
  "web/src/lib/exactsub.ts": 769,
  "web/src/lib/glossary.ts": 534,
  "web/src/lib/live/notes.ts": 536,
  "web/src/lib/pipeline/compose.ts": 939,
  "web/src/lib/pipeline/run.ts": 738,
  "web/src/lib/pipeline/translate.ts": 552,
  "web/src/lib/premiere.ts": 561,
  "web/src/lib/presets.ts": 995,
  "web/src/lib/relisten.ts": 735,
  "web/src/lib/runScore.ts": 797,
  "web/src/lib/score.ts": 907,
  "web/src/lib/script.ts": 691,
  "web/src/lib/transcribe.ts": 752,
  "web/src/lib/translator.ts": 588,
  "web/src/lib/zhms.ts": 624,
  "web/src/pages/FreeFix.tsx": 616,
  "web/src/pages/Live.tsx": 945,
  "web/src/pages/SubtitlePreview.tsx": 2091,
  "web/src/pages/Transcribe.tsx": 3287,
  "web/src/pages/Translate.tsx": 531
};

function walk(dir: string, rel = 'web/src'): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name === 'test' || e.name === 'node_modules') continue;
      out.push(...walk(path.join(dir, e.name), r));
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
      out.push(r);
    }
  }
  return out;
}

function countLines(filePath: string): number {
  const buf = fs.readFileSync(filePath);
  if (buf.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++;
  return buf[buf.length - 1] === 10 ? n : n + 1;
}

describe('file size ratchet', () => {
  it('keeps new source files <= 500 lines and existing large files within frozen caps', () => {
    const violations: string[] = [];
    for (const rel of walk(SRC)) {
      const limit = Object.prototype.hasOwnProperty.call(FROZEN_LIMITS, rel)
        ? FROZEN_LIMITS[rel]
        : DEFAULT_MAX_LINES;
      const lines = countLines(path.join(ROOT, rel));
      if (lines > limit) violations.push(`${rel}: ${lines} lines (limit ${limit})`);
    }
    expect(violations).toEqual([]);
  });
});
