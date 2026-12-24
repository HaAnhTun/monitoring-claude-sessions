import { describe, expect, it } from 'vitest';

import { BUILTIN_LAYOUTS, DEFAULT_LAYOUT, isBuiltinLayoutId } from './builtin.ts';
import { formatLayout, layoutHashInput, normalizeLayout } from './canonical.ts';
import type { LayoutDocument } from './document.ts';
import { parseLayoutText } from './parse.ts';
import { checkStructure } from './structure.ts';

const messy: LayoutDocument = {
  schema: 'caw.layout/1',
  id: 'messy',
  title: { en: 'Messy', vi: undefined },
  description: undefined,
  narrow: 'tabs',
  root: {
    type: 'split',
    dir: 'row',
    children: [
      { size: { weight: 1.23456 }, min: undefined, node: { type: 'panel', id: 'a' } },
      { size: { px: 300 }, node: { type: 'panel', id: 'b' } },
    ],
  },
  panels: { b: { use: 'caw.health', config: {} }, a: { use: 'caw.errors', config: { b: 1, a: [2, 1] } } },
  'x-10': 'ten',
  'x-9': 'nine',
  'x-note': { '10': 1, '9': 2, B: 3, a: 4 },
};

describe('canonical form', () => {
  it('LAY-L1a rounds weights, drops undefined and keeps the input', () => {
    const before = messy.root;
    const normal = normalizeLayout(messy);
    expect(normal.root.type === 'split' && normal.root.children[0]?.size).toEqual({ weight: 1.235 });
    expect(Object.keys(normal)).not.toContain('description');
    expect(messy.root).toBe(before);
    expect(messy.root.type === 'split' && messy.root.children[0]?.size).toEqual({ weight: 1.23456 });
  });

  it('LAY-L1a sorts keys by UTF-16 code unit, integer-like keys included, and keeps array order', () => {
    const input = layoutHashInput(messy);
    expect(input).toContain('"x-note":{"10":1,"9":2,"B":3,"a":4}');
    expect(input.indexOf('"x-10"')).toBeLessThan(input.indexOf('"x-9"'));
    expect(input).toContain('"config":{"a":[2,1],"b":1}');
    expect(input.startsWith('{"id":"messy","narrow":"tabs","panels":{"a":')).toBe(true);
  });

  it('LAY-L1a writes a file of sorted keys, two spaces, LF, no BOM and one final newline', () => {
    const text = formatLayout(messy);
    expect(text).toBe(
      `${JSON.stringify(JSON.parse(layoutHashInput(messy)), null, 2)}\n`.replace(/"x-note"[^]*?\}/, () =>
        ['"x-note": {', '    "10": 1,', '    "9": 2,', '    "B": 3,', '    "a": 4', '  }'].join('\n'),
      ),
    );
    expect(text.includes('\r')).toBe(false);
    expect(text.charCodeAt(0)).toBe('{'.charCodeAt(0));
    expect(text.endsWith('}\n')).toBe(true);
    const parsed = parseLayoutText(text);
    expect(parsed.ok && layoutHashInput(parsed.doc)).toBe(layoutHashInput(messy));
    expect(parsed.ok && formatLayout(parsed.doc)).toBe(text);
  });

  it('LAY-L1a ships the built-in default layout: projects at 320 px, one terminal that follows the selection', () => {
    expect(BUILTIN_LAYOUTS).toEqual([DEFAULT_LAYOUT]);
    expect(isBuiltinLayoutId('default')).toBe(true);
    expect(isBuiltinLayoutId('constructor')).toBe(false);
    expect(DEFAULT_LAYOUT.root).toEqual({
      type: 'split',
      dir: 'row',
      children: [
        { size: { px: 320 }, min: { px: 240 }, node: { type: 'panel', id: 'projects' } },
        { size: { weight: 1 }, node: { type: 'panel', id: 'terminal' } },
      ],
    });
    expect(DEFAULT_LAYOUT.panels['terminal']).toEqual({ use: 'caw.terminal', config: { bind: 'selected' } });
    const parsed = parseLayoutText(formatLayout(DEFAULT_LAYOUT));
    expect(parsed.ok && parsed.doc).toEqual(DEFAULT_LAYOUT);
    expect(checkStructure(DEFAULT_LAYOUT)).toEqual([]);
    expect(Object.isFrozen(DEFAULT_LAYOUT.panels['terminal']?.config)).toBe(true);
  });
});
