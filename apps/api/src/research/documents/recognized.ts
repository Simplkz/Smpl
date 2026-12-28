import type { Found } from './facts';
import type { Line } from './lines';
import { arrangeWords } from './pdf-text';

// TAP-141: the words a browser has read from a picture: [page, left, right, middle, height, confidence, text]. They are as little
// trusted as any other text from outside: bounded, cleaned, run through the same rules - and always looked at by a person.
export const MAX_PICTURES = 20;
const MAX_WORDS = 12_000, SURE = 80;
interface Word { x: number; end: number; y: number; size: number; text: string; weak: boolean }

export function readWords(raw: Buffer): Line[] | null {
  let input: unknown;
  try { input = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (!Array.isArray(input) || input.length > MAX_WORDS) return null;
  const pages = new Map<number, Word[]>();
  for (const one of input) {
    if (!Array.isArray(one) || one.length !== 7 || typeof one[6] !== 'string' || !one.slice(0, 6).every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 20_000)) return null;
    const [page, x, end, y, size, sure] = one as number[];
    if (!Number.isInteger(page) || page < 1 || page > MAX_PICTURES || end < x || size <= 0) return null;
    // Borders of a table are often read as "|".
    // eslint-disable-next-line no-control-regex
    const text = one[6].normalize('NFC').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069|]/g, '').trim().slice(0, 100);
    if (!text) continue;
    const words = pages.get(page) ?? [];
    words.push({ x, end, y: -y, size, text, weak: sure < SURE });
    pages.set(page, words);
  }
  return [...pages].sort((a, b) => a[0] - b[0]).flatMap(([page, words]) => arrangeWords(words).map((line, i) => ({ page, row: i + 1, ...line })));
}

/** What stands in a line with a doubtful word is doubtful itself. */
export function doubt(found: Found, lines: Line[]): Found {
  const weak = new Set(lines.filter((x) => x.weak).map((x) => `${x.page} ${x.row}`));
  for (const x of [...Object.values(found.facts), ...found.items, ...found.lines]) if (weak.has(`${x.at.page} ${x.at.row}`)) { x.sure = false; x.why ??= 'ocr'; }
  return found;
}
