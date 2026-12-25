// `db reimport` (CAW-158): the option table and the rendering of `ops.instanceUpgrade.reimportDb`; it is a dry run without
// --yes. The registry, the scope of the app and the reset itself are covered by the engine and isolation tests.
import type { OpContext, opsInstanceUpgrade } from '@mcs/engine';
import type { DbReimportResult } from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import type { CommandContext } from '../main.ts';
import { command, makeCommand } from './db-reimport.ts';

type Typed = Record<string, string | boolean>;
type Input = Parameters<typeof opsInstanceUpgrade.reimportDb>[1];

function contextOf(values: Typed): CommandContext {
  const text = (name: string): string | undefined => {
    const v = values[name];
    return typeof v === 'string' ? v : undefined;
  };
  return {
    op: { repo: 'R' } as unknown as OpContext,
    args: {
      positionals: [],
      string: text,
      strings: (name) => {
        const v = text(name);
        return v === undefined ? [] : [v];
      },
      flag: (name) => values[name] === true,
      int: () => undefined,
    },
    deps: {},
    json: false,
    globalOptions: {},
    catalog: { all: () => Promise.resolve([]), find: () => Promise.resolve(null) },
  };
}

function result(over: Partial<DbReimportResult>): DbReimportResult {
  return {
    task: 'demo',
    outcome: 'dry-run',
    files: 3,
    bytes: 2048,
    missing: 0,
    tooLarge: 0,
    lostRecords: 2,
    backup: null,
    ...over,
  };
}

function fake(answer: DbReimportResult): { seen: Input[]; cmd: ReturnType<typeof makeCommand> } {
  const seen: Input[] = [];
  const cmd = makeCommand({
    reimportDb: (_ctx, input) => {
      seen.push(input);
      return Promise.resolve(answer);
    },
  });
  return { seen, cmd };
}

describe('db reimport command', () => {
  it('takes --task (required), --yes and --dry-run', () => {
    expect(command.name).toBe('db reimport');
    expect(Object.keys(command.options)).toEqual(['task', 'yes', 'dry-run']);
    expect(command.options['task']).toMatchObject({ required: true });
  });

  it('a dry run prints the plan and names the flag that applies it', async () => {
    const { seen, cmd } = fake(result({}));
    const out = await cmd.run(contextOf({ task: 'demo' }));
    expect(seen).toEqual([{ task: 'demo', yes: false, dryRun: false }]);
    expect(out.warnings).toEqual(['dry run; pass --yes to apply']);
    expect(out.text?.[0]).toBe("task 'demo': db reimport plan (dry run, nothing written)");
    expect(out.text).toContain('  read again from the start: 3 transcript file(s), 2.0 KiB');
  });

  it('passes --yes and --dry-run on, and an applied run has no warning', async () => {
    const applied = fake(result({ outcome: 'reset', backup: '20261020T101500Z-manual' }));
    const out = await applied.cmd.run(contextOf({ task: 'demo', yes: true }));
    expect(applied.seen).toEqual([{ task: 'demo', yes: true, dryRun: false }]);
    expect(out.warnings).toEqual([]);
    expect(out.text).toContain('backup: data/backups/20261020T101500Z-manual/');

    const dry = fake(result({}));
    await dry.cmd.run(contextOf({ task: 'demo', yes: true, 'dry-run': true }));
    expect(dry.seen).toEqual([{ task: 'demo', yes: true, dryRun: true }]);
  });
});
