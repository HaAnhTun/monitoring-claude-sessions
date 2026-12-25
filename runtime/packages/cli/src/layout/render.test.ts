// The text blocks of the `layout` commands (ADR 0129): the finding lines, the removal of the `x-` notes and the panel rows.
import { DEFAULT_LAYOUT, makeFinding, normalizeLayout, type LayoutDocument } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { PANEL_TYPES } from './ops-port.ts';
import {
  documentHasNotes,
  panelStates,
  renderFindings,
  renderPanelStates,
  shortHash,
  viewportOf,
  withoutNotes,
} from './render.ts';

const document = (): LayoutDocument => normalizeLayout(DEFAULT_LAYOUT);

describe('findings', () => {
  it('has a header with the counts, one line per finding and one for its hint and fix', () => {
    const lines = renderFindings('layout work', [
      makeFinding('panel_type_unknown', '/panels/t/use', {
        hint: { didYouMean: ['caw.tokens.usage'] },
        fix: [{ op: 'replace', path: '/panels/t/use', value: 'caw.tokens.usage' }],
      }),
      makeFinding('layout_syntax', '', {}),
    ]);
    expect(lines[0]).toBe('layout work: 2 errors, 0 warnings');
    expect(lines[1]).toContain('panel_type_unknown');
    expect(lines[2]).toContain('hint {"didYouMean":["caw.tokens.usage"]}');
    expect(lines[2]).toContain('fix [{"op":"replace"');
    expect(lines[3]).toContain('  /  ');
  });

  it('never breaks a line with what a document says', () => {
    const lines = renderFindings('x', [makeFinding('layout_schema', '/a\nb', { message: 'one\ntwo‮' })]);
    expect(lines).toHaveLength(2);
    expect(lines.join('')).not.toMatch(/[\n‮]/);
  });
});

describe('x- notes', () => {
  const noted = (): LayoutDocument => {
    const base = document();
    const [id, panel] = Object.entries(base.panels)[0] ?? [];
    if (id === undefined || panel === undefined) throw new Error('no panel');
    return { ...base, 'x-a': 1, panels: { ...base.panels, [id]: { ...panel, 'x-b': 2 } } };
  };

  it('are removed from the document and its panels, and nowhere else', () => {
    expect(documentHasNotes(document())).toBe(false);
    expect(documentHasNotes(noted())).toBe(true);
    expect(withoutNotes(noted())).toEqual(document());
  });
});

describe('panels', () => {
  it('lists every panel with its state and, for a slot terminal, whether the slot is bound', () => {
    const base = document();
    const slotted = {
      ...base,
      panels: { ...base.panels, side: { use: 'caw.terminal', config: { bind: 'slot', slot: 'a' } } },
    };
    const states = panelStates(slotted, PANEL_TYPES, ['a']);
    const side = states.find((panel) => panel.id === 'side');
    expect(side).toMatchObject({ available: true, reason: null, slot: { name: 'a', state: 'bound' } });
    expect(panelStates(slotted, PANEL_TYPES, []).find((panel) => panel.id === 'side')?.slot?.state).toBe('not bound');
    expect(panelStates(slotted, PANEL_TYPES, null).find((panel) => panel.id === 'side')?.slot?.state).toBe('unknown');
    expect(renderPanelStates(states).join('\n')).toContain('slot a bound');
  });

  it('cuts a hash to twelve digits and reads a viewport', () => {
    expect(shortHash(`sha256:${'a'.repeat(64)}`)).toBe(`sha256:${'a'.repeat(12)}`);
    expect(viewportOf('1024x768')).toEqual({ w: 1_024, h: 768 });
  });
});
