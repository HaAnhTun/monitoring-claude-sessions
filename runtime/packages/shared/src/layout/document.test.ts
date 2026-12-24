import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { LayoutDocumentSchema } from './document.ts';
import { CONFIG_MAX_BYTES, NOTES_MAX_BYTES } from './limits.ts';
import { parseLayoutText, type ParseLayoutResult } from './parse.ts';

const chr = (cp: number): string => String.fromCodePoint(cp);

function sample(over: Record<string, unknown> = {}, instance: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'caw.layout/1',
    id: 'sample',
    title: 'Sample',
    root: { type: 'panel', id: 'health' },
    panels: { health: { use: 'caw.health', ...instance } },
    ...over,
  };
}

const parse = (value: unknown): ParseLayoutResult => parseLayoutText(JSON.stringify(value));
const codes = (result: ParseLayoutResult): string[] => (result.ok ? [] : result.findings.map((f) => f.code));

describe('layout document', () => {
  it('LAY-L1a fills the defaults', () => {
    const result = parse(sample());
    expect(result.ok && result.doc.narrow).toBe('tabs');
    expect(result.ok && result.doc.panels['health']?.config).toEqual({});
  });

  it('LAY-L1a keeps x- keys on the document and on a panel instance', () => {
    const result = parse(sample({ 'x-note': { a: [1] } }, { 'x-why': 'because' }));
    expect(result.ok && result.doc['x-note']).toEqual({ a: [1] });
    expect(result.ok && result.doc.panels['health']?.['x-why']).toBe('because');
  });

  it('LAY-L1a reports an unknown key with didYouMean and, when one repair is certain, a fix', () => {
    const result = parse(sample({ titel: 'x' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'field_unknown',
      path: '/titel',
      hint: { didYouMean: ['title'] },
    });

    const instance = parse(sample({}, { confg: {} }));
    expect(instance.ok ? [] : instance.findings).toMatchObject([
      {
        code: 'field_unknown',
        path: '/panels/health/confg',
        hint: { didYouMean: ['config'] },
        fix: [
          { op: 'add', path: '/panels/health/config', value: {} },
          { op: 'remove', path: '/panels/health/confg' },
        ],
      },
    ]);
  });

  it('LAY-L1a gives no fix when the key is far from every known key or the target exists', () => {
    const far = parse(sample({ bogus: 1 }));
    expect(far.ok ? [] : far.findings).toMatchObject([{ code: 'field_unknown', path: '/bogus' }]);
    expect(far.ok ? undefined : far.findings[0]?.hint).toBeUndefined();
    const taken = parse(sample({ titel: 'x', title: 'y' }));
    expect(taken.ok ? undefined : taken.findings[0]?.fix).toBeUndefined();
  });

  it('LAY-L1a reports an unknown key of a node, a child and a title by path', () => {
    const root = {
      type: 'split',
      dir: 'row',
      drection: 'x',
      children: [
        { size: { weight: 1 }, grow: 1, node: { type: 'panel', id: 'health' } },
        { size: { weight: 1 }, node: { type: 'panel', id: 'other', panel: 'x' } },
      ],
    };
    const found = parse(sample({ root, title: { en: 'a', fr: 'b' } }));
    expect(found.ok ? [] : found.findings.map((f) => [f.code, f.path]).sort()).toEqual([
      ['field_unknown', '/root/children/0/grow'],
      ['field_unknown', '/root/children/1/node/panel'],
      ['field_unknown', '/root/drection'],
      ['field_unknown', '/title/fr'],
    ]);
  });

  it('LAY-L1a gives no fix when the path of the key or of its object had to be cut', () => {
    const hidden = chr(0x200b);
    for (const value of [
      sample({ title: undefined, [`titl${hidden}e`]: 'x' }),
      sample({}, { [`confg${hidden}`]: {} }),
    ]) {
      const found = parse(value);
      const unknown = found.ok ? [] : found.findings.filter((f) => f.code === 'field_unknown');
      expect(unknown).toHaveLength(1);
      expect(unknown[0]?.hint?.['didYouMean']).toBeDefined();
      expect(unknown[0]?.fix).toBeUndefined();
    }
  });

  it('LAY-L1a refuses an x- note that is not a JSON value, which the file could not keep', () => {
    const text = JSON.stringify(sample({ 'x-a': 'DOC' }, { 'x-b': { deep: ['PANEL'] } }))
      .replace('"DOC"', '1e999')
      .replace('"PANEL"', '-1e999');
    const found = parseLayoutText(text);
    expect(found.ok ? [] : found.findings.map((f) => [f.code, f.path])).toEqual([
      ['layout_schema', '/panels/health/x-b'],
      ['layout_schema', '/x-a'],
    ]);
  });

  it('LAY-L1a keeps a hostile key out of the path and the message', () => {
    const bidi = chr(0x202e);
    const found = parse(sample({ [`a${bidi}b`]: 1, ['k'.repeat(500)]: 1 }));
    expect(codes(found)).toContain('field_unknown');
    if (found.ok) return;
    for (const finding of found.findings) {
      expect(finding.path).toBe('');
      expect(finding.message.includes(bidi)).toBe(false);
      expect(finding.message.length).toBeLessThanOrEqual(400);
    }
  });

  it('LAY-L1a refuses a title with an override, a zero-width or a control character', () => {
    for (const cp of [0x202e, 0x200b, 0x07, 0x0a]) {
      for (const title of [`a${chr(cp)}`, { en: `a${chr(cp)}` }, { en: 'a', vi: `b${chr(cp)}` }]) {
        const found = parse(sample({ title }));
        expect(codes(found), String(cp)).toEqual(['layout_schema']);
        expect(found.ok ? undefined : found.findings[0]?.hint).toEqual({ issue: 'unsafe_text' });
      }
    }
    expect(codes(parse(sample({}, { title: `x${chr(0x202e)}` })))).toEqual(['layout_schema']);
    expect(codes(parse(sample({ description: `x${chr(0x202e)}` })))).toEqual(['layout_schema']);
  });

  it('LAY-L1a bounds a config at 4,096 bytes and the notes of a document at 4,096 bytes', () => {
    const overhead = JSON.stringify({ text: '' }).length;
    const fits = 'a'.repeat(CONFIG_MAX_BYTES - overhead);
    expect(codes(parse(sample({}, { config: { text: fits } })))).toEqual([]);
    expect(codes(parse(sample({}, { config: { text: `${fits}a` } })))).toEqual(['config_too_large']);
    const wide = chr(0x20ac).repeat(1_400);
    expect(codes(parse(sample({}, { config: { text: wide } })))).toEqual(['config_too_large']);
    expect(codes(parse(sample({ 'x-a': 'a'.repeat(NOTES_MAX_BYTES) })))).toEqual(['notes_too_large']);
    const half = 'a'.repeat(NOTES_MAX_BYTES / 2);
    expect(codes(parse(sample({ 'x-a': half }, { 'x-b': half })))).toEqual(['notes_too_large']);
  });

  it('LAY-L1a refuses a bad id wherever one stands', () => {
    const tabs = { type: 'tabs', active: 'A', items: ['health', 'b c'] };
    const found = parse(sample({ root: tabs, panels: { Health: { use: 'caw.health' } } }));
    expect(found.ok ? [] : found.findings.map((f) => [f.code, f.path]).sort()).toEqual([
      ['id_invalid', '/panels/Health'],
      ['id_invalid', '/root/active'],
      ['id_invalid', '/root/items/1'],
    ]);
    expect(codes(parse(sample({}, { use: 'health' })))).toEqual(['id_invalid']);
  });

  it('LAY-L1a refuses a config key that is not a plain name and a tab group of one', () => {
    expect(codes(parse(sample({}, { config: { 'Bad Key': 1 } })))).toEqual(['layout_schema']);
    const lonely = { type: 'tabs', active: 'health', items: ['health'] };
    expect(codes(parse(sample({ root: lonely })))).toEqual(['layout_schema']);
    expect(codes(parse(sample({ root: { type: 'grid' } })))).toEqual(['layout_schema']);
    expect(codes(parse(sample({ root: 3 })))).toEqual(['layout_schema']);
  });

  it('LAY-L1a calls a missing root or an empty tab group root_empty', () => {
    expect(codes(parse(sample({ root: undefined })))).toEqual(['root_empty']);
    expect(codes(parse(sample({ root: { type: 'tabs', active: 'health', items: [] } })))).toEqual(['root_empty']);
  });

  it('LAY-L1a has no process-like property in the document JSON Schema (I2)', () => {
    const schema = z.toJSONSchema(LayoutDocumentSchema, { target: 'draft-2020-12', io: 'input' });
    const names: string[] = [];
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      for (const [key, inner] of Object.entries<unknown>({ ...value })) {
        if (key === 'properties' && typeof inner === 'object' && inner !== null) names.push(...Object.keys(inner));
        visit(inner);
      }
    };
    visit(schema);
    expect(names).toContain('panels');
    expect(names).toContain('dir');
    expect(names.filter((n) => /^(cwd|argv|env|command|autostart|path)$|^session/i.test(n))).toEqual([]);
    expect(JSON.stringify(schema)).toContain('"x-caw-notes":true');
  });
});
