export type JsonKind = 'key' | 'string' | 'number' | 'boolean' | 'null' | 'mark';
export interface JsonLine { depth: number; parts: Array<{ kind: JsonKind; text: string }> }

const PART = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d[\d.eE+-]*)|(true|false)|(null)|([^"\w-]+)/g;

export const jsonText = (value: unknown) => JSON.stringify(value ?? null, null, 2);

/** Indented JSON, line by line, split into pieces that can each have a colour. */
export function jsonLines(value: unknown): JsonLine[] {
  return jsonText(value).split('\n').map((line) => {
    const text = line.trimStart();
    const parts: JsonLine['parts'] = [];
    for (const [, quoted, colon, number, boolean, nothing, mark] of text.matchAll(PART)) {
      if (quoted) {
        parts.push({ kind: colon ? 'key' : 'string', text: quoted });
        if (colon) parts.push({ kind: 'mark', text: colon });
      } else if (number) parts.push({ kind: 'number', text: number });
      else if (boolean) parts.push({ kind: 'boolean', text: boolean });
      else if (nothing) parts.push({ kind: 'null', text: nothing });
      else parts.push({ kind: 'mark', text: mark });
    }
    return { depth: (line.length - text.length) / 2, parts };
  });
}
