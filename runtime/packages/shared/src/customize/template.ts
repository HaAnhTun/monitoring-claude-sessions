// The template language of the guide and of the home documents (ADR 0128), three rules: `;;` at column 0 is a comment,
// `@@section NAME` at column 0 starts a section, and `{{name}}` is a marker. One pass, no nesting, no conditionals.

export class TemplateError extends Error {
  override readonly name = 'TemplateError';
}

const COMMENT = ';;';
const SECTION = /^@@section ([a-z]+)$/;
const MARKER = /\{\{([a-z][a-zA-Z.:-]*)\}\}/g;

export function stripComments(lines: readonly string[]): string[] {
  return lines.filter((line) => !line.startsWith(COMMENT));
}

/**
 * The lines of each section of a template that is made of sections. Every section of the template is one of `names` and
 * only a blank line may stand before the first one.
 */
export function splitSections(lines: readonly string[], names: readonly string[]): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of stripComments(lines)) {
    const name = SECTION.exec(line)?.[1];
    if (name !== undefined) {
      if (!names.includes(name)) throw new TemplateError(`unknown section ${name}`);
      if (sections.has(name)) throw new TemplateError(`section ${name} is twice in the template`);
      current = [];
      sections.set(name, current);
    } else if (current !== null) {
      current.push(line);
    } else if (line.trim() !== '') {
      throw new TemplateError('text stands before the first section');
    }
  }
  return sections;
}

/**
 * `text` with every marker replaced. A value is a line of text or a table (several lines). An unknown marker, a table
 * that renders empty and a brace pair that is no marker are errors.
 */
export function fillMarkers(text: string, values: Readonly<Record<string, string | readonly string[]>>): string {
  const filled = text.replaceAll(MARKER, (_match, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) throw new TemplateError(`unknown marker ${name}`);
    const out = typeof value === 'string' ? value : value.join('\n');
    if (out === '') throw new TemplateError(`marker ${name} renders empty`);
    return out;
  });
  if (filled.includes('{{')) throw new TemplateError('a marker is not well formed');
  return filled;
}
