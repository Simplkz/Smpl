// TAP-118: what every reader of a document gives: lines of cells, each with its place in the file.
export interface Place { page?: number; sheet?: string; row?: number }
export interface Line extends Place {
  cells: string[];
  /** Where the cells stand on the page of a PDF: columns are found by it. In a table of Excel or Word a cell has its number. */
  spans?: Array<[number, number]>;
  /** A row of a table of Word or Excel. */
  table?: boolean;
  /** Read from a picture, and the reader is not sure of a word in it. */
  weak?: boolean;
}
export type DocumentProblem = 'type' | 'old' | 'locked' | 'broken' | 'big' | 'slow' | 'heic';
export class DocumentError extends Error {
  constructor(readonly code: DocumentProblem) { super(code); }
}
export const placeOf = ({ page, sheet, row }: Place): Place => ({ ...(page ? { page } : {}), ...(sheet ? { sheet } : {}), ...(row ? { row } : {}) });
