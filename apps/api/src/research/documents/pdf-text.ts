import { constants, inflateSync } from 'node:zlib';
import { DocumentError, type Line } from './lines';

// TAP-118: the text layer of a PDF as lines of cells with their page. Only text is read: scripts, links, forms and attachments
// are never looked at. Work is bounded by pages, unpacked bytes, operators and time, so a crafted file cannot hold the server.
const MAX_PAGES = 40, MAX_UNPACKED = 40_000_000, MAX_OPERATORS = 400_000, MAX_OBJECTS = 60_000, MAX_MS = 4000;

type Name = { name: string };
type Ref = { ref: number };
type Dict = Map<string, Value>;
type Value = null | boolean | number | Buffer | Name | Ref | Value[] | Dict;
interface Stored { value: Value; stream?: Buffer }
const isName = (x: Value | undefined): x is Name => typeof x === 'object' && x !== null && 'name' in x;
const isRef = (x: Value | undefined): x is Ref => typeof x === 'object' && x !== null && 'ref' in x;
const isDict = (x: Value | undefined): x is Dict => x instanceof Map;

/** Reads values and operators one after another; an operator comes back as { op }. */
class Reader {
  constructor(readonly b: Buffer, public at = 0) {}
  private white(c: number) { return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0; }
  private stop(c: number) { return this.white(c) || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37; }
  space() {
    for (;;) {
      while (this.at < this.b.length && this.white(this.b[this.at])) this.at += 1;
      if (this.b[this.at] !== 37) return;
      while (this.at < this.b.length && this.b[this.at] !== 10 && this.b[this.at] !== 13) this.at += 1;
    }
  }
  word() {
    const from = this.at;
    while (this.at < this.b.length && !this.stop(this.b[this.at])) this.at += 1;
    return this.b.toString('latin1', from, this.at);
  }
  private text(): Buffer {
    const out: number[] = [];
    let depth = 1;
    this.at += 1;
    while (this.at < this.b.length) {
      let c = this.b[this.at++];
      if (c === 40) depth += 1;
      else if (c === 41) { depth -= 1; if (!depth) break; } else if (c === 92) {
        c = this.b[this.at++];
        if (c >= 48 && c <= 55) {
          let code = c - 48;
          for (let i = 0; i < 2 && this.b[this.at] >= 48 && this.b[this.at] <= 55; i += 1) code = code * 8 + this.b[this.at++] - 48;
          c = code & 255;
        } else if (c === 13) { if (this.b[this.at] === 10) this.at += 1; continue; } else if (c === 10) continue;
        else c = ({ 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 } as Record<number, number>)[c] ?? c;
      }
      out.push(c);
    }
    return Buffer.from(out);
  }
  /** undefined at the end of the data. */
  next(refs: boolean, depth = 0): Value | { op: string } | undefined {
    this.space();
    if (this.at >= this.b.length) return undefined;
    if (depth > 60) throw new DocumentError('broken');
    const c = this.b[this.at];
    if (c === 40) return this.text();
    if (c === 47) { this.at += 1; return { name: this.word().replace(/#([0-9a-f]{2})/gi, (_, x: string) => String.fromCharCode(parseInt(x, 16))) }; }
    if (c === 60 && this.b[this.at + 1] === 60) {
      this.at += 2;
      const dict: Dict = new Map();
      for (;;) {
        this.space();
        if (this.at >= this.b.length) return dict;
        if (this.b[this.at] === 62) { this.at += 2; return dict; }
        const key = this.next(refs, depth + 1), value = this.next(refs, depth + 1);
        if (value === undefined) return dict;
        if (key && typeof key === 'object' && 'name' in key && !(value && typeof value === 'object' && 'op' in value)) dict.set((key as Name).name, value as Value);
      }
    }
    if (c === 60) {
      const end = this.b.indexOf(62, this.at);
      const hex = this.b.toString('latin1', this.at + 1, end < 0 ? this.b.length : end).replace(/[^0-9a-f]/gi, '');
      this.at = end < 0 ? this.b.length : end + 1;
      return Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex');
    }
    if (c === 91) {
      this.at += 1;
      const list: Value[] = [];
      for (;;) {
        this.space();
        if (this.at >= this.b.length) return list;
        if (this.b[this.at] === 93) { this.at += 1; return list; }
        const value = this.next(refs, depth + 1);
        if (value === undefined) return list;
        if (!(value && typeof value === 'object' && 'op' in value)) list.push(value as Value);
      }
    }
    const word = this.word();
    if (!word) { this.at += 1; return { op: '' }; }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      if (refs && /^\d+$/.test(word)) {
        const back = this.at;
        this.space();
        if (/^\d+$/.test(this.word())) { this.space(); if (this.b[this.at] === 82 && (this.at + 1 >= this.b.length || this.stop(this.b[this.at + 1]))) { this.at += 1; return { ref: Number(word) }; } }
        this.at = back;
      }
      return Number(word);
    }
    return word === 'true' ? true : word === 'false' ? false : word === 'null' ? null : { op: word };
  }
}

/** A drawn border: across - at the height `at`, or down - at the distance `at`. */
interface Rule { across: boolean; at: number; from: number; to: number }
interface Run { weak?: boolean; x: number; end: number; y: number; size: number; text: string }
interface Font { bytes: 1 | 2; text: (code: number) => string; width: (code: number) => number }
type Matrix = [number, number, number, number, number, number];
const multiply = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

const NAMED: Record<string, string> = { space: ' ', nbspace: ' ', period: '.', comma: ',', colon: ':', semicolon: ';', hyphen: '-', minus: '-', slash: '/', percent: '%', parenleft: '(', parenright: ')', quotedbl: '"', quotesingle: "'",
  plus: '+', equal: '=', underscore: '_', asterisk: '*', numbersign: '#', ampersand: '&', at: '@', endash: '-', emdash: '-', guillemotleft: '«', guillemotright: '»', multiply: '×', degree: '°', afii61352: '№',
  ...Object.fromEntries('zero one two three four five six seven eight nine'.split(' ').map((x, i) => [x, String(i)])) };
/** The usual names of letters: Latin by itself, Cyrillic by the numbers of Adobe, or the code written out. */
function glyph(name: string): string {
  if (NAMED[name]) return NAMED[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  const code = /^(?:uni([0-9A-F]{4})|u([0-9A-F]{4,5}))/.exec(name);
  if (code) return String.fromCodePoint(Math.min(parseInt(code[1] ?? code[2], 16), 0x10ffff));
  const n = Number(/^afii(\d{5})$/.exec(name)?.[1] ?? 0);
  if (n >= 10017 && n <= 10049) return n === 10023 ? 'Ё' : String.fromCharCode(0x410 + n - 10017 - (n > 10023 ? 1 : 0));
  if (n >= 10065 && n <= 10097) return n === 10071 ? 'ё' : String.fromCharCode(0x430 + n - 10065 - (n > 10071 ? 1 : 0));
  return '\ufffd';
}
const latin = new TextDecoder('windows-1252'), cyrillic = new TextDecoder('windows-1251');

class Pdf {
  private readonly objects = new Map<number, Stored>();
  private unpacked = 0;
  private operators = 0;
  private readonly fonts = new Map<Value, Font>();
  private readonly until = Date.now() + MAX_MS;

  constructor(private readonly b: Buffer) {
    const text = b.toString('latin1');
    if (!text.slice(0, 1024).includes('%PDF-')) throw new DocumentError('broken');
    const find = /(\d{1,8})[ \t\r\n]+\d{1,5}[ \t\r\n]+obj\b/g;
    const packed: Array<{ dict: Dict; stream: Buffer }> = [];
    let locked = /\/Encrypt\s+\d+\s+\d+\s+R/.test(text.slice(-4096)) || /trailer[\s\S]{0,2000}?\/Encrypt\b/.test(text.slice(-65_536));
    for (let found = find.exec(text); found; found = find.exec(text)) {
      this.tick();
      if (this.objects.size > MAX_OBJECTS) throw new DocumentError('big');
      const reader = new Reader(b, find.lastIndex);
      const value = reader.next(true) as Value;
      reader.space();
      const stored: Stored = { value };
      if (isDict(value) && text.startsWith('stream', reader.at)) {
        let from = reader.at + 6;
        if (b[from] === 13) from += 1;
        if (b[from] === 10) from += 1;
        const told = value.get('Length');
        const length = typeof told === 'number' && /^\s*endstream/.test(text.slice(from + told, from + told + 20)) ? told : text.indexOf('endstream', from) - from;
        stored.stream = b.subarray(from, length < 0 ? b.length : from + length);
        find.lastIndex = from + stored.stream.length;
        const type = value.get('Type');
        if (isName(type) && type.name === 'ObjStm') packed.push({ dict: value, stream: stored.stream });
        if (isName(type) && type.name === 'XRef' && value.has('Encrypt')) locked = true;
      } else find.lastIndex = Math.max(find.lastIndex, reader.at);
      this.objects.set(Number(found[1]), stored);
    }
    if (locked) throw new DocumentError('locked');
    for (const { dict, stream } of packed) {
      const data = this.unpack(dict, stream), n = Number(this.get(dict, 'N') ?? 0), first = Number(this.get(dict, 'First') ?? 0);
      const head = new Reader(data);
      for (let i = 0; i < Math.min(n, 10_000); i += 1) {
        this.tick();
        const no = head.next(false), offset = head.next(false);
        if (typeof no !== 'number' || typeof offset !== 'number') break;
        this.objects.set(no, { value: new Reader(data, first + offset).next(true) as Value });
      }
    }
  }
  private tick() { if (Date.now() > this.until) throw new DocumentError('slow'); }
  private open(value: Value | undefined, depth = 0): Value | undefined { return isRef(value) && depth < 20 ? this.open(this.objects.get(value.ref)?.value, depth + 1) : value; }
  private get(dict: Dict | undefined, key: string) { return this.open(dict?.get(key)); }
  private stream(value: Value | undefined): { dict: Dict; data: Buffer } | null {
    const found = isRef(value) ? this.objects.get(value.ref) : undefined;
    return found?.stream && isDict(found.value) ? { dict: found.value, data: this.unpack(found.value, found.stream) } : null;
  }
  private unpack(dict: Dict, data: Buffer): Buffer {
    const filters = [this.get(dict, 'Filter') ?? []].flat() as Value[];
    let out = data;
    for (const one of filters) {
      const filter = this.open(one), name = isName(filter) ? filter.name : '';
      if (name === 'FlateDecode' || name === 'Fl') {
        const room = MAX_UNPACKED - this.unpacked;
        try { out = inflateSync(out, { maxOutputLength: Math.max(room, 1), finishFlush: constants.Z_SYNC_FLUSH }); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new DocumentError('big');
          return Buffer.alloc(0);
        }
      } else if (name === 'ASCIIHexDecode' || name === 'AHx') out = Buffer.from(out.toString('latin1').split('>')[0].replace(/[^0-9a-f]/gi, ''), 'hex');
      else if (name === 'ASCII85Decode' || name === 'A85') out = ascii85(out);
      else return Buffer.alloc(0); // pictures and rare packings hold no text for us
      this.unpacked += out.length;
      if (this.unpacked > MAX_UNPACKED) throw new DocumentError('big');
    }
    return out;
  }

  private pages(): Dict[] {
    const found: Dict[] = [], seen = new Set<Value>();
    const walk = (value: Value | undefined, above: Dict) => {
      const node = this.open(value);
      if (!isDict(node) || seen.has(node) || found.length > MAX_PAGES) return;
      seen.add(node);
      const own: Dict = new Map([...above, ...node]);
      const kids = this.get(node, 'Kids');
      if (Array.isArray(kids)) for (const kid of kids) walk(kid, new Map([...own].filter(([key]) => key === 'Resources')));
      else found.push(own);
    };
    const typed = (name: string) => [...this.objects.values()].map((x) => x.value).filter((x): x is Dict => isDict(x) && isName(x.get('Type')) && (x.get('Type') as Name).name === name);
    for (const root of typed('Catalog')) walk(root.get('Pages'), new Map());
    return found.length ? found : typed('Page').slice(0, MAX_PAGES + 1);
  }

  private font(value: Value | undefined): Font {
    const dict = this.open(value);
    const kept = this.fonts.get(dict ?? null);
    if (kept) return kept;
    const made = isDict(dict) ? this.readFont(dict) : { bytes: 1 as const, text: () => '\ufffd', width: () => 0.5 };
    this.fonts.set(dict ?? null, made);
    return made;
  }
  private readFont(dict: Dict): Font {
    const subtype = this.get(dict, 'Subtype'), whole = isName(subtype) && subtype.name === 'Type0';
    const table = new Map<number, string>();
    const cmap = this.stream(dict.get('ToUnicode'))?.data.toString('latin1') ?? '';
    const utf = (hex: string) => { const bytes = Buffer.from(hex.replace(/\s/g, ''), 'hex'); return bytes.length === 1 ? String.fromCharCode(bytes[0]) : Buffer.from(bytes.subarray(0, bytes.length & ~1)).swap16().toString('utf16le'); };
    for (const [, body] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const [, from, to] of body.matchAll(/<([0-9a-f\s]+)>\s*<([0-9a-f\s]*)>/gi)) table.set(parseInt(from.replace(/\s/g, ''), 16), utf(to));
    for (const [, body] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const [, from, to, start, list] of body.matchAll(/<([0-9a-f\s]+)>\s*<([0-9a-f\s]+)>\s*(?:<([0-9a-f\s]*)>|\[([^\]]*)\])/gi)) {
        const low = parseInt(from.replace(/\s/g, ''), 16), high = Math.min(parseInt(to.replace(/\s/g, ''), 16), low + 65_535);
        const each = list?.match(/<[0-9a-f\s]*>/gi);
        const first = start === undefined ? '' : utf(start);
        for (let code = low; code <= high; code += 1) {
          if (each) { const one = each[code - low]; if (one) table.set(code, utf(one.slice(1, -1))); } else if (first) table.set(code, first.slice(0, -1) + String.fromCharCode(first.charCodeAt(first.length - 1) + code - low));
        }
      }
    }
    const space = /begincodespacerange\s*<([0-9a-f]+)>/i.exec(cmap)?.[1];
    if (whole) {
      const down = this.open(([this.get(dict, 'DescendantFonts')].flat() as Value[])[0]);
      const widths = new Map<number, number>(), usual = isDict(down) ? Number(this.get(down, 'DW') ?? 1000) : 1000;
      const w = isDict(down) ? this.get(down, 'W') : undefined;
      if (Array.isArray(w)) {
        for (let i = 0; i < w.length;) {
          const from = Number(this.open(w[i])), second = this.open(w[i + 1]);
          if (Array.isArray(second)) { second.forEach((x, k) => widths.set(from + k, Number(this.open(x)))); i += 2; } else {
            for (let c = from; c <= Math.min(Number(second), from + 65_535); c += 1) widths.set(c, Number(this.open(w[i + 2])));
            i += 3;
          }
        }
      }
      return { bytes: space && space.length <= 2 ? 1 : 2, text: (code) => table.get(code) ?? '\ufffd', width: (code) => (widths.get(code) ?? usual) / 1000 };
    }
    const encoding = this.get(dict, 'Encoding'), named = new Map<number, string>();
    if (isDict(encoding)) {
      let code = 0;
      for (const x of (this.get(encoding, 'Differences') as Value[] | undefined) ?? []) { if (typeof x === 'number') code = x; else if (isName(x)) named.set(code++, glyph(x.name)); }
    }
    const first = Number(this.get(dict, 'FirstChar') ?? 0), list = this.get(dict, 'Widths');
    const scale = isName(subtype) && subtype.name === 'Type3' ? 0.01 : 0.001;
    return { bytes: 1, text: (code) => table.get(code) ?? named.get(code) ?? latin.decode(Buffer.from([code])),
      width: (code) => { const x = Array.isArray(list) ? this.open(list[code - first]) : undefined; return typeof x === 'number' ? x * scale : 0.5; } };
  }

  private draw(data: Buffer, resources: Dict | undefined, start: Matrix, runs: Run[], rules: Rule[], depth: number) {
    const reader = new Reader(data), saved: Matrix[] = [];
    const fonts = this.get(resources, 'Font'), forms = this.get(resources, 'XObject');
    let ctm = start, tm: Matrix = [1, 0, 0, 1, 0, 0], line = tm, font: Font | null = null, size = 1, lead = 0, chars = 0, wide = 1, rise = 0, between = 0;
    let args: Value[] = [], path: Array<Array<[number, number]>> = [];
    const point = (x: number, y: number): [number, number] => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
    const rule = (a: [number, number], b: [number, number]) => {
      const w = Math.abs(a[0] - b[0]), h = Math.abs(a[1] - b[1]);
      if (rules.length > 20_000) return;
      if (h <= 2.5 && w > 5) rules.push({ across: true, at: (a[1] + b[1]) / 2, from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]) });
      else if (w <= 2.5 && h > 5) rules.push({ across: false, at: (a[0] + b[0]) / 2, from: Math.min(a[1], b[1]), to: Math.max(a[1], b[1]) });
    };
    const paint = (stroke: boolean) => {
      for (const part of path) {
        const xs = part.map((p) => p[0]), ys = part.map((p) => p[1]);
        // A thin filled box is a border as well: browsers draw tables that way.
        rule([Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]);
        if (stroke) for (let i = 1; i < part.length; i += 1) rule(part[i - 1], part[i]);
      }
      path = [];
    };
    const move = (x: number, y: number) => { line = multiply([1, 0, 0, 1, x, y], line); tm = line; };
    const show = (bytes: Buffer) => {
      if (!font) return;
      const at = multiply([size * wide, 0, 0, size, 0, rise], multiply(tm, ctm));
      let text = '', along = 0;
      for (let i = 0; i + font.bytes <= bytes.length; i += font.bytes) {
        const code = font.bytes === 2 ? bytes[i] * 256 + bytes[i + 1] : bytes[i];
        text += font.text(code);
        along += (font.width(code) * size + chars + (font.bytes === 1 && code === 32 ? between : 0)) * wide;
      }
      const scale = Math.hypot(at[2], at[3]) || 1;
      const x = at[4], y = at[5];
      tm = multiply([1, 0, 0, 1, along, 0], tm);
      const end = multiply([1, 0, 0, 1, 0, rise], multiply(tm, ctm));
      if (text) runs.push({ x, end: end[4], y, size: scale, text });
    };
    for (;;) {
      const token = reader.next(false);
      if (token === undefined) return;
      if (!(token && typeof token === 'object' && 'op' in token)) { if (args.length < 40) args.push(token as Value); continue; }
      if ((this.operators += 1) > MAX_OPERATORS) throw new DocumentError('big');
      if (this.operators % 500 === 0) this.tick();
      const n = (i: number) => (typeof args[i] === 'number' ? (args[i] as number) : 0);
      const matrix = (): Matrix => [n(0), n(1), n(2), n(3), n(4), n(5)];
      switch (token.op) {
        case 'q': if (saved.length < 200) saved.push(ctm); break;
        case 'Q': ctm = saved.pop() ?? ctm; break;
        case 'cm': ctm = multiply(matrix(), ctm); break;
        case 'BT': tm = [1, 0, 0, 1, 0, 0]; line = tm; break;
        case 'Tf': font = isName(args[0]) && isDict(fonts) ? this.font(fonts.get(args[0].name)) : null; size = n(1); break;
        case 'Td': move(n(0), n(1)); break;
        case 'TD': lead = -n(1); move(n(0), n(1)); break;
        case 'Tm': line = matrix(); tm = line; break;
        case 'T*': move(0, -lead); break;
        case 'TL': lead = n(0); break;
        case 'Tc': chars = n(0); break;
        case 'Tw': between = n(0); break;
        case 'Tz': wide = n(0) / 100; break;
        case 'Ts': rise = n(0); break;
        case 'Tj': if (Buffer.isBuffer(args[0])) show(args[0]); break;
        case "'": move(0, -lead); if (Buffer.isBuffer(args[0])) show(args[0]); break;
        case '"': between = n(0); chars = n(1); move(0, -lead); if (Buffer.isBuffer(args[2])) show(args[2]); break;
        case 'TJ': if (Array.isArray(args[0])) for (const x of args[0]) { if (Buffer.isBuffer(x)) show(x); else if (typeof x === 'number') tm = multiply([1, 0, 0, 1, (-x / 1000) * size * wide, 0], tm); } break;
        case 'm': path.push([point(n(0), n(1))]); break;
        case 'l': if ((path.at(-1)?.length ?? 99) < 50) path.at(-1)!.push(point(n(0), n(1))); break;
        case 'h': if (path.at(-1)?.length) path.at(-1)!.push(path.at(-1)![0]); break;
        case 're': path.push([point(n(0), n(1)), point(n(0) + n(2), n(1)), point(n(0) + n(2), n(1) + n(3)), point(n(0), n(1) + n(3)), point(n(0), n(1))]); break;
        case 'n': path = []; break;
        case 'f': case 'F': case 'f*': paint(false); break;
        case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*': paint(true); break;
        case 'Do': {
          const form = depth < 5 && isName(args[0]) && isDict(forms) ? this.stream(forms.get(args[0].name)) : null;
          const kind = form && this.get(form.dict, 'Subtype');
          if (form && isName(kind as Value) && (kind as Name).name === 'Form') {
            const own = this.get(form.dict, 'Resources'), m = this.get(form.dict, 'Matrix');
            this.draw(form.data, isDict(own) ? own : resources, Array.isArray(m) && m.length === 6 ? multiply(m.map(Number) as Matrix, ctm) : ctm, runs, rules, depth + 1);
          }
          break;
        }
        case 'ID': { // a picture inside the page: its bytes are not operators
          const end = data.indexOf(Buffer.from('EI'), reader.at);
          let at = end;
          while (at >= 0 && !(/\s/.test(String.fromCharCode(data[at - 1])) && (at + 2 >= data.length || /\s/.test(String.fromCharCode(data[at + 2]))))) at = data.indexOf(Buffer.from('EI'), at + 2);
          reader.at = at < 0 ? data.length : at + 2;
          break;
        }
        default:
      }
      args = [];
    }
  }

  /**
   * The scanned page as it lies in the file: a JPEG, or plain dots. null: the page has no picture, has several large ones, or its packing
   * (fax, JPEG 2000) is not read here - then the person is told so and nothing is guessed.
   */
  picture(no: number): { jpeg?: Buffer; dots?: { data: Buffer; width: number; height: number; channels: 1 | 3 }; turn: number } | null {
    const page = this.pages()[no - 1], found: Array<{ dict: Dict; raw: Buffer; area: number }> = [];
    if (!page) return null;
    const look = (resources: Value | undefined, depth: number) => {
      const own = this.open(resources), all = isDict(own) ? this.get(own, 'XObject') : undefined;
      if (!isDict(all) || depth > 3) return;
      for (const value of [...all.values()].slice(0, 200)) {
        this.tick();
        const stored = isRef(value) ? this.objects.get(value.ref) : undefined;
        if (!stored?.stream || !isDict(stored.value)) continue;
        const kind = this.get(stored.value, 'Subtype');
        if (isName(kind) && kind.name === 'Form') look(stored.value.get('Resources'), depth + 1);
        else if (isName(kind) && kind.name === 'Image') found.push({ dict: stored.value, raw: stored.stream, area: Number(this.get(stored.value, 'Width') ?? 0) * Number(this.get(stored.value, 'Height') ?? 0) });
      }
    };
    look(page.get('Resources'), 0);
    found.sort((a, b) => b.area - a.area);
    const [top, second] = found;
    if (!top || top.area < 200_000 || top.area > 40_000_000 || (second && second.area > top.area * 0.2)) return null;
    const turn = ((Number(this.get(page, 'Rotate') ?? 0) % 360) + 360) % 360, width = Number(this.get(top.dict, 'Width')), height = Number(this.get(top.dict, 'Height'));
    const filters = ([this.get(top.dict, 'Filter') ?? []].flat() as Value[]).map((x) => { const f = this.open(x); return isName(f) ? f.name : ''; });
    if (/^(DCTDecode|DCT)$/.test(filters.at(-1) ?? '')) {
      const before = filters.slice(0, -1);
      return { jpeg: before.length ? this.unpack(new Map<string, Value>([['Filter', before.map((name) => ({ name }))]]), top.raw) : top.raw, turn };
    }
    const space = this.get(top.dict, 'ColorSpace'), channels = isName(space) ? ({ DeviceRGB: 3, DeviceGray: 1 } as Record<string, 1 | 3>)[space.name] : undefined;
    if (!channels || this.get(top.dict, 'BitsPerComponent') !== 8 || top.dict.has('DecodeParms') || !filters.every((x) => /^(FlateDecode|Fl)$/.test(x))) return null;
    const data = this.unpack(top.dict, top.raw);
    return data.length >= width * height * channels ? { dots: { data: data.subarray(0, width * height * channels), width, height, channels }, turn } : null;
  }
  get size() { return Math.min(this.pages().length, MAX_PAGES); }

  lines(): { lines: Line[]; cut: boolean } {
    const pages = this.pages(), lines: Line[] = [];
    pages.slice(0, MAX_PAGES).forEach((page, i) => {
      const runs: Run[] = [], rules: Rule[] = [];
      const contents = this.get(page, 'Contents');
      const parts = Array.isArray(contents) ? contents : [page.get('Contents')];
      const resources = this.get(page, 'Resources');
      this.draw(Buffer.concat(parts.flatMap((x) => [this.stream(x)?.data ?? Buffer.alloc(0), Buffer.from('\n')])), isDict(resources) ? resources : undefined, [1, 0, 0, 1, 0, 0], runs, rules, 0);
      this.tick();
      lines.push(...arrange(runs, rules).map((x, row) => ({ page: i + 1, row: row + 1, ...x })));
    });
    return { lines, cut: pages.length > MAX_PAGES };
  }
}

