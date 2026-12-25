import { describe, expect, it } from 'vitest';

import { TemplateError, fillMarkers, splitSections, stripComments } from './template.ts';

describe('the template language', () => {
  it('drops the lines that start with ;; and only those', () => {
    expect(stripComments([';; a comment', ' ;; kept', 'text ;; kept'])).toEqual([' ;; kept', 'text ;; kept']);
  });

  it('splits the sections and keeps the lines of each', () => {
    const found = splitSections(
      [';; c', '', '@@section core', 'a', ';; dropped', 'b', '@@section data', 'c'],
      ['core', 'data'],
    );
    expect([...found]).toEqual([
      ['core', ['a', 'b']],
      ['data', ['c']],
    ]);
  });

  it('refuses a section it does not know, one that is twice, and text before the first section', () => {
    expect(() => splitSections(['@@section other'], ['core'])).toThrow(TemplateError);
    expect(() => splitSections(['@@section core', '@@section core'], ['core'])).toThrow(/twice/);
    expect(() => splitSections(['lost', '@@section core'], ['core'])).toThrow(/before the first/);
  });

  it('fills a value and a table, every place of it', () => {
    expect(fillMarkers('{{cli}} a {{cli}}\n{{table:x}}', { cli: 'run', 'table:x': ['1', '2'] })).toBe(
      'run a run\n1\n2',
    );
  });

  it('refuses an unknown marker, an empty one and a brace pair that is no marker', () => {
    expect(() => fillMarkers('{{nope}}', {})).toThrow(/unknown marker nope/);
    expect(() => fillMarkers('{{constructor}}', {})).toThrow(/unknown marker/);
    expect(() => fillMarkers('{{table:x}}', { 'table:x': [] })).toThrow(/empty/);
    expect(() => fillMarkers('{{ cli }}', { cli: 'run' })).toThrow(/well formed/);
  });
});
