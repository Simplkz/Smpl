// An uploaded CSV as rows of cells, the way spreadsheets here save it: UTF-8, UTF-16 with a mark, or Windows-1251; columns
// divided by a semicolon, a tab or a comma. Every cell stays plain text: nothing is evaluated.
export interface CsvLimits { maxRows: number; maxColumns: number }

const separators = [';', '\t', ','];

function decode(file: Buffer): string {
  if (file[0] === 0xff && file[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(file);
  if (file[0] === 0xfe && file[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(file);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    // Not valid UTF-8, so it is what Excel writes in Russian and Kazakh Windows.
    return new TextDecoder('windows-1251').decode(file);
  }
}

function split(text: string, separator: string, limits: CsvLimits, onlyFirst = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  const endCell = () => {
    row.push(cell);
    if (row.length > limits.maxColumns && cell.trim() !== '') throw new Error('Too many columns');
    cell = '';
    closed = false;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; } else { quoted = false; closed = true; }
    } else if (char === '"' && cell === '' && !closed) quoted = true;
    else if (char === separator) endCell();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
      if (onlyFirst) return rows;
    } else cell += char;
  }
  if (quoted) throw new Error('A quote is not closed');
  if (cell !== '' || closed || row.length) endRow();
  return rows;
}

/** `known` counts the column names it recognises: they show which separator the file uses. */
export function readCsv(file: Buffer, limits: CsvLimits, known: (cells: string[]) => number): string[][] {
  let text = decode(file);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error('Not a text file');
  // Excel's own first line that names the separator.
  const named = /^sep=([;,\t])\r?\n/i.exec(text);
  if (named) text = text.slice(named[0].length);
  let separator = named?.[1];
  if (!separator) {
    let best = [-1, -1];
    for (const candidate of separators) {
      let first: string[] = [];
      try { [first = []] = split(text, candidate, { ...limits, maxColumns: Infinity }, true); } catch { continue; }
      const score = [known(first), first.length];
      if (score[0] > best[0] || (score[0] === best[0] && score[1] > best[1])) { best = score; separator = candidate; }
    }
  }
  const rows = split(text, separator ?? ';', limits);
  while (rows.length && rows[rows.length - 1].every((cell) => cell.trim() === '')) rows.pop();
  if (rows.length > limits.maxRows + 1) throw new Error('Too many rows');
  return rows;
}