function ascii85(data: Buffer): Buffer {
  const out: number[] = [];
  let group: number[] = [];
  const flush = () => {
    const have = group.length;
    if (have < 2) return;
    while (group.length < 5) group.push(84);
    const n = group.reduce((sum, x) => sum * 85 + x, 0);
    out.push(...[n / 16777216, n / 65536, n / 256, n].map((x) => Math.floor(x) % 256).slice(0, have - 1));
    group = [];
  };
  for (const c of data) {
    if (c === 126) break;
    if (c === 122 && !group.length) out.push(0, 0, 0, 0);
    else if (c >= 33 && c <= 117) { group.push(c - 33); if (group.length === 5) flush(); }
  }
  flush();
  return Buffer.from(out);
}

const near = (values: number[]) => values.sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 2.5);
/** Where borders are drawn, a row is what stands between two of them, however many lines a cell takes; the rest goes by the gaps. */
function arrange(runs: Run[], rules: Rule[]): Array<{ cells: string[]; spans?: Array<[number, number]>; table?: boolean }> {
  const across = near(rules.filter((x) => x.across).map((x) => x.at)).reverse(), down = rules.filter((x) => !x.across);
  if (across.length < 2 || across.length > 400 || down.length < 3) return group(runs);
  const bands = across.slice(1).map((bottom, i) => { const top = across[i], middle = (top + bottom) / 2; return { top, bottom, xs: near(down.filter((x) => x.from <= middle && x.to >= middle).map((x) => x.at)) }; });
  const rows: Array<{ y: number; line: { cells: string[]; spans?: Array<[number, number]>; table?: boolean } }> = [], taken = new Set<Run>();
  for (let i = 0; i < bands.length;) {
    if (bands[i].xs.length < 3) { i += 1; continue; }
    let end = i;
    while (end < bands.length && bands[end].xs.length >= 2) end += 1;
    const table = bands.slice(i, end), all = near(table.flatMap((x) => x.xs));
    for (const { top, bottom, xs } of table) {
      const cells: string[] = Array.from({ length: all.length - 1 }, () => '');
      for (let k = 0; k + 1 < xs.length; k += 1) {
        const inside = runs.filter((x) => { const middle = (x.x + x.end) / 2, y = x.y + x.size * 0.3; return middle >= xs[k] && middle < xs[k + 1] && y > bottom && y <= top; });
        inside.forEach((x) => taken.add(x));
        const at = all.findIndex((x) => Math.abs(x - xs[k]) <= 2.5);
        if (at >= 0 && at < cells.length) cells[at] = group(inside).map((x) => x.cells.join(' ')).join(' ');
      }
      if (cells.some(Boolean)) rows.push({ y: top, line: { cells, table: true } });
    }
    i = Math.max(end, i + 1);
  }
  const loose = runs.filter((x) => !taken.has(x));
  for (const { y, ...line } of group(loose, true)) rows.push({ y, line });
  return rows.sort((a, b) => b.y - a.y).map((x) => x.line);
}

