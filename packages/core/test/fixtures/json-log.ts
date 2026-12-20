import { existsSync, readFileSync } from 'node:fs';

/**
 * What a fake CLI logged to a file, one JSON object a line, read while it may still be writing: a file
 * not there yet, or created and still empty, is no lines, and a last line with no newline is not read
 * until it is whole. A test polls this; parsing the file raw failed it in that instant.
 */
export function jsonLog<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  return text
    .slice(0, text.lastIndexOf('\n') + 1)
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}
