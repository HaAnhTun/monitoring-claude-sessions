// `customize catalog [panels|sources|limits|examples] [ID]` (ADR 0128, 0129): one command for all discovery, built from the
// contracts of this version. The examples are read from the skill folder when it has them.
import path from 'node:path';

import { McsError } from '@mcs/shared';
import {
  DATA_SOURCES,
  ExampleCatalogEntrySchema,
  didYouMean,
  limitsCatalog,
  panelDetail,
  panelList,
  registryPanels,
  renderExampleList,
  renderLimits,
  renderPanelDetail,
  renderPanelList,
  renderSourceList,
  sourceCatalog,
  type ExampleCatalogEntry,
} from '@mcs/shared/customize';
import { z } from 'zod';

import type { CommandContext, CommandDefinition, CommandResult } from '../main.ts';
import { readInputText } from '../layout/input.ts';

const SECTIONS = ['panels', 'sources', 'limits', 'examples'] as const;
type Section = (typeof SECTIONS)[number];

/** The index is generated: an entry may carry more than the catalogue prints. */
const ExampleIndexSchema = z.array(z.object(ExampleCatalogEntrySchema.shape));
const INDEX_MAX_BYTES = 262_144;

function sectionOf(text: string | undefined): Section {
  if (text === undefined) return 'panels';
  const found = SECTIONS.find((section) => section === text);
  if (found !== undefined) return found;
  throw new McsError('USAGE', `unknown section '${text}'; the sections are ${SECTIONS.join(', ')}`);
}

function unknownId(section: Section, id: string, known: readonly string[]): McsError {
  const near = didYouMean(id, known);
  return new McsError('NOT_FOUND', `no ${section} entry '${id}'`, {
    ...(near.length === 0 ? {} : { hint: `did you mean ${near.join(', ')}?` }),
    details: { section, id, didYouMean: near },
  });
}

const lines = (text: string): string[] => text.trimEnd().split('\n');

function panels(id: string | undefined): CommandResult {
  const registry = registryPanels();
  if (id === undefined) {
    const entries = panelList(registry);
    return { data: entries, text: lines(renderPanelList(entries)) };
  }
  const found = registry.find((panel) => panel.type === id);
  if (found === undefined)
    throw unknownId(
      'panels',
      id,
      registry.map((panel) => panel.type),
    );
  const entry = panelDetail(found);
  return { data: entry, text: lines(renderPanelDetail(entry)) };
}

function sources(id: string | undefined): CommandResult {
  const catalog = sourceCatalog(DATA_SOURCES);
  if (id !== undefined) {
    const found = catalog.sources.find((source) => source.id === id);
    const detail = DATA_SOURCES.detail(id);
    if (found === undefined || detail === null) {
      throw unknownId(
        'sources',
        id,
        catalog.sources.map((source) => source.id),
      );
    }
    // `detail` is in the data too: an agent that reads `--json` needs the fields as much as one that reads the text
    return { data: { ...found, detail }, text: lines(detail) };
  }
  return { data: catalog, text: lines(renderSourceList(DATA_SOURCES)) };
}

/** `null` when there is no index; a broken one is said, never fatal. */
async function exampleIndex(skillDir: string): Promise<readonly ExampleCatalogEntry[] | 'broken' | null> {
  const read = await readInputText(path.join(skillDir, 'examples', 'index.json'), INDEX_MAX_BYTES);
  if (read.kind === 'absent') return null;
  if (read.kind !== 'ok') return 'broken';
  try {
    const parsed = ExampleIndexSchema.safeParse(JSON.parse(read.text));
    return parsed.success ? parsed.data : 'broken';
  } catch {
    return 'broken';
  }
}

async function examples(ctx: CommandContext, id: string | undefined): Promise<CommandResult> {
  const index = await exampleIndex(ctx.op.skillDir);
  const warnings = index === 'broken' ? ['examples/index.json of the skill cannot be read'] : [];
  const entries = index === null || index === 'broken' ? [] : index;
  if (id === undefined) return { data: entries, text: lines(renderExampleList(entries)), warnings };
  const found = entries.find((entry) => entry.id === id);
  if (found === undefined) {
    throw unknownId(
      'examples',
      id,
      entries.map((entry) => entry.id),
    );
  }
  return { data: found, text: lines(renderExampleList([found])), warnings };
}

function limits(id: string | undefined): CommandResult {
  if (id !== undefined) throw new McsError('USAGE', 'the limits have no entries');
  const catalog = limitsCatalog();
  return { data: catalog, text: lines(renderLimits(catalog)) };
}

export function makeCatalogCommand(): CommandDefinition {
  return {
    name: 'customize catalog',
    summary: 'the panels, data sources, limits and examples an agent can use',
    synopsis: `[${SECTIONS.join('|')}] [ID]`,
    options: {},
    positionals: { max: 2 },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const [asked, id] = ctx.args.positionals;
      switch (sectionOf(asked)) {
        case 'panels':
          return panels(id);
        case 'sources':
          return sources(id);
        case 'limits':
          return limits(id);
        case 'examples':
          return examples(ctx, id);
      }
    },
  };
}

export const command: CommandDefinition = makeCatalogCommand();
