// Layout documents of the adapter and renderer tests. Made up; none holds a session, a path or a process (invariant I2).
import { LAYOUT_SCHEMA_ID, type LayoutDocument, type LayoutNode, type PanelInstance } from '@mcs/shared/layout';

const instance = (use: string): PanelInstance => ({ use, config: {} });
const panel = (id: string): LayoutNode => ({ type: 'panel', id });

function layout(id: string, root: LayoutNode, panels: Record<string, string>): LayoutDocument {
  return {
    schema: LAYOUT_SCHEMA_ID,
    id,
    title: id,
    narrow: 'tabs',
    root,
    panels: Object.fromEntries(Object.entries(panels).map(([name, use]) => [name, instance(use)])),
  };
}

/** A fixed column, two terminals of unequal weight and a column of two data panels beside them. */
export const MIXED = layout(
  'mixed',
  {
    type: 'split',
    dir: 'row',
    children: [
      { size: { px: 320 }, min: { px: 240 }, node: panel('projects') },
      { size: { weight: 5 }, node: panel('agent-a') },
      {
        size: { weight: 3 },
        node: {
          type: 'split',
          dir: 'column',
          children: [
            { size: { weight: 1 }, min: { px: 120 }, node: panel('monitor') },
            { size: { weight: 1 }, node: { type: 'tabs', active: 'errors', items: ['activity', 'errors'] } },
          ],
        },
      },
    ],
  },
  {
    projects: 'caw.projects',
    'agent-a': 'caw.terminal',
    monitor: 'caw.monitor',
    activity: 'caw.activity',
    errors: 'caw.errors',
  },
);

/** Weights only, 37.5 to 62.5, in a column. */
export const WEIGHTS = layout(
  'weights',
  {
    type: 'split',
    dir: 'column',
    children: [
      { size: { weight: 3 }, node: panel('monitor') },
      { size: { weight: 5 }, node: panel('activity') },
    ],
  },
  { monitor: 'caw.monitor', activity: 'caw.activity' },
);

/** Two terminals side by side with a tab group of data under one of them, nested in both directions. */
export const NESTED = layout(
  'nested',
  {
    type: 'split',
    dir: 'row',
    children: [
      { size: { weight: 1 }, node: panel('agent-a') },
      {
        size: { weight: 1 },
        node: {
          type: 'split',
          dir: 'column',
          children: [
            {
              size: { weight: 2 },
              node: {
                type: 'split',
                dir: 'row',
                children: [
                  { size: { weight: 1 }, node: panel('agent-b') },
                  { size: { weight: 1 }, node: panel('tasks') },
                ],
              },
            },
            { size: { weight: 1 }, node: { type: 'tabs', active: 'health', items: ['usage', 'health'] } },
          ],
        },
      },
    ],
  },
  {
    'agent-a': 'caw.terminal',
    'agent-b': 'caw.terminal',
    tasks: 'caw.tasks',
    usage: 'caw.tokens.usage',
    health: 'caw.health',
  },
);

/** A fixed column beside unequal weights, two splits down: the outer shares are what give this group its length. */
export const DEEP_MIXED = layout(
  'deep-mixed',
  {
    type: 'split',
    dir: 'row',
    children: [
      { size: { weight: 1 }, node: panel('monitor') },
      {
        size: { weight: 3 },
        node: {
          type: 'split',
          dir: 'column',
          children: [
            {
              size: { weight: 1 },
              node: {
                type: 'split',
                dir: 'row',
                children: [
                  { size: { px: 200 }, node: panel('projects') },
                  { size: { weight: 5 }, node: panel('agent-a') },
                  { size: { weight: 3 }, node: panel('agent-b') },
                ],
              },
            },
            { size: { weight: 1 }, node: panel('activity') },
          ],
        },
      },
    ],
  },
  {
    monitor: 'caw.monitor',
    projects: 'caw.projects',
    'agent-a': 'caw.terminal',
    'agent-b': 'caw.terminal',
    activity: 'caw.activity',
  },
);

/** Fixed sizes only. */
export const ALL_FIXED = layout(
  'fixed',
  {
    type: 'split',
    dir: 'row',
    children: [
      { size: { px: 300 }, node: panel('monitor') },
      { size: { px: 500 }, node: panel('activity') },
    ],
  },
  { monitor: 'caw.monitor', activity: 'caw.activity' },
);

/** A panel whose id looks like the id of a split that starts with its neighbour. */
export const LOOKALIKE = layout(
  'lookalike',
  {
    type: 'split',
    dir: 'row',
    children: [
      { size: { weight: 1 }, node: panel('s-a') },
      {
        size: { weight: 1 },
        node: {
          type: 'split',
          dir: 'column',
          children: [
            { size: { weight: 1 }, node: panel('a') },
            { size: { weight: 1 }, node: panel('b') },
          ],
        },
      },
    ],
  },
  { 's-a': 'caw.monitor', a: 'caw.monitor', b: 'caw.monitor' },
);
