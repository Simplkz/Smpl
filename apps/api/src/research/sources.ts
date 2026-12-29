// TAP-118: where the data of a research may come from, each with its honest state. A new source is one entry here and one reader
// that gives observations; it goes to an outside address only after its terms and a key are there. Nothing is made up in place of
// a source that is not connected. What is known about the outside ones: docs/research/PRICE_SOURCES.md.
export type SourceState = 'works' | 'needs_key' | 'needs_permission' | 'not_connected';
export interface SourceEntry { code: string; state: SourceState; outside: boolean }
export const sources: readonly SourceEntry[] = [
  { code: 'manual', state: 'works', outside: false },
  { code: 'documents', state: 'works', outside: false },
  { code: 'past', state: 'works', outside: false },
  { code: 'rates', state: 'not_connected', outside: true },
  { code: 'statistics', state: 'not_connected', outside: true },
  { code: 'state_contracts', state: 'needs_key', outside: true },
  { code: 'state_history', state: 'needs_key', outside: true },
  { code: 'makers', state: 'needs_permission', outside: true },
  { code: 'distributors', state: 'needs_permission', outside: true },
  { code: 'recognition', state: 'not_connected', outside: true },
];

/**
 * The one place where a picture or a scan could be read by an outside service. There is none: the founder and a lawyer have not
 * decided on spending and on where the data would be processed. A reader set here must take only the bytes of the file, give the
 * same lines as every other reader, and count each call with intelligence_spend('ai').
 */
export interface Recognizer { read(content: Buffer): Promise<string[][]> }
export const recognizer: Recognizer | null = null;