/** Pieces of text to lines and cells: a narrow gap is a space, a wide one is the border of a column. */
function group(runs: Run[]): Array<{ cells: string[]; spans: Array<[number, number]>; weak?: boolean }>;
function group(runs: Run[], height: true): Array<{ y: number; cells: string[]; spans: Array<[number, number]> }>;
function group(runs: Run[], height = false): Array<{ y?: number; cells: string[]; spans: Array<[number, number]> }> {
  const sorted = runs.filter((x) => x.text.trim() && Number.isFinite(x.y) && Number.isFinite(x.x)).sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Run[][] = [];
  for (const run of sorted) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y - run.y) < 0.4 * Math.min(row[0].size, run.size)) row.push(run); else rows.push([run]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const cells: string[] = [], spans: Array<[number, number]> = [];
    let last: Run | null = null;
    for (const run of row) {
      const gap: number = last ? run.x - last.end : Infinity, size = run.size;
      if (last && gap < 0.7 * size && gap > -3 * size) {
        cells[cells.length - 1] += (gap > 0.13 * size && !cells.at(-1)!.endsWith(' ') ? ' ' : '') + run.text;
        spans.at(-1)![1] = Math.max(spans.at(-1)![1], run.end);
      } else { cells.push(run.text); spans.push([run.x, run.end]); }
      last = run;
    }
    return { ...(height ? { y: row[0].y } : {}), cells: cells.map((x) => x.replace(/\s+/g, ' ').trim()), spans, ...(row.some((x) => x.weak) ? { weak: true } : {}) };
  });
}

