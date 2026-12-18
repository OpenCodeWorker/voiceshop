import type { Cue } from '../types';

let cueSeq = 0;
function cueId(): string {
  cueSeq += 1;
  return `cue_${Date.now().toString(36)}${cueSeq.toString(36)}`;
}

const TIME_RE =
  /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

function toSeconds(h: string | undefined, m: string, s: string, frac: string): number {
  const hours = Number(h || 0);
  const minutes = Number(m);
  const seconds = Number(s);
  const ms = Number((frac || '0').padEnd(3, '0').slice(0, 3));
  return hours * 3600 + minutes * 60 + seconds + ms / 1000;
}

/**
 * Parses SubRip (.srt) and WebVTT (.vtt). Cue payload keeps line breaks as
 * spaces; the teleprompter re-wraps per line by width anyway.
 */
export function parseSubtitles(text: string): Cue[] {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalised.split(/\n{2,}/);
  const cues: Cue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    const timeIndex = lines.findIndex((l) => TIME_RE.test(l));
    if (timeIndex === -1) continue;
    const match = lines[timeIndex].match(TIME_RE);
    if (!match) continue;
    const start = toSeconds(match[1], match[2], match[3], match[4]);
    const end = toSeconds(match[5], match[6], match[7], match[8]);
    const payload = lines
      .slice(timeIndex + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\{\\[^}]+\}/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!payload) continue;
    cues.push({
      id: cueId(),
      start: Math.max(0, start),
      end: Math.max(start + 0.05, end),
      text: payload,
    });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function cuesEnd(cues: Cue[]): number {
  return cues.reduce((max, c) => Math.max(max, c.end), 0);
}

export function activeCue(cues: Cue[], t: number): Cue | null {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (t < c.start) hi = mid - 1;
    else if (t > c.end) lo = mid + 1;
    else return c;
  }
  return null;
}

export function nextCue(cues: Cue[], t: number): Cue | null {
  for (const c of cues) if (c.start > t + 1e-4) return c;
  return null;
}

export function previousCue(cues: Cue[], t: number): Cue | null {
  let prev: Cue | null = null;
  for (const c of cues) {
    if (c.end < t - 0.001) prev = c;
    else break;
  }
  return prev;
}
