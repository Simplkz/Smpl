import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export const migrationDirectory = join(__dirname, '../migrations');

export function migrationFiles(): string[] {
  const files = readdirSync(migrationDirectory).filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file)).sort();
  if (!files.length) throw new Error('No SQL migrations found');
  return files;
}
