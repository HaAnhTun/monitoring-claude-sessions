// `customize`, `customize catalog` and `customize schema` (ADR 0128, 0129) over scripted facts: the guide in text and the
// manifest with `--json`, the sections, the unknown names, the size limits and no minted secret in any output.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { McsError, cliEnvelopeSchema, successEnvelope } from '@mcs/shared';
import {
  CUSTOMIZE_BUDGETS,
  CustomizeManifestSchema,
  PanelCatalogEntrySchema,
  SchemaDataSchema,
  registryPanels,
  renderGuide,
  utf8ByteLength,
} from '@mcs/shared/customize';
import { afterAll, describe, expect, it } from 'vitest';

import { RUNNING, contextOf, fakeLayoutOps, freshState } from '../../test/support/fake-layout-ops.ts';
import { gatherManifestFacts } from '../customize/facts.ts';
import type { CommandResult } from '../main.ts';
import { describeCommand } from '../render/json.ts';
import { makeCatalogCommand } from './customize-catalog.ts';
import { makeSchemaCommand } from './customize-schema.ts';
import { makeCustomizeCommand } from './customize.ts';

const temp = mkdtempSync(path.join(os.tmpdir(), 'mcs-customize-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const textOf = (result: CommandResult): string => `${(result.text ?? []).join('\n')}\n`;

const factsOf = (ops = fakeLayoutOps()) => makeCustomizeCommand((op) => gatherManifestFacts(op, ops));

const manifestOf = async (ops = fakeLayoutOps()) => {
  const command = factsOf(ops);
  const result = await command.run(contextOf({ json: true }));
  const envelope = cliEnvelopeSchema(CustomizeManifestSchema).parse(successEnvelope(command.name, result.data));
  if (envelope.data === null) throw new Error('no manifest');
  return envelope.data;
};

describe('customize', () => {
  it('prints the guide as text and does not look at the app', async () => {
    const ops = fakeLayoutOps();
    const result = await factsOf(ops).run(contextOf());
    expect(textOf(result)).toBe(renderGuide());
    expect(utf8ByteLength(textOf(result))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.guide);
    expect(ops.calls).toEqual([]);
    const core = await factsOf(ops).run(contextOf({ strings: { section: 'core' } }));
    expect(textOf(core)).toBe(renderGuide());
  });

  it('gives the manifest with --json: a stopped app, forward slashes and the next steps', async () => {
    const manifest = await manifestOf();
    expect(manifest.instance).toEqual({ initialized: true, running: false, url: null, viewers: null });
    expect(manifest.home).toBe('D:/mcs-home/instances/user/customize');
    expect(manifest.active).toMatchObject({ layout: 'default', builtin: true });
    expect(manifest.health).toBe('ok');
    expect(manifest.next.length).toBeGreaterThan(0);
    expect(manifest.next.join(' ')).not.toMatch(/\bstart\b/);
  });

  it('says who looks, what waits and whether the file was edited', async () => {
    const manifest = await manifestOf(
      fakeLayoutOps({ state: freshState({ driftOnDisk: true }), instance: { ...RUNNING, viewers: 2 } }),
    );
    expect(manifest.instance).toMatchObject({ running: true, url: 'http://127.0.0.1:18321', viewers: 2 });
    expect(manifest.pending).toEqual({ proposals: 0, driftOnDisk: true });
  });

  it('still answers, degraded, when the store or the app cannot be read', async () => {
    const broken = await manifestOf(fakeLayoutOps({ state: new Error('boom'), instance: new Error('boom') }));
    expect(broken.health).toBe('degraded');
    expect(broken.home).toBeNull();
    expect(broken.active).toMatchObject({ layout: 'default', hash: null });
    expect(broken.next[0]).toContain('layout status');
    const degraded = await manifestOf(
      fakeLayoutOps({ state: freshState({ load: { ok: false, code: 'active_unreadable' } }) }),
    );
    expect(degraded.health).toBe('degraded');
  });
});

describe('customize catalog', () => {
  const catalog = makeCatalogCommand();
  const run = (...positionals: string[]) => catalog.run(contextOf({ positionals, skillDir: temp }));

  it('lists the panels by default, under the size limit, and one panel with its ops', async () => {
    const list = await run();
    expect(textOf(list)).toBe(textOf(await run('panels')));
    expect(utf8ByteLength(textOf(list))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.panelList);
    for (const panel of registryPanels()) {
      const one = await run('panels', panel.type);
      expect(utf8ByteLength(textOf(one)), panel.type).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.panelOne);
      expect(PanelCatalogEntrySchema.parse(one.data).id).toBe(panel.type);
    }
  });

  it('names the near panel for a mistyped one, and the sections for an unknown one', async () => {
    await expect(run('panels', 'caw.terminals')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      details: { didYouMean: ['caw.terminal'] },
    });
    await expect(run('permissions')).rejects.toMatchObject({ code: 'USAGE' });
    await expect(run('limits', 'x')).rejects.toMatchObject({ code: 'USAGE' });
  });

  it('prints the limits', async () => {
    expect(utf8ByteLength(textOf(await run('limits')))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.limits);
  });

  it('lists the data sources, and the fields and query keys of one', async () => {
    const list = textOf(await run('sources'));
    expect(list).toContain('sessions (D2)');
    expect(utf8ByteLength(list)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.sourceList);
    const one = await run('sources', 'agents');
    expect(one.data).toMatchObject({ id: 'agents' });
    expect(textOf(one)).toContain('row fields');
    expect(textOf(one)).toContain('usage.total');
    await expect(run('sources', 'agent')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      details: { didYouMean: ['agents'] },
    });
  });

  it('says that no examples are installed, then lists an index and one entry of it', async () => {
    expect(textOf(await run('examples'))).toBe('no examples installed\n');
    mkdirSync(path.join(temp, 'examples'), { recursive: true });
    const entry = { id: 'ops-hide', kind: 'ops', covers: ['hide'], summary: 'hide a panel' };
    writeFileSync(path.join(temp, 'examples', 'index.json'), JSON.stringify([{ ...entry, file: 'ops/hide.json' }]));
    const list = await run('examples');
    expect(list.data).toEqual([entry]);
    expect(utf8ByteLength(textOf(list))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.examplesList);
    expect((await run('examples', 'ops-hide')).data).toEqual(entry);
    await expect(run('examples', 'none')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('warns about an index it cannot read', async () => {
    writeFileSync(path.join(temp, 'examples', 'index.json'), '{"not":"a list"}');
    const result = await run('examples');
    expect(textOf(result)).toBe('no examples installed\n');
    expect(result.warnings?.join(' ')).toContain('index.json');
  });
});

describe('customize schema', () => {
  const schema = makeSchemaCommand();

  it('lists the names, and prints one schema on one line', async () => {
    const list = await schema.run(contextOf());
    expect(textOf(list)).toContain('layout');
    const layout = await schema.run(contextOf({ positionals: ['layout'] }));
    expect(layout.text).toHaveLength(1);
    expect(SchemaDataSchema.parse(layout.data).bytes).toBe(utf8ByteLength(layout.text?.[0] ?? ''));
    expect(utf8ByteLength(layout.text?.[0] ?? '')).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.schema);
  });

  it('refuses an unknown name as usage, with the near ones', async () => {
    await expect(schema.run(contextOf({ positionals: ['layot'] }))).rejects.toBeInstanceOf(McsError);
    await expect(schema.run(contextOf({ positionals: ['layot'] }))).rejects.toMatchObject({
      code: 'USAGE',
      details: { didYouMean: ['layout'] },
    });
  });
});

describe('the description that help --json prints', () => {
  it('has the usage and the own options of each command', () => {
    const described = [makeCustomizeCommand(), makeCatalogCommand(), makeSchemaCommand()]
      .map((command) => describeCommand(command, {}))
      .map(({ command, usage, options }) => [command, usage, options.map((option) => option.name)]);
    expect(described).toEqual([
      ['customize', 'caw customize [--section core|data]', ['section']],
      ['customize catalog', 'caw customize catalog [panels|sources|limits|examples] [ID]', []],
      ['customize schema', 'caw customize schema [NAME]', []],
    ]);
  });
});

describe('no secret in any output', () => {
  it('holds no minted token, ticket, code or cookie', async () => {
    const minted = ['f'.repeat(64), 'login-code-1234', 'csrf-token-1234'];
    const command = factsOf(fakeLayoutOps({ instance: RUNNING }));
    const outputs = [
      await command.run(contextOf({ json: true })),
      await command.run(contextOf()),
      await makeCatalogCommand().run(contextOf()),
      await makeSchemaCommand().run(contextOf({ positionals: ['manifest'] })),
    ];
    const text = outputs.map((output) => JSON.stringify(output)).join('\n');
    for (const value of minted) expect(text).not.toContain(value);
    expect(text).not.toMatch(/[?&](code|token|ticket)=/);
  });
});