/** Words of a picture to lines and cells, by the same gaps as the text of a PDF. */
export const arrangeWords = (words: Run[]) => group(words);
export const pdfPages = (buffer: Buffer) => { try { return new Pdf(buffer).size; } catch { return 0; } };
export const pdfPicture = (buffer: Buffer, page: number) => { try { return new Pdf(buffer).picture(page); } catch { return null; } };

/** `unreadable`: there are letters in the file, but the file does not say which. */
export function readPdf(buffer: Buffer): { lines: Line[]; cut: boolean; unreadable: boolean } {
  let found: ReturnType<Pdf['lines']>;
  try { found = new Pdf(buffer).lines(); } catch (error) { throw error instanceof DocumentError ? error : new DocumentError('broken'); }
  const all = found.lines.flatMap((x) => x.cells).join('');
  // Old programs write Cyrillic with the Latin table: "Öåíà" instead of "Цена".
  const odd = (all.match(/[À-ÿ]/g) ?? []).length;
  if (odd > 20 && !/[а-яё]/i.test(all) && odd > (all.match(/[a-z]/gi) ?? []).length / 2) {
    const back = new Map(Array.from({ length: 256 }, (_, i) => [latin.decode(Buffer.from([i])), cyrillic.decode(Buffer.from([i]))]));
    for (const line of found.lines) line.cells = line.cells.map((x) => [...x].map((c) => back.get(c) ?? c).join(''));
  }
  const lost = (all.match(/\ufffd/g) ?? []).length;
  return { ...found, unreadable: lost > 0 && lost > all.length * 0.2 };
}
